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
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { CashCountCaptureService } from '../../src/modules/cash-sessions/cash-count-capture.service.js';
import {
  CASH_CUTOFF_MAX_ENTRIES,
  assessCashVariance,
  cashCents,
  cashDecimal,
  reconstructCashCutoff,
} from '../../src/modules/cash-sessions/cash-ledger-cutoff.js';

const id = (n: number) => `cc000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  requestId: id(4),
  securityEpoch: 1,
};
const branch = id(5),
  counter = id(6),
  sessionId = id(7),
  now = new Date('2026-11-05T12:00:00Z');
const input = (amount = '60.00') => ({
  expected_version: 1,
  count_type: 'CLOSING',
  counted_amount: amount,
});
const entry = (n = 10, amount = '10.00') => ({
  id: id(n),
  company_id: actor.companyId,
  cash_session_id: sessionId,
  posting_id: id(n + 100),
  sequence_no: 1,
  occurred_at: '2026-11-05T11:00:00.000000Z',
  created_at: '2026-11-05T11:00:00.000000Z',
  created_by: actor.userId,
  movement_type: 'SOURCE_CASH',
  amount_delta: amount,
  reference_type: 'synthetic_source',
  reference_id: id(n + 200),
  reason_code_id: null,
  attachment_id: null,
});
const basis = () => ({
  format: 'cash-ledger-cutoff-v1',
  company_id: actor.companyId,
  cash_session_id: sessionId,
  branch_id: branch,
  counter_id: counter,
  cashier_id: actor.userId,
  session_version: 1,
  opening_amount: '50.00',
  captured_at: now.toISOString(),
  entries: [entry()],
  coverage: 'CASH_LEDGER_ONLY',
  source_reconciliation: 'UNAVAILABLE',
});

describe('CSH-CLOSE-01/02 exact variance and immutable ledger projection, synthetic', () => {
  it.each([
    ['60.00', '60.00', '0.00', false],
    ['60.01', '60.00', '0.01', true],
    ['59.99', '60.00', '-0.01', true],
    ['99999999999999999.99', '99999999999999999.98', '0.01', true],
  ])(
    'assesses exact actual %s against %s without approving close',
    (actual, expected, variance, required) => {
      expect(assessCashVariance(actual, expected)).toEqual({
        variance_amount: variance,
        classification: required ? 'APPROVAL_REQUIRED' : 'BALANCED',
        reason_required: required,
        independent_approval_required: required,
      });
    },
  );
  it.each(['', '1', '1.001', '1e3', 'NaN', '100000000000000000.00'])(
    'refuses malformed money %j',
    (value) => expect(() => cashCents(value)).toThrow(),
  );
  it('refuses negative physical cash and decimal overflow instead of rounding', () => {
    expect(() => assessCashVariance('-1.00', '0.00')).toThrow();
    expect(() => cashDecimal(10000000000000000000n)).toThrow();
    expect(() => assessCashVariance('99999999999999999.99', '-99999999999999999.99')).toThrow();
  });
  it('counts opening once, nets immutable compensating rows, preserves input and hashes canonical order', () => {
    const source = basis();
    source.entries = [entry(11, '-10.00'), entry(10, '10.00')];
    const before = structuredClone(source);
    const result = reconstructCashCutoff(source);
    expect(result.cash_ledger_amount).toBe('50.00');
    expect(result.close_eligible).toBe(false);
    expect(source).toEqual(before);
    expect(
      reconstructCashCutoff({ ...source, entries: [...source.entries].reverse() }).basis_hash,
    ).toBe(result.basis_hash);
    expect(
      reconstructCashCutoff({ ...source, entries: [entry(11, '-9.00'), entry(10, '10.00')] })
        .basis_hash,
    ).not.toBe(result.basis_hash);
  });
  it.each([
    'missing',
    'cross-company',
    'cross-session',
    'duplicate-id',
    'duplicate-posting',
    'zero',
    'opening-duplicate',
    'future-created',
    'client-complete',
    'over-limit',
  ])('fails closed for %s basis', (kind) => {
    const source: Record<string, unknown> = { ...basis() };
    if (kind === 'missing') delete source.entries;
    if (kind === 'cross-company') source.entries = [{ ...entry(), company_id: id(99) }];
    if (kind === 'cross-session') source.entries = [{ ...entry(), cash_session_id: id(99) }];
    if (kind === 'duplicate-id') source.entries = [entry(), entry()];
    if (kind === 'duplicate-posting') source.entries = [entry(), { ...entry(), id: id(99) }];
    if (kind === 'zero') source.entries = [entry(10, '-0.00')];
    if (kind === 'opening-duplicate')
      source.entries = [{ ...entry(), movement_type: 'OPENING_FLOAT' }];
    if (kind === 'future-created')
      source.entries = [{ ...entry(), created_at: '2026-11-06T00:00:00Z' }];
    if (kind === 'client-complete') source.source_reconciliation = 'COMPLETE';
    if (kind === 'over-limit')
      source.entries = Array.from({ length: CASH_CUTOFF_MAX_ENTRIES + 1 }, (_, n) => entry(10 + n));
    expect(() => reconstructCashCutoff(source)).toThrow();
  });
  it('an empty committed ledger remains source-unreconciled, never proof of zero obligations', () => {
    const result = reconstructCashCutoff({ ...basis(), entries: [] });
    expect(result.cash_ledger_amount).toBe('50.00');
    expect(result.basis.source_reconciliation).toBe('UNAVAILABLE');
    expect(result.closing_status).toBe('BLOCKED');
  });
});

type KeyRow = {
  id: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: unknown;
  expires_at: Date;
};
type CountRow = {
  id: string;
  company_id: string;
  cash_session_id: string;
  count_type: string;
  counted_amount: string;
  counted_by: string;
  occurred_at: string;
  basis_json: unknown;
  basis_hash: string;
};
// Real Kysely coordinator/compiler and IdempotencyService; scripted rows and rollback model only.
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  keys = new Map<string, KeyRow>();
  counts = new Map<string, CountRow>();
  committed: string[] = [];
  pending: string[] = [];
  owner = {
    id: sessionId,
    company_id: actor.companyId,
    branch_id: branch,
    counter_id: counter,
    cashier_id: actor.userId,
    status: 'CLOSING',
    version_no: 1,
    opening_amount: '50.00',
  };
  rows: unknown[] = [entry()];
  session = true;
  permission = true;
  scope = true;
  selected = counter;
  clock: unknown = now;
  fail: 'audit' | 'outbox' | 'complete' | 'commit' | null = null;
  queryError: Error | null = null;
  expireAtLedger = false;
  private backup: {
    keys: Map<string, KeyRow>;
    counts: Map<string, CountRow>;
    owner: typeof this.owner;
  } | null = null;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
    this.backup = {
      keys: structuredClone(this.keys),
      counts: structuredClone(this.counts),
      owner: { ...this.owner },
    };
    this.pending = [];
  }
  async commitTransaction() {
    this.events.push('COMMIT');
    if (this.fail === 'commit') throw new Error('SCRIPTED_commit');
    this.committed.push(...this.pending);
    this.pending = [];
    this.backup = null;
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
    if (this.backup) {
      this.keys = this.backup.keys;
      this.counts = this.backup.counts;
      this.owner = this.backup.owner;
    }
    this.pending = [];
    this.backup = null;
  }
  async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(query);
    const s = query.sql,
      p = query.parameters;
    let rows: unknown[] = [];
    if (s.includes('FROM user_sessions session')) {
      this.events.push('ACTOR');
      if (this.session) rows = [{ selected_branch_id: branch, selected_counter_id: this.selected }];
    } else if (s.includes('SELECT pg_advisory_xact_lock')) this.events.push('KEY_LOCK');
    else if (s.includes('FROM idempotency_keys')) {
      const r = this.keys.get(`${p[0]}:${p[1]}:${p[2]}`);
      if (r) rows = [r];
    } else if (s.includes('INSERT INTO idempotency_keys'))
      this.keys.set(`${p[1]}:${p[2]}:${p[3]}`, {
        id: p[0] as string,
        request_hash: p[4] as string,
        resource_type: null,
        resource_id: null,
        response_code: null,
        response_json: null,
        expires_at: new Date('2099-01-01'),
      });
    else if (s.includes('UPDATE idempotency_keys')) {
      if (this.fail === 'complete') throw new Error('SCRIPTED_complete');
      const r = [...this.keys.values()].find((v) => v.id === p[5]);
      if (!r) throw new Error('Missing scripted key');
      Object.assign(r, {
        response_code: p[0],
        response_json: JSON.parse(p[1] as string),
        resource_type: p[2],
        resource_id: p[3],
      });
    } else if (s.includes('FROM cash_sessions s')) {
      this.events.push('HEADER_LOCK');
      rows = [{ ...this.owner }];
    } else if (s.includes('FROM cash_movements')) {
      this.events.push('LEDGER');
      if (this.queryError) throw this.queryError;
      rows = this.rows;
      if (this.expireAtLedger) this.session = false;
    } else if (s.includes('SELECT clock_timestamp()')) rows = [{ captured_at: this.clock }];
    else if (s.includes('INSERT INTO cash_counts')) {
      this.events.push('COUNT_INSERT');
      const r: CountRow = {
        id: p[0] as string,
        company_id: p[1] as string,
        cash_session_id: p[2] as string,
        count_type: 'CLOSING',
        counted_amount: p[3] as string,
        counted_by: p[4] as string,
        occurred_at: (p[5] as Date).toISOString(),
        basis_json: JSON.parse(p[6] as string),
        basis_hash: p[7] as string,
      };
      this.counts.set(r.id, r);
    } else if (s.includes('FROM cash_counts')) {
      const r = this.counts.get(p[1] as string);
      if (r) rows = [r];
    } else if (s.includes('UPDATE cash_sessions')) {
      this.owner.version_no++;
      rows = [{ version_no: this.owner.version_no }];
    } else throw new Error('Unexpected scripted query: ' + s.slice(0, 100));
    return { rows: rows as R[], numAffectedRows: 1n };
  }
  async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No scripted streaming');
  }
}
const databases: Kysely<DatabaseSchema>[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((d) => d.destroy()));
});
function fixture() {
  const boundary = new Boundary();
  const db = new Kysely<DatabaseSchema>({
    dialect: {
      createDriver: () => boundary,
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (d) => new PostgresIntrospector(d),
    },
  });
  databases.push(db);
  const access = {
    hasPermission: vi.fn(async () => boundary.permission),
    scopes: vi.fn(async () => []),
    isContextAllowed: vi.fn(() => boundary.scope),
  } as unknown as AccessPolicyService;
  const audit = {
    append: vi.fn(async () => {
      if (boundary.fail === 'audit') throw new Error('SCRIPTED_audit');
      boundary.pending.push('AUDIT');
    }),
  } as unknown as AuditService;
  const outbox = {
    append: vi.fn(async () => {
      if (boundary.fail === 'outbox') throw new Error('SCRIPTED_outbox');
      boundary.pending.push('OUTBOX');
    }),
  } as unknown as OutboxService;
  const service = new CashCountCaptureService(access, new IdempotencyService(), audit, outbox);
  const capture = (body: unknown = input(), key = 'synthetic-count') =>
    db.transaction().execute((trx) => service.capture(trx, actor, sessionId, key, body));
  return { boundary, db, service, capture, audit, outbox };
}

describe('CSH-CLOSE-03/04 internal count transaction participant (fake database)', () => {
  it('captures one immutable ledger cutoff/count and evidence without closing or rewriting caches', async () => {
    const f = fixture();
    const value = await f.capture();
    expect(value).toMatchObject({
      counted_amount: '60.00',
      cash_ledger_amount: '60.00',
      entry_count: 1,
      session_version: 2,
      close_eligible: false,
      closing_status: 'BLOCKED',
      source_reconciliation: 'UNAVAILABLE',
    });
    expect(f.boundary.counts.size).toBe(1);
    expect(f.boundary.committed).toEqual(['AUDIT', 'OUTBOX']);
    expect(f.boundary.owner.status).toBe('CLOSING');
    const header = f.boundary.queries.find((q) => q.sql.includes('FROM cash_sessions s'))!;
    expect(header.sql).toContain('FOR UPDATE OF s NOWAIT');
    expect(header.parameters).toEqual([actor.companyId, sessionId]);
    const ledger = f.boundary.queries.find((q) => q.sql.includes('FROM cash_movements'))!;
    expect(ledger.parameters).toEqual([actor.companyId, sessionId, CASH_CUTOFF_MAX_ENTRIES + 1]);
    expect(f.boundary.events.indexOf('HEADER_LOCK')).toBeLessThan(
      f.boundary.events.indexOf('LEDGER'),
    );
    expect(
      f.boundary.queries.some(
        (q) =>
          /UPDATE cash_sessions/.test(q.sql) &&
          /expected_amount_cache|actual_amount_cache|variance_amount_cache|SET status/.test(q.sql),
      ),
    ).toBe(false);
  });
  it('accepts explicit zero and preserves count history on the next valid version', async () => {
    const f = fixture();
    await f.capture(input('0.00'));
    await f.capture({ ...input('1.00'), expected_version: 2 }, 'another-count');
    expect(f.boundary.counts.size).toBe(2);
    expect([...f.boundary.counts.values()].map((v) => v.counted_amount)).toEqual(['0.00', '1.00']);
    expect(f.boundary.owner.version_no).toBe(3);
  });
  it('replays original count under current authority after lifecycle changes without new evidence', async () => {
    const f = fixture();
    const old = await f.capture();
    f.boundary.owner.status = 'CLOSED';
    f.boundary.owner.version_no = 10;
    expect(await f.capture()).toEqual(old);
    expect(f.boundary.counts.size).toBe(1);
    expect(f.boundary.committed).toHaveLength(2);
  });
  it('rejects changed payload with the same idempotency key', async () => {
    const f = fixture();
    await f.capture();
    await expect(f.capture(input('61.00'))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(f.boundary.counts.size).toBe(1);
  });
  it.each([
    'permission',
    'session',
    'scope',
    'company',
    'cashier',
    'context',
    'stale',
    'open',
    'reopened',
    'closed',
  ])('withholds a fresh count on %s failure', async (kind) => {
    const f = fixture();
    if (kind === 'permission') f.boundary.permission = false;
    if (kind === 'session') f.boundary.session = false;
    if (kind === 'scope') f.boundary.scope = false;
    if (kind === 'company') f.boundary.owner.company_id = id(99);
    if (kind === 'cashier') f.boundary.owner.cashier_id = id(99);
    if (kind === 'context') f.boundary.selected = id(99);
    if (kind === 'stale') f.boundary.owner.version_no = 2;
    if (kind === 'open') f.boundary.owner.status = 'OPEN';
    if (kind === 'reopened') f.boundary.owner.status = 'REOPENED';
    if (kind === 'closed') f.boundary.owner.status = 'CLOSED';
    await expect(f.capture()).rejects.toThrow();
    expect(f.boundary.counts.size).toBe(0);
    expect(f.boundary.keys.size).toBe(0);
    expect(f.boundary.committed).toHaveLength(0);
  });
  it.each(['audit', 'outbox', 'complete', 'commit'] as const)(
    'does not return a committed capture on %s failure (rollback model)',
    async (fail) => {
      const f = fixture();
      f.boundary.fail = fail;
      await expect(f.capture()).rejects.toThrow('SCRIPTED_');
      expect(f.boundary.counts.size).toBe(0);
      expect(f.boundary.owner.version_no).toBe(1);
      expect(f.boundary.keys.size).toBe(0);
      expect(f.boundary.committed).toHaveLength(0);
      expect(f.boundary.events).toContain('ROLLBACK');
    },
  );
  it.each(['42P01', '42703', '55P03'])(
    'maps unavailable/contended ledger %s without a partial count',
    async (code) => {
      const f = fixture();
      f.boundary.queryError = Object.assign(new Error('SCRIPTED'), { code });
      await expect(f.capture()).rejects.toMatchObject({ status: code === '55P03' ? 409 : 503 });
      expect(f.boundary.counts.size).toBe(0);
    },
  );
  it('revalidates expiry after cutoff read, before count insert', async () => {
    const f = fixture();
    f.boundary.expireAtLedger = true;
    await expect(f.capture()).rejects.toMatchObject({ status: 401 });
    expect(f.boundary.counts.size).toBe(0);
  });
  it('rejects client completeness, denominations and unrelated count modes at this internal boundary', async () => {
    const f = fixture();
    for (const body of [
      { ...input(), coverage: 'COMPLETE' },
      { ...input(), denomination_json: [] },
      { ...input(), count_type: 'OPENING' },
      input('-1.00'),
    ])
      await expect(f.capture(body)).rejects.toThrow();
    expect(f.boundary.queries).toHaveLength(0);
  });
  it('withholds tampered replay snapshot/hash and replay after scope revocation', async () => {
    const f = fixture();
    await f.capture();
    const row = [...f.boundary.counts.values()][0]!;
    row.basis_hash = '0'.repeat(64);
    await expect(f.capture()).rejects.toMatchObject({ status: 503 });
    f.boundary.scope = false;
    await expect(f.capture()).rejects.toMatchObject({ status: 404 });
    expect(f.boundary.counts.size).toBe(1);
  });
  it('fails closed for oversized/invalid snapshots or a missing server capture clock', async () => {
    const f = fixture();
    f.boundary.clock = null;
    await expect(f.capture()).rejects.toMatchObject({ status: 503 });
    f.boundary.clock = now;
    f.boundary.rows = [{ ...entry(), company_id: id(99) }];
    await expect(f.capture()).rejects.toMatchObject({ status: 503 });
    expect(f.boundary.counts.size).toBe(0);
  });
  it('keeps schema append-only/barrier and runtime endpoints inactive (static only)', () => {
    const migration = readFileSync(
      'packages/database/migrations/000057_cash_ledger_count_foundation.sql',
      'utf8',
    );
    expect(migration).toContain('UNIQUE (posting_id,sequence_no)');
    expect(migration).toContain('FOR UPDATE NOWAIT');
    expect(migration).toContain("owner_status<>'OPEN'");
    expect(migration).toContain('BEFORE UPDATE OR DELETE ON cash_movements');
    expect(migration).toContain('BEFORE UPDATE OR DELETE ON cash_counts');
    expect(migration).not.toMatch(/\bGRANT\s+(?:SELECT|INSERT|UPDATE|ALL)\b|TRUNCATE\s+TABLE/i);
    // SIP-06a (Owner 2026-11-14): registered in AppModule behind SalesRuntimeGuard.
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain('CashSessionsModule');
    expect(
      readFileSync(
        'apps/api/src/modules/organization-context/organization-dependencies.service.ts',
        'utf8',
      ),
    ).toContain('throw deactivationUnknown()');
    expect(
      readFileSync('apps/api/src/modules/cash-sessions/cash-count-capture.service.ts', 'utf8'),
    ).not.toContain('@Controller');
  });
});
