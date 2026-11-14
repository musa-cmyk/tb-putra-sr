import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import type { FastifyReply } from 'fastify';
import type { AuthenticatedRequest } from '../../src/common/contracts.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import {
  CashSessionReadService,
  cashSessionQuery,
  cashSessionStatus,
} from '../../src/modules/cash-sessions/cash-session-read.service.js';
import { CashSessionReadController } from '../../src/modules/cash-sessions/cash-session-read.controller.js';

const id = (n: number) => `be000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const record = (n = 10) => ({
  id: id(n),
  branch_id: id(5),
  counter_id: id(6),
  cashier_id: actor.userId,
  document_no: `SYNTHETIC-${n}`,
  status: 'OPEN',
  version_no: 1,
  opened_at: '2026-11-05T12:00:00.000000Z',
  opening_amount: '9007199254740993.01',
  expected_amount_cache: '9007199254740993.01',
  actual_amount_cache: null,
  variance_amount_cache: null,
  closed_at: null,
  closed_by: null,
  reopen_count: 0,
});
// Scripted SQL boundary, not a PostgreSQL engine. No mutation is permitted by this fake.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  rows: unknown[] = [record()];
  session = true;
  error: Error | null = null;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction(_c: DatabaseConnection, settings: { isolationLevel?: string }) {
    this.events.push('BEGIN:' + settings.isolationLevel);
  }
  async commitTransaction() {
    this.events.push('COMMIT');
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    if (q.sql === 'SET TRANSACTION READ ONLY') return { rows: [] };
    if (q.sql.includes('FROM user_sessions session'))
      return {
        rows: (this.session ? [{ captured_at: new Date('2026-11-05T12:00:00Z') }] : []) as R[],
      };
    if (q.sql.includes('FROM cash_sessions s')) {
      if (this.error) throw this.error;
      return { rows: this.rows as R[] };
    }
    throw new Error('Forbidden/unsupported SQL: ' + q.sql.slice(0, 100));
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const b = new Boundary();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => b,
      createAdapter: () => new PostgresAdapter(),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createIntrospector: (k) => new PostgresIntrospector(k),
    },
  });
  databases.push(db);
  const access = new AccessPolicyService(db as Database);
  const hasPermission = vi.spyOn(access, 'hasPermission').mockResolvedValue(true);
  const scopes = vi.spyOn(access, 'scopes').mockResolvedValue([
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: 'ALLOW',
    },
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COUNTER',
      scope_id: id(99),
      effect: 'DENY',
    },
  ]);
  const service = new CashSessionReadService(db as Database, access);
  return { b, db, service, hasPermission, scopes };
}
afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.destroy()));
  vi.restoreAllMocks();
});
describe('CSH-01/03 partial header foundation / BR-11 / AC-GEN-003/004, fake driver only', () => {
  it.each(cashSessionStatus.options)(
    'reads canonical %s header with exact decimals and explicit unreconciled coverage',
    async (status) => {
      const f = fixture();
      f.b.rows = [{ ...record(), status }];
      const value = await f.service.read(actor, {});
      expect(value.items[0]).toMatchObject({
        status,
        opening_amount: '9007199254740993.01',
        actual_amount_cache: null,
        variance_amount_cache: null,
      });
      expect(value).toMatchObject({
        coverage: 'HEADER_ONLY',
        reconciliationStatus: 'UNAVAILABLE',
        next: null,
      });
      expect(value.items[0]).not.toHaveProperty('movements');
      expect(f.b.events).toEqual(['BEGIN:repeatable read', 'COMMIT']);
      expect(f.b.queries[0]!.sql).toBe('SET TRANSACTION READ ONLY');
    },
  );
  it('compiles company and branch/counter DENY scope without inferring warehouse authority', async () => {
    const f = fixture();
    await f.service.read(actor, {
      branch_id: id(5),
      counter_id: id(6),
      cashier_id: actor.userId,
      status: 'OPEN',
    });
    const q = f.b.queries.find((q) => q.sql.includes('FROM cash_sessions s'))!;
    expect(q.sql).toContain('s.company_id=');
    expect(q.sql).toContain('AND NOT');
    expect(q.sql).toContain('s.counter_id=');
    expect(q.sql).toContain('s.branch_id=');
    expect(q.sql).not.toContain('warehouse');
    expect(q.sql).not.toContain('active');
    expect(q.parameters).toContain(actor.companyId);
    expect(q.parameters).toContain(id(99));
    expect(f.hasPermission).toHaveBeenCalledWith(actor, 'cash.session.read', expect.anything());
  });
  it.each(['session', 'permission'] as const)(
    'rejects revoked %s before reading cash headers',
    async (kind) => {
      const f = fixture();
      if (kind === 'session') f.b.session = false;
      else f.hasPermission.mockResolvedValue(false);
      await expect(f.service.read(actor, {})).rejects.toMatchObject({
        status: kind === 'session' ? 401 : 403,
      });
      expect(f.b.queries.some((q) => q.sql.includes('FROM cash_sessions s'))).toBe(false);
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
    },
  );
  it.each(['42P01', '42703'])(
    'schema error %s is unavailable, never an empty balance',
    async (code) => {
      const f = fixture();
      f.b.error = Object.assign(new Error('SCRIPTED_SCHEMA_MISSING'), { code });
      await expect(f.service.read(actor, {})).rejects.toMatchObject({
        status: 503,
        code: 'DEPENDENCY_UNAVAILABLE',
      });
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
    },
  );
  it('propagates unknown read failure once', async () => {
    const f = fixture();
    const error = new Error('SCRIPTED_IO_FAILURE');
    f.b.error = error;
    await expect(f.service.read(actor, {})).rejects.toBe(error);
    expect(f.b.queries.filter((q) => q.sql.includes('FROM cash_sessions s'))).toHaveLength(1);
  });
  it.each([{ opening_amount: 12 }, { opening_amount: '-1.00' }, { status: 'DRAFT' }])(
    'invalid header %j fails closed',
    async (delta) => {
      const f = fixture();
      f.b.rows = [{ ...record(), ...delta }];
      await expect(f.service.read(actor, {})).rejects.toMatchObject({
        status: 503,
        code: 'DEPENDENCY_UNAVAILABLE',
      });
    },
  );
  it('no visible detail is scoped 404; empty list is only an empty header page', async () => {
    const f = fixture();
    f.b.rows = [];
    await expect(f.service.read(actor, {}, id(90))).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
    expect(await f.service.read(actor, {})).toMatchObject({
      items: [],
      next: null,
      coverage: 'HEADER_ONLY',
      reconciliationStatus: 'UNAVAILABLE',
    });
  });
  it('seeks next header page without losing filters', async () => {
    const f = fixture();
    f.b.rows = [record(10), record(11)];
    const first = await f.service.read(actor, { page_size: 1, status: 'OPEN', counter_id: id(6) });
    expect(first.items).toHaveLength(1);
    expect(first.next).toBeTypeOf('string');
    f.b.rows = [record(11)];
    const next = await f.service.read(actor, {
      page_size: 1,
      status: 'OPEN',
      counter_id: id(6),
      cursor: first.next,
    });
    expect(next.items[0]!.id).toBe(id(11));
    expect(next.next).toBeNull();
    const q = f.b.queries.filter((q) => q.sql.includes('FROM cash_sessions s')).at(-1)!;
    expect(q.sql).toContain('(s.document_no,s.id)>');
    expect(q.parameters).toContain('SYNTHETIC-10');
    expect(q.parameters).toContain('OPEN');
    expect(q.parameters).toContain(id(6));
  });
  it.each(['filter', 'epoch', 'scope'] as const)(
    'cursor rejects changed %s before another cash query',
    async (kind) => {
      const f = fixture();
      f.b.rows = [record(10), record(11)];
      const first = await f.service.read(actor, { page_size: 1 });
      const count = f.b.queries.filter((q) => q.sql.includes('FROM cash_sessions s')).length;
      if (kind === 'scope') f.scopes.mockResolvedValue([]);
      await expect(
        f.service.read(kind === 'epoch' ? { ...actor, securityEpoch: 2 } : actor, {
          page_size: 1,
          cursor: first.next,
          ...(kind === 'filter' ? { status: 'CLOSED' } : {}),
        }),
      ).rejects.toMatchObject({ status: 422, code: 'VALIDATION_FAILED' });
      expect(f.b.queries.filter((q) => q.sql.includes('FROM cash_sessions s'))).toHaveLength(count);
    },
  );
  it.each([
    { company_id: id(1) },
    { page_size: 101 },
    { status: 'SUSPENDED' },
    { cursor: 'not-json' },
  ])('rejects invalid query %j', async (q) => {
    const f = fixture();
    await expect(f.service.read(actor, q)).rejects.toThrow();
    expect(f.b.queries.some((q) => q.sql.includes('FROM cash_sessions s'))).toBe(false);
  });
  it('controller emits no-store/ETag and explicit incomplete coverage', async () => {
    const f = fixture(),
      controller = new CashSessionReadController(f.service);
    const reply = { header: vi.fn().mockReturnThis() } as unknown as FastifyReply;
    const request = { actor, id: actor.requestId } as unknown as AuthenticatedRequest;
    const result = await controller.detail(request, id(10), reply);
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(reply.header).toHaveBeenCalledWith('ETag', '"v1"');
    expect(result.meta).toMatchObject({
      coverage: 'HEADER_ONLY',
      reconciliation_status: 'UNAVAILABLE',
    });
    const page = await controller.list(request, {}, reply);
    expect(page.data).toHaveLength(1);
    expect(page.meta).toMatchObject({
      coverage: 'HEADER_ONLY',
      reconciliation_status: 'UNAVAILABLE',
      next_cursor: null,
    });
  });
  it('source DDL binds counter/cashier to tenant and guards unfinished duplicates/history; not PG proof', () => {
    const ddl = readFileSync(
      'packages/database/migrations/000055_cash_session_read_foundation.sql',
      'utf8',
    );
    expect(ddl).toContain('FOREIGN KEY (company_id,branch_id,counter_id)');
    expect(ddl).toContain('FOREIGN KEY (company_id,cashier_id)');
    expect(ddl).toContain(
      "ON cash_sessions(company_id,cashier_id,counter_id) WHERE status <> 'CLOSED'",
    );
    expect(ddl).toContain('BEFORE UPDATE OR DELETE');
    expect(ddl).not.toMatch(/(?:ALTER TABLE|DROP|TRUNCATE|GRANT|INSERT INTO role_permissions) /u);
    expect(ddl).not.toContain('DEFAULT 0.00');
  });
  it('read controller remains GET-only and runtime registration stays absent; full guard remains UNKNOWN', () => {
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).not.toContain('CashSessionsModule');
    expect(
      readFileSync('apps/api/src/modules/cash-sessions/cash-session-read.controller.ts', 'utf8'),
    ).not.toContain('@Post');
    expect(
      readFileSync(
        'apps/api/src/modules/organization-context/organization-dependencies.service.ts',
        'utf8',
      ),
    ).toContain('throw deactivationUnknown();');
    expect(cashSessionQuery.safeParse({ opening_amount: '0.00' }).success).toBe(false);
  });
});
