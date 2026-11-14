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
import type { DatabaseSchema } from '@tbpsr/database';
import type { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { CashPaymentSourceService } from '../../src/modules/cash-sessions/cash-payment-source.service.js';
import { CASH_CUTOFF_MAX_ENTRIES } from '../../src/modules/cash-sessions/cash-ledger-cutoff.js';

const id = (n: number) => `cd000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const cash = id(5),
  branch = id(6),
  counter = id(7),
  now = new Date('2026-11-05T12:00:00Z');
const receipt = (status = 'POSTED', n = 10) => ({
  id: id(n),
  company_id: actor.companyId,
  branch_id: branch,
  cash_session_id: cash,
  status,
  version_no: 1,
});
// SQL text/arguments use Kysely's real compiler. Rows, locks, time and rollback below are scripted.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  rows: unknown[] = [receipt()];
  exists = true;
  live = true;
  permission = true;
  scope = true;
  selected = counter;
  owner = {
    id: cash,
    company_id: actor.companyId,
    branch_id: branch,
    counter_id: counter,
    cashier_id: actor.userId,
    status: 'CLOSING',
    version_no: 2,
  };
  clock: unknown = now;
  fail: string | null = null;
  expireAtSource = false;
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
    if (q.sql.includes('FROM user_sessions session')) {
      this.events.push('AUTH');
      if (this.live) rows = [{ selected_branch_id: branch, selected_counter_id: this.selected }];
    } else if (q.sql.includes('FROM cash_sessions s')) {
      this.events.push('CASH_LOCK');
      if (this.exists) rows = [this.owner];
    } else if (q.sql.includes('FROM payment_receipts r')) {
      this.events.push('SOURCE');
      if (this.fail) throw Object.assign(new Error('SCRIPTED'), { code: this.fail });
      rows = this.rows;
      if (this.expireAtSource) this.live = false;
    } else if (q.sql.includes('SELECT clock_timestamp()')) rows = [{ observed_at: this.clock }];
    else throw new Error('Unexpected query');
    return { rows: rows as R[] };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No stream');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});
function fixture() {
  const b = new Boundary();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => b,
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (d) => new PostgresIntrospector(d),
    },
  });
  databases.push(db);
  const access = {
    hasPermission: vi.fn(async () => b.permission),
    scopes: vi.fn(async () => []),
    isContextAllowed: vi.fn(() => b.scope),
  } as unknown as AccessPolicyService;
  const service = new CashPaymentSourceService(access);
  const observe = () =>
    db.transaction().execute((trx) => service.observeLinkedHeaders(trx, actor, cash, 2));
  return { b, db, access, service, observe };
}
describe('BR11 / CMD13 payment receipt source observation, nonactive fake boundary', () => {
  it('reads explicit company/session-bound headers only, preserving unresolved states without declaring completeness', async () => {
    const f = fixture();
    f.b.rows = ['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED'].map(
      (s, n) => receipt(s, n + 10),
    );
    const value = await f.observe();
    expect(value).toMatchObject({
      receipt_count: 6,
      not_posted_or_reversed_count: 4,
      source: 'PAYMENT_RECEIPTS',
      coverage: 'LINKED_HEADERS_ONLY',
      posting_completeness: 'UNKNOWN',
      writer_barrier_coverage: 'UNBOUND',
      ledger_link_reconciliation: 'UNAVAILABLE',
      closing_status: 'BLOCKED',
      close_eligible: false,
    });
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.receipts)).toBe(true);
    const source = f.b.queries.find((q) => q.sql.includes('FROM payment_receipts r'))!;
    expect(source.parameters).toEqual([actor.companyId, cash, CASH_CUTOFF_MAX_ENTRIES + 1]);
    expect(source.sql).toContain('FOR UPDATE OF r NOWAIT');
    expect(f.b.events.indexOf('CASH_LOCK')).toBeLessThan(f.b.events.indexOf('SOURCE'));
    expect(f.access.hasPermission).toHaveBeenCalledWith(
      actor,
      'cash.session.close',
      expect.anything(),
    );
    expect(
      f.b.queries.some((q) => /^\s*(INSERT|UPDATE|DELETE|ALTER|CREATE|GRANT)\b/.test(q.sql)),
    ).toBe(false);
    expect(source.sql).not.toMatch(
      /sales_orders|outbox|external_reference|received_at|payment_lines|total_amount/,
    );
  });
  it.each(['empty', 'posted-only', 'reversed-only'])(
    'keeps %s observations blocked rather than clearing pending/source gates',
    async (kind) => {
      const f = fixture();
      f.b.rows = kind === 'empty' ? [] : [receipt(kind === 'posted-only' ? 'POSTED' : 'REVERSED')];
      const value = await f.observe();
      expect(value.not_posted_or_reversed_count).toBe(0);
      expect(value.posting_completeness).toBe('UNKNOWN');
      expect(value.close_eligible).toBe(false);
    },
  );
  it.each([
    'session',
    'permission',
    'scope',
    'missing',
    'company',
    'branch',
    'cashier',
    'context',
    'version',
    'state',
  ])('withholds source observation on %s boundary', async (kind) => {
    const f = fixture();
    if (kind === 'session') f.b.live = false;
    if (kind === 'permission') f.b.permission = false;
    if (kind === 'scope') f.b.scope = false;
    if (kind === 'missing') f.b.exists = false;
    if (kind === 'company') f.b.owner.company_id = id(99);
    if (kind === 'branch') f.b.owner.branch_id = id(99);
    if (kind === 'cashier') f.b.owner.cashier_id = id(99);
    if (kind === 'context') f.b.selected = id(99);
    if (kind === 'version') f.b.owner.version_no = 3;
    if (kind === 'state') f.b.owner.status = 'OPEN';
    await expect(f.observe()).rejects.toThrow();
    expect(f.b.events).not.toContain('SOURCE');
    expect(f.b.events).toContain('ROLLBACK');
  });
  it.each([
    'cross-company',
    'cross-session',
    'cross-branch',
    'unknown-status',
    'missing-status',
    'duplicate',
    'over-limit',
  ])('does not return partial or empty-success for %s receipt rows', async (kind) => {
    const f = fixture();
    const row: Record<string, unknown> = { ...receipt() };
    if (kind === 'cross-company') row.company_id = id(99);
    if (kind === 'cross-session') row.cash_session_id = id(99);
    if (kind === 'cross-branch') row.branch_id = id(99);
    if (kind === 'unknown-status') row.status = 'RESOLVED';
    if (kind === 'missing-status') delete row.status;
    f.b.rows =
      kind === 'duplicate'
        ? [row, row]
        : kind === 'over-limit'
          ? Array.from({ length: CASH_CUTOFF_MAX_ENTRIES + 1 }, (_, n) => receipt('POSTED', n + 10))
          : [row];
    await expect(f.observe()).rejects.toMatchObject({ status: 503 });
    expect(f.b.events).toContain('ROLLBACK');
  });
  it.each(['42P01', '42703', '55P03', '40001'])(
    'propagates source failure %s for owner rollback without empty-success/retry',
    async (code) => {
      const f = fixture();
      f.b.fail = code;
      await expect(f.observe()).rejects.toMatchObject({
        status: ['42P01', '42703'].includes(code) ? 503 : 409,
      });
      expect(f.b.events.filter((e) => e === 'SOURCE')).toHaveLength(1);
      expect(f.b.events).not.toContain('COMMIT');
      expect(f.b.events).toContain('ROLLBACK');
    },
  );
  it('revalidates auth after receipt observation and rejects a missing capture clock', async () => {
    const f = fixture();
    f.b.expireAtSource = true;
    await expect(f.observe()).rejects.toMatchObject({ status: 401 });
    f.b.expireAtSource = false;
    f.b.live = true;
    f.b.clock = null;
    await expect(f.observe()).rejects.toMatchObject({ status: 503 });
  });
  it('keeps service/controller activation and existing source reconciliation gates unchanged (static)', () => {
    // SIP-06a (Owner 2026-11-14): registered in AppModule behind SalesRuntimeGuard.
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain('CashSessionsModule');
    const service = readFileSync(
      'apps/api/src/modules/cash-sessions/cash-payment-source.service.ts',
      'utf8',
    );
    expect(service).not.toContain('@Controller');
    expect(
      readFileSync('apps/api/src/modules/cash-sessions/cash-count-capture.service.ts', 'utf8'),
    ).toContain("source_reconciliation: 'UNAVAILABLE'");
    expect(
      readFileSync(
        'apps/api/src/modules/organization-context/organization-dependencies.service.ts',
        'utf8',
      ),
    ).toContain('throw deactivationUnknown()');
  });
});
