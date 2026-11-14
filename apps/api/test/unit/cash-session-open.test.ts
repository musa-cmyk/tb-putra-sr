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
import { AppError, type AuthenticatedRequest } from '../../src/common/contracts.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import type { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import { CashSessionOpenService } from '../../src/modules/cash-sessions/cash-session-open.service.js';
import { CashSessionOpenController } from '../../src/modules/cash-sessions/cash-session-open.controller.js';
import { OrganizationDependenciesService } from '../../src/modules/organization-context/organization-dependencies.service.js';

const id = (n: number) => `bf000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const branch = id(5),
  counter = id(6),
  captured = new Date('2026-11-05T12:00:00Z');
const body = (amount = '0.00') => ({ counter_id: counter, opening_amount: amount });
type StoredKey = {
  id: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: unknown;
  expires_at: Date;
};
type Row = {
  id: string;
  branch_id: string;
  counter_id: string;
  cashier_id: string;
  document_no: string;
  status: string;
  version_no: number;
  opening_amount: string;
  expected_amount_cache: string;
  actual_amount_cache: null;
  variance_amount_cache: null;
  opened_at: string;
  closed_at: null;
  closed_by: null;
  reopen_count: number;
};
const pg = (code: string, constraint?: string) =>
  Object.assign(new Error('SCRIPTED_' + code), { code, constraint });
// Real Kysely coordinator/compiler and IdempotencyService, scripted database state only.
// No SQL engine: lock outcomes, transaction rollback and row filtering below are a model.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  keys = new Map<string, StoredKey>();
  cash = new Map<string, Row>();
  snapshot: { keys: Map<string, StoredKey>; cash: Map<string, Row> } | null = null;
  pendingEvidence: string[] = [];
  committedEvidence: string[] = [];
  session = true;
  permission = true;
  scope = true;
  parent = true;
  selectedBranch: string | null = branch;
  selectedCounter: string | null = counter;
  revokeAtParent: 'permission' | 'scope' | 'session' | 'context' | null = null;
  parentError: Error | null = null;
  parentBranch = branch;
  gate = true;
  gateError: Error | null = null;
  policy = false;
  policyAtGate = false;
  policyAtNumber = false;
  expireAtNumber = false;
  clock = captured;
  policyError: Error | null = null;
  insertError: Error | null = null;
  badReceipt = false;
  fail: 'audit' | 'outbox' | 'complete' | 'commit' | null = null;
  guardDocuments = false;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
    this.pendingEvidence = [];
    this.snapshot = {
      keys: new Map([...this.keys].map(([k, v]) => [k, { ...v }])),
      cash: new Map([...this.cash].map(([k, v]) => [k, { ...v }])),
    };
  }
  async commitTransaction() {
    this.events.push('COMMIT');
    if (this.fail === 'commit') throw new Error('SCRIPTED_commit');
    this.committedEvidence.push(...this.pendingEvidence);
    this.pendingEvidence = [];
    this.snapshot = null;
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
    if (this.snapshot) {
      this.keys = this.snapshot.keys;
      this.cash = this.snapshot.cash;
    }
    this.pendingEvidence = [];
    this.snapshot = null;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql,
      p = q.parameters;
    let rows: unknown[] = [];
    if (s.startsWith('WITH locations AS'))
      rows = [
        {
          hierarchy: false,
          configuration: false,
          approvals: false,
          sessions: false,
          documents: this.guardDocuments,
          stock: false,
          stock_unknown: false,
          document_unknown: false,
          virtual_unknown: false,
        },
      ];
    else if (s.includes('FROM user_sessions session')) {
      this.events.push('ACTOR');
      if (this.session)
        rows = [
          { selected_branch_id: this.selectedBranch, selected_counter_id: this.selectedCounter },
        ];
    } else if (s.includes('SELECT pg_advisory_xact_lock')) this.events.push('IDEMPOTENCY_LOCK');
    else if (s.includes('FROM idempotency_keys')) {
      const row = this.keys.get(`${p[0]}:${p[1]}:${p[2]}`);
      if (row) rows = [row];
    } else if (s.includes('INSERT INTO idempotency_keys')) {
      this.events.push('CLAIM');
      this.keys.set(`${p[1]}:${p[2]}:${p[3]}`, {
        id: p[0] as string,
        request_hash: p[4] as string,
        resource_type: null,
        resource_id: null,
        response_code: null,
        response_json: null,
        expires_at: new Date('2099-01-01T00:00:00Z'),
      });
    } else if (s.includes('UPDATE idempotency_keys')) {
      this.events.push('COMPLETE');
      if (this.fail === 'complete') throw new Error('SCRIPTED_complete');
      const row = [...this.keys.values()].find((r) => r.id === p[5]);
      if (!row) throw new Error('Missing fake claim');
      Object.assign(row, {
        response_code: p[0],
        response_json: JSON.parse(p[1] as string),
        resource_type: p[2],
        resource_id: p[3],
      });
    } else if (s.includes('FROM counters counter')) {
      this.events.push('PARENT');
      if (this.parentError) throw this.parentError;
      if (this.revokeAtParent === 'permission') this.permission = false;
      if (this.revokeAtParent === 'scope') this.scope = false;
      if (this.revokeAtParent === 'session') this.session = false;
      if (this.revokeAtParent === 'context') this.selectedCounter = id(90);
      if (this.parent) rows = [{ branch_id: this.parentBranch }];
    } else if (s.includes('SELECT cash_opening_policy_gate')) {
      this.events.push('POLICY_GATE');
      if (this.gateError) throw this.gateError;
      if (this.policyAtGate) this.policy = true;
      rows = [{ locked: this.gate }];
    } else if (s.includes('SELECT clock_timestamp() AS opened_at'))
      rows = [{ opened_at: this.clock }];
    else if (s.includes('FROM approval_policies p')) {
      this.events.push('POLICY_READ');
      if (this.policyError) throw this.policyError;
      if (this.policy) rows = [{ id: id(91) }];
    } else if (s.includes('SELECT id,counter_id FROM cash_sessions')) {
      this.events.push('UNFINISHED');
      rows = [...this.cash.values()]
        .filter((r) => r.cashier_id === actor.userId && r.status !== 'CLOSED')
        .map((r) => ({ id: r.id, counter_id: r.counter_id }));
    } else if (s.includes('INSERT INTO cash_sessions')) {
      this.events.push('CASH_INSERT');
      if (this.insertError) throw this.insertError;
      const row: Row = {
        id: p[0] as string,
        branch_id: p[2] as string,
        counter_id: p[3] as string,
        cashier_id: p[4] as string,
        document_no: p[5] as string,
        status: 'OPEN',
        version_no: 1,
        opening_amount: p[6] as string,
        expected_amount_cache: p[7] as string,
        actual_amount_cache: null,
        variance_amount_cache: null,
        opened_at: (p[8] as Date).toISOString(),
        closed_at: null,
        closed_by: null,
        reopen_count: 0,
      };
      this.cash.set(row.id, row);
      rows = [this.badReceipt ? { ...row, expected_amount_cache: '99.00' } : row];
    } else if (
      s.includes(
        'SELECT branch_id,counter_id,cashier_id,opening_amount::text,document_no FROM cash_sessions',
      )
    ) {
      const r = this.cash.get(p[1] as string);
      if (r)
        rows = [
          {
            branch_id: r.branch_id,
            counter_id: r.counter_id,
            cashier_id: r.cashier_id,
            opening_amount: r.opening_amount,
            document_no: r.document_no,
          },
        ];
    } else throw new Error('Unexpected fake SQL: ' + s.slice(0, 120));
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const dbs: Kysely<DatabaseSchema>[] = [];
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
  dbs.push(db);
  const access = new AccessPolicyService(db as Database);
  vi.spyOn(access, 'hasPermission').mockImplementation(async () => b.permission);
  vi.spyOn(access, 'scopes').mockImplementation(async () => [
    {
      source: 'USER',
      source_id: actor.userId,
      scope_type: 'COMPANY',
      scope_id: actor.companyId,
      effect: b.scope ? 'ALLOW' : 'DENY',
    },
  ]);
  const audit = vi.fn(async () => {
    b.events.push('AUDIT');
    if (b.fail === 'audit') throw new Error('SCRIPTED_audit');
    b.pendingEvidence.push('AUDIT');
    return id(92);
  });
  const outbox = vi.fn(async () => {
    b.events.push('OUTBOX');
    if (b.fail === 'outbox') throw new Error('SCRIPTED_outbox');
    b.pendingEvidence.push('OUTBOX');
    return id(93);
  });
  const allocate = vi.fn(async () => {
    b.events.push('NUMBER');
    if (b.policyAtNumber || b.expireAtNumber) b.clock = new Date(captured.getTime() + 1000);
    if (b.policyAtNumber) b.policy = true;
    if (b.expireAtNumber) b.session = false;
    return 'SYNTHETIC-CSH-1';
  });
  const service = new CashSessionOpenService(
    db as Database,
    access,
    new IdempotencyService(),
    { append: audit } as unknown as AuditService,
    { append: outbox } as unknown as OutboxService,
    { allocate } as unknown as DocumentNumberService,
  );
  const run = (amount = '0.00', key = 'cash-original-intent') =>
    service.open(actor, key, body(amount));
  return { b, db, service, run, audit, outbox, allocate };
}
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('CSH-02 / CSH02-OPEN-01..04 / AC-GEN-003/004/009/010, synthetic only', () => {
  it.each(['0.00', '9007199254740993.01'])(
    'opens explicit %s exactly once with one opening audit/outbox after guarded checks',
    async (amount) => {
      const f = fixture();
      const receipt = await f.run(amount);
      expect(receipt).toMatchObject({
        status: 'OPEN',
        version_no: 1,
        branch_id: branch,
        counter_id: counter,
        cashier_id: actor.userId,
        opening_amount: amount,
        expected_amount_cache: amount,
        actual_amount_cache: null,
        reopen_count: 0,
      });
      expect(f.b.cash.size).toBe(1);
      expect(f.b.committedEvidence).toEqual(['AUDIT', 'OUTBOX']);
      expect(f.b.events.slice(-4)).toEqual(['AUDIT', 'OUTBOX', 'COMPLETE', 'COMMIT']);
      expect(f.b.events.indexOf('ACTOR')).toBeLessThan(f.b.events.indexOf('PARENT'));
      expect(f.b.events.indexOf('PARENT')).toBeLessThan(f.b.events.indexOf('POLICY_GATE'));
      expect(f.b.events.indexOf('POLICY_GATE')).toBeLessThan(f.b.events.indexOf('POLICY_READ'));
      expect(f.allocate).toHaveBeenCalledWith(
        expect.anything(),
        actor,
        branch,
        'CASH_SESSION',
        receipt.id,
      );
      expect(f.audit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'cash.session.opened',
          after: expect.objectContaining({ opening_user_session_id: actor.sessionId }),
        }),
      );
      expect(f.b.queries.some((q) => q.sql.includes('INSERT INTO cash_movements'))).toBe(false);
      const root = f.b.queries.find((q) => q.sql.includes('FROM user_sessions session'))!;
      expect(root.sql).toContain('FOR UPDATE OF session,u NOWAIT');
      expect(root.parameters).toEqual([
        actor.companyId,
        actor.sessionId,
        actor.userId,
        actor.securityEpoch,
      ]);
      const parent = f.b.queries.find((q) => q.sql.includes('FROM counters counter'))!;
      expect(parent.sql).toContain('FOR SHARE OF counter,branch NOWAIT');
      expect(parent.parameters).toEqual([actor.companyId, counter, branch]);
    },
  );
  it.each([
    {},
    { opening_amount: 0 },
    { opening_amount: '-1.00' },
    { opening_amount: '1.001' },
    { opening_amount: '100000000000000000.00' },
    { opening_amount: null },
    { company_id: id(1), opening_amount: '0.00' },
  ])('rejects invalid/implicit opening input %j before DB', async (delta) => {
    const f = fixture();
    await expect(f.service.open(actor, 'key', { counter_id: counter, ...delta })).rejects.toThrow();
    expect(f.b.events).toEqual([]);
  });
  it('requires a nonempty intent key', async () => {
    const f = fixture();
    await expect(f.service.open(actor, '', body())).rejects.toThrow();
    expect(f.b.events).toEqual([]);
  });
  it('replays original receipt after closure/context/policy change, without a second opening', async () => {
    const f = fixture();
    const first = await f.run();
    f.b.cash.get(first.id)!.status = 'CLOSED';
    f.b.selectedCounter = id(90);
    f.b.parent = false;
    f.b.policy = true;
    const mark = f.b.events.length;
    expect(await f.run()).toEqual(first);
    expect(f.b.cash.size).toBe(1);
    expect(f.b.events.slice(mark)).not.toContain('PARENT');
    expect(f.b.events.slice(mark)).not.toContain('POLICY_GATE');
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.audit).toHaveBeenCalledOnce();
    expect(f.outbox).toHaveBeenCalledOnce();
  });
  it('same key with changed amount conflicts through the actual IdempotencyService', async () => {
    const f = fixture();
    await f.run();
    await expect(f.run('1.00')).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(f.b.cash.size).toBe(1);
    expect(f.audit).toHaveBeenCalledOnce();
  });
  it.each(['session', 'permission', 'scope'] as const)('replay checks current %s', async (kind) => {
    const f = fixture();
    await f.run();
    if (kind === 'session') f.b.session = false;
    if (kind === 'permission') f.b.permission = false;
    if (kind === 'scope') f.b.scope = false;
    await expect(f.run()).rejects.toMatchObject({
      status: kind === 'session' ? 401 : kind === 'permission' ? 403 : 404,
    });
    expect(f.b.cash.size).toBe(1);
  });
  it('corrupt stored resource binding never returns its cached response', async () => {
    const f = fixture();
    await f.run();
    [...f.b.keys.values()][0]!.resource_id = id(99);
    await expect(f.run()).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
  });
  it.each(['same', 'other'] as const)(
    'a new key cannot open while %s counter has an unfinished cashier session',
    async (kind) => {
      const f = fixture();
      const first = await f.run();
      if (kind === 'other') f.b.cash.get(first.id)!.counter_id = id(80);
      await expect(f.run('0.00', 'new-intent')).rejects.toMatchObject({
        status: 409,
        code: 'STATE_CONFLICT',
        retryable: false,
      });
      expect(f.b.cash.size).toBe(1);
      expect(f.allocate).toHaveBeenCalledOnce();
    },
  );
  it('body cannot select a counter different from current server context', async () => {
    const f = fixture();
    f.b.selectedCounter = id(90);
    await expect(f.run()).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
    expect(f.b.cash.size).toBe(0);
    expect(f.b.keys.size).toBe(0);
  });
  it.each(['inactive', 'drift', 'busy'] as const)(
    'parent %s aborts with no cash or receipt commit',
    async (kind) => {
      const f = fixture();
      if (kind === 'inactive') f.b.parent = false;
      if (kind === 'drift') f.b.parentBranch = id(90);
      if (kind === 'busy') f.b.parentError = pg('55P03');
      await expect(f.run()).rejects.toMatchObject({ status: kind === 'busy' ? 409 : 404 });
      expect(f.b.cash.size).toBe(0);
      expect(f.b.keys.size).toBe(0);
    },
  );
  it.each(['session', 'permission', 'scope', 'context'] as const)(
    'rechecks %s after parent locks',
    async (kind) => {
      const f = fixture();
      f.b.revokeAtParent = kind;
      await expect(f.run()).rejects.toMatchObject({
        status: kind === 'session' ? 401 : kind === 'context' ? 409 : 403,
      });
      expect(f.b.cash.size).toBe(0);
    },
  );
  it.each(['required', 'arrived-at-gate'] as const)(
    'approval %s never opens or invents an approval request',
    async (kind) => {
      const f = fixture();
      if (kind === 'arrived-at-gate') f.b.policyAtGate = true;
      else f.b.policy = true;
      await expect(f.run()).rejects.toMatchObject({
        status: 409,
        code: 'DEPENDENCY_UNAVAILABLE',
        fieldErrors: [{ code: 'APPROVAL_REQUIRED' }],
      });
      expect(f.allocate).not.toHaveBeenCalled();
      expect(f.b.cash.size).toBe(0);
      expect(f.b.keys.size).toBe(0);
      const q = f.b.queries.find((q) => q.sql.includes('FROM approval_policies p'))!;
      expect(q.sql).toContain('FOR SHARE OF p NOWAIT');
      expect(q.sql).toContain("p.scope_type NOT IN ('COMPANY','BRANCH','COUNTER')");
      expect(q.parameters).toEqual([
        actor.companyId,
        captured,
        captured,
        actor.companyId,
        branch,
        counter,
      ]);
    },
  );
  it.each(['busy', 'missing-migration', 'row-contention'] as const)(
    'policy %s fails closed without retry',
    async (kind) => {
      const f = fixture();
      if (kind === 'busy') f.b.gate = false;
      if (kind === 'missing-migration') f.b.gateError = pg('42883');
      if (kind === 'row-contention') f.b.policyError = pg('55P03');
      await expect(f.run()).rejects.toMatchObject({
        status: kind === 'missing-migration' ? 503 : 409,
      });
      expect(f.b.cash.size).toBe(0);
      expect(f.b.keys.size).toBe(0);
      expect(
        f.b.queries.filter((q) => q.sql.includes('SELECT cash_opening_policy_gate')),
      ).toHaveLength(1);
    },
  );
  it.each(['missing', 'too-long'] as const)(
    'number configuration %s stops before cash insert',
    async (kind) => {
      const f = fixture();
      if (kind === 'missing')
        f.allocate.mockRejectedValue(new AppError(409, 'STATE_CONFLICT', 'No effective sequence'));
      else f.allocate.mockResolvedValue('N'.repeat(65));
      await expect(f.run()).rejects.toMatchObject({ status: 409 });
      expect(f.b.cash.size).toBe(0);
      expect(f.b.keys.size).toBe(0);
    },
  );
  it('late revalidation: scheduled approval becoming effective during numbering withholds the opening', async () => {
    const f = fixture();
    f.b.policyAtNumber = true;
    await expect(f.run()).rejects.toMatchObject({ status: 409, code: 'DEPENDENCY_UNAVAILABLE' });
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.b.cash.size).toBe(0);
    expect(f.b.keys.size).toBe(0);
    expect(f.audit).not.toHaveBeenCalled();
  });
  it('late revalidation: a session expiring during numbering withholds the opening', async () => {
    const f = fixture();
    f.b.expireAtNumber = true;
    await expect(f.run()).rejects.toMatchObject({ status: 401, code: 'AUTH_SESSION_REVOKED' });
    expect(f.allocate).toHaveBeenCalledOnce();
    expect(f.b.cash.size).toBe(0);
    expect(f.b.keys.size).toBe(0);
  });
  it.each(['audit', 'outbox', 'complete', 'commit'] as const)(
    'failure at %s withholds response and invokes model rollback',
    async (stage) => {
      const f = fixture();
      f.b.fail = stage;
      await expect(f.run()).rejects.toThrow('SCRIPTED_' + stage);
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
      expect(f.b.cash.size).toBe(0);
      expect(f.b.keys.size).toBe(0);
      expect(f.b.committedEvidence).toEqual([]);
    },
  );
  it('mismatched inserted opening receipt aborts before evidence/commit', async () => {
    const f = fixture();
    f.b.badReceipt = true;
    await expect(f.run()).rejects.toMatchObject({ status: 503 });
    expect(f.audit).not.toHaveBeenCalled();
    expect(f.b.cash.size).toBe(0);
  });
  it('database unique contention maps to a nonretrying state conflict', async () => {
    const f = fixture();
    f.b.insertError = pg('23505', 'cash_sessions_unfinished_uq');
    await expect(f.run()).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
      retryable: false,
    });
    expect(f.b.keys.size).toBe(0);
  });
  it('controller sends 201/ETag only after commit and sends no success header on commit failure', async () => {
    const f = fixture(),
      controller = new CashSessionOpenController(f.service);
    const reply = {
      code: vi.fn().mockReturnThis(),
      header: vi.fn().mockReturnThis(),
    } as unknown as FastifyReply;
    const request = { actor, id: actor.requestId } as unknown as AuthenticatedRequest;
    f.b.fail = 'commit';
    await expect(controller.open(request, 'failed', body(), reply)).rejects.toThrow();
    expect(reply.code).not.toHaveBeenCalled();
    f.b.fail = null;
    const result = await controller.open(request, 'success', body(), reply);
    expect(result.data.opening_amount).toBe('0.00');
    expect(reply.code).toHaveBeenCalledWith(201);
    expect(reply.header).toHaveBeenCalledWith('ETag', '"v1"');
    expect(f.b.events.at(-1)).toBe('COMMIT');
  });
  it.each(['branch', 'counter', 'warehouse'] as const)(
    'organization %s cash predicate is scoped and full guard stays closed',
    async (kind) => {
      const f = fixture();
      const guard = new OrganizationDependenciesService();
      await expect(
        f.db.transaction().execute((trx) => guard.assertClear(trx, actor.companyId, kind, id(60))),
      ).rejects.toMatchObject({ status: 503, code: 'DEPENDENCY_UNAVAILABLE' });
      const q = f.b.queries.find((q) => q.sql.startsWith('WITH locations AS'))!;
      const snippet = q.sql.slice(
        q.sql.indexOf('EXISTS(SELECT 1 FROM cash_sessions'),
        q.sql.indexOf('OR EXISTS(SELECT 1 FROM sales_orders'),
      );
      expect(snippet).toContain("cash.status<>'CLOSED'");
      expect(snippet).toContain(
        kind === 'branch'
          ? 'cash.branch_id='
          : kind === 'counter'
            ? 'cash.counter_id='
            : 'AND false',
      );
    },
  );
  it('known unfinished cash dependency blocks while no known dependency still never clears full guard', async () => {
    const f = fixture();
    f.b.guardDocuments = true;
    await expect(
      f.db
        .transaction()
        .execute((trx) =>
          new OrganizationDependenciesService().assertClear(
            trx,
            actor.companyId,
            'counter',
            counter,
          ),
        ),
    ).rejects.toMatchObject({ status: 409, code: 'STATE_CONFLICT' });
  });
  it('source migration gates all cash policy changes with the same company key, without privilege expansion', () => {
    const ddl = readFileSync('packages/database/migrations/000056_cash_session_open.sql', 'utf8');
    expect(ddl).toContain('pg_try_advisory_xact_lock');
    expect(ddl).toContain('pg_advisory_xact_lock');
    expect(ddl.match(/'cash-opening-policy:'/g)).toHaveLength(3);
    expect(ddl).toContain(
      "WHEN (OLD.action_code='cash.session.open' OR NEW.action_code='cash.session.open')",
    );
    expect(ddl).toContain('SELECT DISTINCT k FROM unnest(keys) AS t(k) ORDER BY k');
    expect(ddl).not.toMatch(/^\s*(GRANT|ALTER TABLE|DROP|TRUNCATE)\b/mu);
    expect(ddl).not.toContain('SECURITY DEFINER');
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).not.toContain('CashSessionsModule');
  });
});
