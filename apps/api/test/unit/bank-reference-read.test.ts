import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type Driver,
  type DatabaseConnection,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';
import { AuditService } from '../../src/modules/audit/audit.service.js';
import { BankReferenceReadService } from '../../src/modules/payments/bank-reference-read.service.js';
import { BankReferenceReadController } from '../../src/modules/payments/bank-reference-read.controller.js';
const id = (n: number) => `ca000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: 'synthetic-bank-read',
};
const originalContext = {
  selected_branch_id: id(4),
  selected_warehouse_id: id(5),
  selected_counter_id: id(6),
};
const record = (n = 7) => ({
  id: id(n),
  company_id: actor.companyId,
  code: 'BANK-' + n,
  name: 'Bank Referensi',
  branch_id: id(4) as string | null,
  branch_code: 'BR-1' as string | null,
  branch_name: 'Cabang Uji' as string | null,
  active: true,
  version_no: 9,
});
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  rows: unknown[] = [record()];
  context = { ...originalContext };
  session = true;
  missing = false;
  failCommit = false;
  events: string[] = [];
  audit: unknown[] = [];
  pending: unknown[] = [];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
    this.pending = [];
  }
  async commitTransaction() {
    if (this.failCommit) throw Error('synthetic commit');
    this.events.push('COMMIT');
    this.audit.push(...this.pending);
    this.pending = [];
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
    this.pending = [];
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[];
    if (q.sql.includes('FROM user_sessions')) rows = this.session ? [this.context] : [];
    else if (q.sql.includes('FROM banks b')) {
      if (this.missing) throw Object.assign(Error('synthetic schema'), { code: '42P01' });
      rows = this.rows;
    } else if (q.sql.includes('clock_timestamp() AS captured_at'))
      rows = [{ captured_at: new Date('2026-11-07T00:00:00Z') }];
    else throw Error('Unexpected scripted query ' + q.sql);
    return { rows: rows as R[] };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw Error('No stream');
  }
}
const databases: Database[] = [];
function setup() {
  const io = new Boundary(),
    db = new Kysely<DatabaseSchema>({
      dialect: {
        createDriver: () => io,
        createAdapter: () => new PostgresAdapter(),
        createIntrospector: (d) => new PostgresIntrospector(d),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
  databases.push(db);
  const access = new AccessPolicyService(db),
    audit = new AuditService(),
    scope: EffectiveScope = {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    };
  vi.spyOn(access, 'hasPermission').mockResolvedValue(true);
  vi.spyOn(access, 'scopes').mockResolvedValue([scope]);
  vi.spyOn(audit, 'append').mockImplementation(async (_trx, input) => {
    io.pending.push(input);
    return id(90);
  });
  return { io, access, audit, scope, service: new BankReferenceReadService(db, access, audit) };
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});
describe('Bank reference reader: scripted Kysely boundary, no SQL engine', () => {
  it('selects and audits reference allowlist only, commits before exposing actual version', async () => {
    const f = setup(),
      result = await f.service.read(actor, {});
    expect(result.items[0]).toEqual(record());
    expect(f.io.events).toEqual(['BEGIN', 'COMMIT']);
    const q = f.io.queries.find((q) => q.sql.includes('FROM banks b'))!;
    expect(q.sql).not.toMatch(/account_no|account_name|settlement/);
    expect(q.sql).toContain('r.company_id=b.company_id');
    expect(f.access.hasPermission).toHaveBeenCalledWith(
      actor,
      'master.bank.read',
      expect.anything(),
    );
    expect(f.io.audit).toEqual([
      expect.objectContaining({
        action: 'master.bank.read',
        // audit_logs.entity_id is NOT NULL: a LIST is audited as the company collection.
        entityType: 'bank_list',
        entityId: actor.companyId,
        after: expect.objectContaining({ projection: 'REFERENCE_ONLY', returned_count: 1 }),
      }),
    ]);
    expect(
      f.io.queries.every(
        (q) =>
          !/(?:INSERT|UPDATE|DELETE) (?:INTO|FROM)?\s*(?:banks|payment_methods|payment_receipts)/.test(
            q.sql,
          ),
      ),
    ).toBe(true);
  });
  it('escapes search, filters scope/status and limits before cursor pagination, without a total count', async () => {
    const f = setup();
    f.io.rows = [record(), record(8)];
    const filters = { page_size: 1, active: 'true', search: 'private%_\\' };
    const first = await f.service.read(actor, filters);
    expect(first.next).toBeTruthy();
    f.io.rows = [];
    await f.service.read(actor, { ...filters, cursor: first.next });
    const q = f.io.queries.filter((q) => q.sql.includes('FROM banks b')).at(-1)!;
    expect(q.sql.indexOf('b.company_id')).toBeLessThan(q.sql.indexOf('LIMIT'));
    expect(q.sql).toContain('b.id>');
    expect(q.sql).not.toMatch(/count\(/i);
    expect(q.parameters).toContain('%private\\%\\_\\\\%');
    expect(q.parameters.at(-1)).toBe(2);
    expect(JSON.stringify(f.io.audit)).not.toContain('private');
  });
  it('allows branch-only scope only for its branch reference; global rows require company scope', async () => {
    const f = setup();
    vi.mocked(f.access.scopes).mockResolvedValue([
      { ...f.scope, scope_type: 'BRANCH', scope_id: id(4) },
    ]);
    expect((await f.service.read(actor, {})).items).toHaveLength(1);
    f.io.rows = [{ ...record(), branch_id: null, branch_code: null, branch_name: null }];
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 503 });
  });
  it('keeps company-global record visible with unrelated branch DENY and null-safe SQL predicate', async () => {
    const f = setup();
    vi.mocked(f.access.scopes).mockResolvedValue([
      f.scope,
      { ...f.scope, scope_type: 'BRANCH', scope_id: id(99), effect: 'DENY' },
    ]);
    f.io.rows = [{ ...record(), branch_id: null, branch_code: null, branch_name: null }];
    expect((await f.service.read(actor, {})).items[0]!.branch_id).toBeNull();
    const q = f.io.queries.find((q) => q.sql.includes('FROM banks b'))!;
    expect(q.sql).toContain('b.branch_id IS NOT NULL');
    expect(q.sql).toContain('AND NOT');
  });
  for (const scopeType of ['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'] as const)
    it('current-context ' + scopeType + ' DENY prevents reads and audit', async () => {
      const f = setup(),
        target =
          scopeType === 'COMPANY'
            ? actor.companyId
            : scopeType === 'BRANCH'
              ? id(4)
              : scopeType === 'WAREHOUSE'
                ? id(5)
                : id(6);
      vi.mocked(f.access.scopes).mockResolvedValue([
        f.scope,
        { ...f.scope, scope_type: scopeType, scope_id: target, effect: 'DENY' },
      ]);
      await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 403 });
      expect(f.io.queries.some((q) => q.sql.includes('FROM banks b'))).toBe(false);
      expect(f.io.audit).toHaveLength(0);
    });
  for (const kind of ['actor', 'filters', 'context', 'scopes'] as const)
    it('binds cursor to ' + kind + ' and rejects reuse after change', async () => {
      const f = setup();
      f.io.rows = [record(), record(8)];
      const one = await f.service.read(actor, { page_size: 1 });
      if (kind === 'context') f.io.context.selected_counter_id = id(30);
      if (kind === 'scopes')
        vi.mocked(f.access.scopes).mockResolvedValue([{ ...f.scope, source_id: id(31) }]);
      await expect(
        f.service.read(kind === 'actor' ? { ...actor, sessionId: id(32) } : actor, {
          page_size: 1,
          cursor: one.next,
          ...(kind === 'filters' ? { active: 'true' } : {}),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });
  for (const bad of ['company', 'id', 'version', 'branch', 'extra', 'duplicate'] as const)
    it(
      'withholds invalid ' + bad + ' driver projection instead of leaking or fabricating data',
      async () => {
        const f = setup();
        f.io.rows =
          bad === 'duplicate'
            ? [record(), record()]
            : [
                {
                  ...record(),
                  ...(bad === 'company'
                    ? { company_id: id(40) }
                    : bad === 'id'
                      ? { id: id(40) }
                      : bad === 'version'
                        ? { version_no: undefined }
                        : bad === 'branch'
                          ? { branch_name: null }
                          : bad === 'extra'
                            ? { account_name: 'private-holder' }
                            : {}),
                },
              ];
        await expect(
          f.service.read(actor, {}, bad === 'id' ? id(7) : undefined),
        ).rejects.toMatchObject({ status: 503 });
        expect(f.io.audit).toHaveLength(0);
      },
    );
  it('withholds a row outside actual resource branch scope, even if a faulty driver returns it', async () => {
    const f = setup();
    vi.mocked(f.access.scopes).mockResolvedValue([
      f.scope,
      { ...f.scope, scope_type: 'BRANCH', scope_id: id(99), effect: 'DENY' },
    ]);
    f.io.rows = [{ ...record(), branch_id: id(99) }];
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 503 });
  });
  it('rejects invalid actor/session or permission before reading references', async () => {
    const f = setup();
    f.io.session = false;
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 401 });
    f.io.session = true;
    vi.mocked(f.access.hasPermission).mockResolvedValue(false);
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 403 });
    expect(f.io.audit).toHaveLength(0);
  });
  for (const fail of ['audit', 'commit', 'authority'] as const)
    it('withholds rows and rolls back read audit on ' + fail + ' failure', async () => {
      const f = setup();
      if (fail === 'audit')
        vi.mocked(f.audit.append).mockRejectedValueOnce(Error('synthetic audit'));
      if (fail === 'commit') f.io.failCommit = true;
      if (fail === 'authority')
        vi.mocked(f.access.hasPermission).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await expect(f.service.read(actor, {})).rejects.toThrow();
      expect(f.io.audit).toHaveLength(0);
      expect(f.io.events.at(-1)).toBe('ROLLBACK');
    });
  it('returns scoped404 and no-store/current ETag for detail, never invents an empty record', async () => {
    const f = setup(),
      c = new BankReferenceReadController(f.service),
      reply = { header: vi.fn().mockReturnThis() };
    const v = await c.detail({ actor, id: actor.requestId } as never, id(7), reply as never);
    expect(v.data.version_no).toBe(9);
    expect(reply.header).toHaveBeenCalledWith('ETag', '"v9"');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(f.io.audit).toEqual([expect.objectContaining({ entityType: 'bank', entityId: id(7) })]);
    f.io.rows = [];
    await expect(f.service.read(actor, {}, id(7))).rejects.toMatchObject({ status: 404 });
  });
  it('schema unavailable is503, not a successful empty list', async () => {
    const f = setup();
    f.io.missing = true;
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 503 });
  });
  for (const query of [
    { page_size: 101 },
    { search: 'x'.repeat(161) },
    { active: 'guess' },
    { account_name: 'private' },
  ])
    it('rejects unsupported query ' + JSON.stringify(query), async () => {
      const f = setup();
      await expect(f.service.read(actor, query)).rejects.toThrow();
      expect(f.io.events).toEqual([]);
    });
  it('empty detail ID does not fall back to list, and module remains unregistered', async () => {
    const f = setup();
    await expect(f.service.read(actor, {}, '')).rejects.toThrow();
    expect(f.io.events).toEqual([]);
    // SIP-06a (Owner 2026-11-14): registered in AppModule behind SalesRuntimeGuard.
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain('PaymentsModule');
    const c = readFileSync(
      'apps/api/src/modules/payments/bank-reference-read.controller.ts',
      'utf8',
    );
    expect(c).not.toMatch(/@(?:Post|Patch|Delete|Put)/);
  });
});
