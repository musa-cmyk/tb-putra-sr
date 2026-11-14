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
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { PaymentMethodReadService } from '../../src/modules/payments/payment-method-read.service.js';
import { PaymentMethodReadController } from '../../src/modules/payments/payment-method-read.controller.js';
const id = (n: number) => `db000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  actor = { companyId: id(1), userId: id(2), sessionId: id(3), securityEpoch: 1, requestId: id(4) };
const context = {
  selected_branch_id: id(5),
  selected_warehouse_id: id(6),
  selected_counter_id: id(7),
};
const row = (n = 8) => ({
  id: id(n),
  company_id: actor.companyId,
  code: 'CASH',
  name: 'Tunai',
  method_type: 'CASH',
  requires_reference: false,
  creates_receivable: false,
  creates_deposit: false,
  settlement_account_code: null,
  active: true,
  version_no: 7,
});
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  rows: unknown[] = [row()];
  session = true;
  missing = false;
  events: string[] = [];
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
  }
  async commitTransaction() {
    this.events.push('COMMIT');
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    let rows: unknown[] = [];
    if (q.sql.includes('FROM user_sessions')) rows = this.session ? [context] : [];
    else if (q.sql.includes('clock_timestamp() AS captured_at'))
      rows = [{ captured_at: new Date('2026-11-07T00:00:00Z') }];
    else if (q.sql.includes('FROM payment_methods m')) {
      if (this.missing) throw Object.assign(Error('scripted'), { code: '42P01' });
      rows = this.rows;
    } else throw Error('Unexpected SQL ' + q.sql);
    return { rows: rows as R[] };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw Error('No stream');
  }
}
const dbs: Database[] = [];
function setup() {
  const io = new Boundary(),
    db = new Kysely<DatabaseSchema>({
      dialect: {
        createAdapter: () => new PostgresAdapter(),
        createDriver: () => io,
        createIntrospector: (d) => new PostgresIntrospector(d),
        createQueryCompiler: () => new PostgresQueryCompiler(),
      },
    });
  dbs.push(db);
  const access = new AccessPolicyService(db),
    scope = {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'COMPANY' as const,
      scope_id: actor.companyId,
      effect: 'ALLOW' as const,
    };
  vi.spyOn(access, 'hasPermission').mockResolvedValue(true);
  vi.spyOn(access, 'scopes').mockResolvedValue([scope]);
  const service = new PaymentMethodReadService(db, access);
  return { io, db, access, scope, service };
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(dbs.splice(0).map((d) => d.destroy()));
});
describe('Canonical payment_methods GET — scripted I/O, no PostgreSQL', () => {
  it('returns actual canonical version, no invented branch master or write', async () => {
    const f = setup(),
      v = await f.service.read(actor, {});
    expect(v.items[0]!.version_no).toBe(7);
    expect(f.access.hasPermission).toHaveBeenCalledWith(
      actor,
      'master.payment_method.read',
      expect.anything(),
    );
    expect(f.io.queries.every((q) => !/(?:INSERT|UPDATE|DELETE) INTO/.test(q.sql))).toBe(true);
    expect(f.io.events).toEqual(['BEGIN', 'COMMIT']);
  });
  it('compiles tenant/type/active/escaped search before bounded limit and binds cursor', async () => {
    const f = setup();
    f.io.rows = [row(), row(9)];
    const query = { page_size: 1, method_type: 'CASH', active: 'true', search: 'a%_\\' };
    const first = await f.service.read(actor, query);
    expect(first.next).toBeTruthy();
    f.io.rows = [];
    await f.service.read(actor, { ...query, cursor: first.next });
    const q = f.io.queries.filter((q) => q.sql.includes('FROM payment_methods m')).at(-1)!;
    expect(q.sql.indexOf('m.company_id')).toBeLessThan(q.sql.indexOf('LIMIT'));
    expect(q.sql).toContain('m.id>');
    expect(q.parameters).toContain('CASH');
    expect(q.parameters).toContain(true);
    expect(q.parameters.at(-1)).toBe(2);
    expect(q.parameters).toContain('%a\\%\\_\\\\%');
  });
  for (const changed of ['actor', 'filter', 'scope', 'context'])
    it('rejects cursor after ' + changed + ' change', async () => {
      const f = setup();
      f.io.rows = [row(), row(9)];
      const one = await f.service.read(actor, { page_size: 1 });
      if (changed === 'scope')
        vi.mocked(f.access.scopes).mockResolvedValue([{ ...f.scope, source_id: id(20) }]);
      if (changed === 'context') context.selected_counter_id = id(22);
      try {
        await expect(
          f.service.read(changed === 'actor' ? { ...actor, sessionId: id(25) } : actor, {
            page_size: 1,
            cursor: one.next,
            ...(changed === 'filter' ? { active: 'true' } : {}),
          }),
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
      } finally {
        context.selected_counter_id = id(7);
      }
    });
  it('session rejection prevents metadata query', async () => {
    const f = setup();
    f.io.session = false;
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 401 });
    expect(f.io.queries.some((q) => q.sql.includes('FROM payment_methods m'))).toBe(false);
  });
  it('permission rejection and missing company scope prevent metadata reads', async () => {
    const f = setup();
    vi.mocked(f.access.hasPermission).mockResolvedValue(false);
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 403 });
    vi.mocked(f.access.hasPermission).mockResolvedValue(true);
    vi.mocked(f.access.scopes).mockResolvedValue([
      { ...f.scope, scope_type: 'BRANCH' as 'COMPANY', scope_id: context.selected_branch_id },
    ]);
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 403 });
  });
  for (const type of ['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'])
    it('honors explicit ' + type + ' DENY', async () => {
      const f = setup();
      vi.mocked(f.access.scopes).mockResolvedValue([
        f.scope,
        {
          ...f.scope,
          scope_type: type as 'COMPANY',
          scope_id:
            type === 'COMPANY'
              ? actor.companyId
              : type === 'BRANCH'
                ? context.selected_branch_id
                : type === 'WAREHOUSE'
                  ? context.selected_warehouse_id
                  : context.selected_counter_id,
          effect: 'DENY',
        },
      ]);
      await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 403 });
    });
  it('withholds metadata on final permission revoke or scope drift', async () => {
    const f = setup();
    vi.mocked(f.access.hasPermission).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 403 });
    vi.mocked(f.access.hasPermission).mockResolvedValue(true);
    vi.mocked(f.access.scopes)
      .mockResolvedValueOnce([f.scope])
      .mockResolvedValueOnce([{ ...f.scope, source_id: id(20) }]);
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 409 });
  });
  for (const bad of ['company', 'id', 'version', 'type'])
    it('rejects invalid ' + bad + ' driver row', async () => {
      const f = setup();
      f.io.rows = [
        {
          ...row(),
          ...(bad === 'company'
            ? { company_id: id(30) }
            : bad === 'id'
              ? { id: id(30) }
              : bad === 'version'
                ? { version_no: undefined }
                : { method_type: 'UNKNOWN' }),
        },
      ];
      await expect(
        f.service.read(actor, {}, bad === 'id' ? id(8) : undefined),
      ).rejects.toMatchObject({ status: 503 });
    });
  it('detail scopes not-found and returns no-store + current version ETag', async () => {
    const f = setup(),
      controller = new PaymentMethodReadController(f.service),
      reply = { header: vi.fn().mockReturnThis() };
    const value = await controller.detail(
      { actor, id: actor.requestId } as never,
      id(8),
      reply as never,
    );
    expect(value.data.version_no).toBe(7);
    expect(reply.header).toHaveBeenCalledWith('ETag', '"v7"');
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    f.io.rows = [];
    await expect(f.service.read(actor, {}, id(8))).rejects.toMatchObject({ status: 404 });
  });
  it('missing schema is unavailable, never empty success', async () => {
    const f = setup();
    f.io.missing = true;
    await expect(f.service.read(actor, {})).rejects.toMatchObject({ status: 503 });
  });
  for (const query of [
    { page_size: 101 },
    { cursor: 'bad' },
    { search: 'x'.repeat(161) },
    { method_type: 'GUESS' },
  ])
    it('rejects invalid query ' + JSON.stringify(query), async () => {
      const f = setup();
      await expect(f.service.read(actor, query)).rejects.toThrow();
    });
  it('is bound only in inactive configuration module, not AppModule', () => {
    const app = readFileSync('apps/api/src/app.module.ts', 'utf8');
    expect(app).not.toMatch(/(?:PaymentsModule|PaymentConfigurationModule)/);
    const module = readFileSync(
      'apps/api/src/modules/payments/payment-configuration.module.ts',
      'utf8',
    );
    expect(module).toContain('PaymentMethodReadService');
    expect(module).toContain('PaymentMethodReadController');
  });
});
