import { afterEach, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  type QueryResult,
  type TransactionSettings,
} from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import {
  ReasonCodeService,
  reasonPageSchema,
} from '../../src/modules/reason-codes/reason-code.service.js';

const id = (n: number) => `ec000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-reason',
};
const row = (n = 1) => ({
  id: id(10 + n),
  module: 'SYNTHETIC_MODULE',
  code: `SYNTHETIC_${n}`,
  name: 'Synthetic reason',
  requires_note: true,
  requires_attachment: false,
  active: true,
  version_no: 1,
});
class FakeDriver implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  settings: TransactionSettings | undefined;
  session = true;
  permission = true;
  rows: unknown[] = [row(), row(2)];
  error: Error | undefined;
  scopes: EffectiveScope[] = [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
  ];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_c: DatabaseConnection, settings: TransactionSettings) {
    this.settings = settings;
  }
  async commitTransaction() {}
  async rollbackTransaction() {}
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[];
    if (q.sql.startsWith('SET TRANSACTION')) rows = [];
    else if (q.sql.includes('FROM user_sessions s'))
      rows = this.session ? [{ captured_at: new Date('2026-11-02T18:00:00Z') }] : [];
    else if (q.sql.includes('bool_or'))
      rows = this.permission
        ? [{ code: 'admin.reason_code.read', has_allow: true, has_deny: false }]
        : [];
    else if (q.sql.includes("SELECT 'USER'::text")) rows = this.scopes;
    else if (q.sql.includes('FROM reason_codes r')) {
      if (this.error) throw this.error;
      rows = this.rows;
    } else throw new Error('Unexpected synthetic query');
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No fixture streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const driver = new FakeDriver();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (d) => new PostgresIntrospector(d),
    },
  });
  databases.push(db);
  return { driver, service: new ReasonCodeService(db, new AccessPolicyService(db)) };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});
describe('PRD-ADM-001/007 canonical reason directory, synthetic driver', () => {
  it('validates bounded filters without inventing module names or accepting client company scope', () => {
    expect(reasonPageSchema.parse({ module: ' SYNTHETIC_MODULE ', active: 'false' })).toMatchObject(
      { module: 'SYNTHETIC_MODULE', active: false, limit: 25 },
    );
    for (const input of [
      { limit: 101 },
      { company_id: id(5) },
      { active: 'yes' },
      { module: 'x'.repeat(49) },
      { search: 'bad\0text' },
    ])
      expect(reasonPageSchema.safeParse(input).success).toBe(false);
  });
  it('compiles read-only company/deleted/filter predicates and bounded pagination with literal search escaping', async () => {
    const { driver, service } = fixture();
    const result = await service.read(
      actor,
      reasonPageSchema.parse({
        limit: 1,
        search: '10%_',
        module: 'SYNTHETIC_MODULE',
        active: 'true',
      }),
    );
    expect(result.items).toEqual([row()]);
    expect(result.next).toBeTruthy();
    expect(result.dataAsOf).toBe('2026-11-02T18:00:00.000Z');
    expect(driver.settings?.isolationLevel).toBe('repeatable read');
    expect(driver.queries[0]?.sql).toBe('SET TRANSACTION READ ONLY');
    const query = driver.queries.at(-1)!;
    expect(query.sql).toContain('r.company_id=');
    expect(query.sql).toContain('r.deleted_at IS NULL');
    expect(query.sql).toContain('ORDER BY r.module,r.code,r.id LIMIT');
    expect(query.parameters).toEqual(
      expect.arrayContaining([actor.companyId, 'SYNTHETIC_MODULE', true, '%10\\%\\_%', 2]),
    );
    expect(
      driver.queries.some((q) => /^\s*(?:INSERT|UPDATE|DELETE|CREATE|ALTER)/i.test(q.sql)),
    ).toBe(false);
  });
  it('rejects revoked sessions, lost permission, branch-only scope and explicit company DENY before reading any definitions', async () => {
    for (const failure of ['session', 'permission', 'branch', 'deny'] as const) {
      const { driver, service } = fixture();
      if (failure === 'session') driver.session = false;
      if (failure === 'permission') driver.permission = false;
      if (failure === 'branch')
        driver.scopes = [{ ...driver.scopes[0]!, scope_type: 'BRANCH', scope_id: id(6) }];
      if (failure === 'deny')
        driver.scopes.push({
          ...driver.scopes[0]!,
          effect: 'DENY',
          scope_id: actor.companyId.toUpperCase(),
        });
      await expect(service.read(actor, { limit: 1 })).rejects.toMatchObject({
        status: failure === 'session' ? 401 : 403,
      });
      expect(driver.queries.some((q) => q.sql.includes('FROM reason_codes r'))).toBe(false);
    }
  });
  it('binds cursors to actor/session/company, current scopes and filters; malformed cursor is never silently reset', async () => {
    const { driver, service } = fixture();
    const cursor = (await service.read(actor, { limit: 1 })).next!;
    await service.read(actor, { limit: 1, cursor });
    expect(driver.queries.at(-1)!.sql).toContain('(r.module,r.code,r.id)>');
    for (const [who, input] of [
      [
        { ...actor, companyId: id(7) },
        { limit: 1, cursor },
      ],
      [
        { ...actor, sessionId: id(8) },
        { limit: 1, cursor },
      ],
      [actor, { limit: 1, cursor, search: 'changed' }],
      [actor, { limit: 1, cursor: 'invalid' }],
    ] as const) {
      // Company scope must also be independently valid before testing cursor context.
      driver.scopes = [{ ...driver.scopes[0]!, scope_id: who.companyId }];
      await expect(service.read(who, input)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    driver.scopes = [
      { ...driver.scopes[0]!, scope_id: actor.companyId },
      { ...driver.scopes[0]!, scope_type: 'BRANCH', scope_id: id(9) },
    ];
    await expect(service.read(actor, { limit: 1, cursor })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
  it('returns non-enumerating detail absence and withholds malformed/schema-unavailable output without assuming an empty directory', async () => {
    const { driver, service } = fixture();
    driver.rows = [];
    await expect(service.read(actor, { limit: 1 }, id(99))).rejects.toMatchObject({ status: 404 });
    driver.rows = [{ ...row(), requires_attachment: 'unknown' }];
    await expect(service.read(actor, { limit: 1 })).rejects.toMatchObject({ status: 503 });
    driver.error = Object.assign(new Error('private schema detail'), { code: '42P01' });
    await expect(service.read(actor, { limit: 1 })).rejects.toMatchObject({
      status: 503,
      message: 'Reason code view is unavailable',
    });
    driver.error = undefined;
    driver.rows = [row()];
    expect((await service.read(actor, { limit: 1 }, row().id)).items).toEqual([row()]);
    expect(driver.queries.at(-1)!.parameters).toContain(row().id);
  });
  it('preserves read catalog metadata and guarded GET routes alongside separately guarded creation', async () => {
    const sql = (
      await readFile(
        new URL(
          '../../../../packages/database/migrations/000051_reason_code_read_permission.sql',
          import.meta.url,
        ),
        'utf8',
      )
    ).replace(/--[^\r\n]*/g, '');
    expect(sql).toContain("'admin.reason_code.read'");
    expect(sql).toContain('ON CONFLICT (code) DO NOTHING');
    expect(sql).not.toMatch(
      /\b(?:GRANT|REVOKE|UPDATE|DELETE|role_permissions|user_roles|user_scopes)\b/i,
    );
    const source = await readFile(
      new URL('../../src/modules/reason-codes/reason-code.controller.ts', import.meta.url),
      'utf8',
    );
    expect(source.match(/@Get\(/g)).toHaveLength(2);
    expect(source.match(/@RequirePermission\('admin.reason_code.read'\)/g)).toHaveLength(2);
    expect(source).toContain('@RequireCompanyContext()');
    expect(source).toContain("@RequirePermission('admin.reason_code.create')");
    expect(source.match(/@Post\(/g)).toHaveLength(2);
    expect(source.match(/@RequirePermission\('admin.reason_code.create'\)/g)).toHaveLength(2);
    expect(source).not.toMatch(/@(?:Patch|Put|Delete)\(/);
  });
});
