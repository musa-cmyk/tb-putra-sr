import type { NonCashPaymentService } from '../../src/modules/payments/noncash-payment.service.js';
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
import type { FastifyReply } from 'fastify';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import { CashPaymentPostService } from '../../src/modules/payments/cash-payment-post.service.js';
import { CashPaymentPostController } from '../../src/modules/payments/cash-payment-post.controller.js';
import { cashAmount } from '../../src/modules/payments/cash-payment-contract.js';
import type { AuthenticatedRequest } from '../../src/common/contracts.js';
const id = (n: number) => `d4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const branch = id(5),
  counter = id(6),
  drawer = id(7),
  receipt = id(8),
  line = id(9),
  method = id(10),
  customer = id(11),
  invoice = id(12);
const body = () => ({
  expected_version: 5,
  cash_tenders: [{ payment_line_id: line, tendered_amount: '100.00', change_amount: '20.00' }],
  allocations: [{ payment_line_id: line, sales_invoice_id: invoice, amount: '80.00' }],
});
const money = (n: bigint) =>
  `${n < 0n ? '-' : ''}${(n < 0n ? -n : n) / 100n}.${((n < 0n ? -n : n) % 100n).toString().padStart(2, '0')}`;
const cents = (s: string) => BigInt(s.replace('.', ''));
type Key = {
  id: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: unknown;
  expires_at: Date;
};
function initial() {
  return {
    header: {
      id: receipt,
      branch_id: branch,
      customer_id: customer as string | null,
      cash_session_id: drawer as string | null,
      status: 'DRAFT',
      version_no: 5,
      total_amount: '80.00',
    },
    lines: [
      {
        id: line,
        company_id: actor.companyId,
        payment_receipt_id: receipt,
        line_no: 1,
        payment_method_id: method,
        amount: '80.00',
        settlement_status: 'UNSETTLED',
        reference_no: null as string | null,
      },
    ],
    invoice: {
      id: invoice,
      branch_id: branch,
      customer_id: customer,
      status: 'POSTED',
      version_no: 3,
      original_amount: '100.00',
      paid_amount_cache: '20.00',
      remaining_amount_cache: '80.00',
    },
    cash: {
      id: drawer,
      branch_id: branch,
      counter_id: counter,
      cashier_id: actor.userId,
      status: 'OPEN',
      opening_amount: '10.00',
      expected_amount_cache: '10.00',
    },
    ar: 8000n,
    cashNet: 0n,
    allocations: [] as string[],
    arWrites: [] as string[],
    tenders: [] as unknown[],
    movements: [] as string[],
    evidence: [] as string[],
    posting: null as string | null,
  };
}
// Actual Kysely compiler/coordinator and IdempotencyService over a SCRIPTED driver.
// Not PostgreSQL: SQL constraints, row locks and concurrency outcomes are not executed/proven.
class Boundary implements Driver, DatabaseConnection {
  state = initial();
  draftBasis = {
    payment_line_id: line,
    sales_invoice_id: invoice,
    invoice_version_no: 3,
    receipt_version_no: 5,
    method_version: 2,
    context_id: id(13),
    context_version: 1,
    amount: '80.00',
    tendered_amount: '100.00',
    change_amount: '20.00',
  };

  keys = new Map<string, Key>();
  events: string[] = [];
  queries: CompiledQuery[] = [];
  snapshot: { state: ReturnType<typeof initial>; keys: Map<string, Key> } | null = null;
  session = true;
  permission = true;
  scope = true;
  selectedBranch: string | null = branch;
  selectedCounter: string | null = counter;
  methodType = 'CASH';
  methodCount = 1;
  requiresReference = false;
  contextVersion = 1;
  sourceCount = '2';
  noCustomer = false;
  noInvoice = false;
  badCashControl = false;
  fail: string | null = null;
  revokeAtEvidence: 'session' | 'permission' | 'scope' | 'context' | 'method' | null = null;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
    this.snapshot = { state: structuredClone(this.state), keys: structuredClone(this.keys) };
  }
  async commitTransaction() {
    this.events.push('COMMIT');
    if (this.fail === 'COMMIT') throw new Error('SCRIPTED_COMMIT');
    this.snapshot = null;
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
    if (this.snapshot) {
      this.state = this.snapshot.state;
      this.keys = this.snapshot.keys;
    }
    this.snapshot = null;
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql,
      p = q.parameters;
    let rows: unknown[] = [];
    if (this.fail && s.includes(this.fail)) throw new Error('SCRIPTED_' + this.fail);
    if (s.includes('FROM user_sessions s')) {
      this.events.push('AUTH');
      if (this.session)
        rows = [
          { selected_branch_id: this.selectedBranch, selected_counter_id: this.selectedCounter },
        ];
    } else if (s.includes('SELECT pg_advisory_xact_lock')) this.events.push('IDEM_LOCK');
    else if (s.includes('FROM idempotency_keys')) {
      const row = this.keys.get(`${p[0]}:${p[1]}:${p[2]}`);
      if (row) rows = [row];
    } else if (s.includes('INSERT INTO idempotency_keys'))
      this.keys.set(`${p[1]}:${p[2]}:${p[3]}`, {
        id: p[0] as string,
        request_hash: p[4] as string,
        resource_type: null,
        resource_id: null,
        response_code: null,
        response_json: null,
        expires_at: new Date('2099-01-01T00:00:00Z'),
      });
    else if (s.includes('UPDATE idempotency_keys')) {
      this.events.push('COMPLETE');
      const row = [...this.keys.values()].find((k) => k.id === p[5]);
      if (!row) throw new Error('Missing fake claim');
      Object.assign(row, {
        response_code: p[0],
        response_json: JSON.parse(p[1] as string),
        resource_type: p[2],
        resource_id: p[3],
      });
    } else if (s.includes('FROM payment_cash_drafts')) rows = [this.draftBasis];
    else if (s.includes('SELECT version_no FROM payment_receipts'))
      rows = [{ version_no: this.state.header.version_no }];
    else if (s.includes('FROM payment_receipts WHERE')) rows = [this.state.header];
    else if (s.includes('FROM payment_postings p')) {
      if (p[1] === this.state.posting) rows = [{ counter_id: counter }];
    } else if (s.includes('SELECT counter_id FROM cash_sessions'))
      rows = [{ counter_id: this.state.cash.counter_id }];
    else if (s.includes('JOIN counters c')) rows = [this.state.cash];
    else if (s.includes('LEFT JOIN cash_movements'))
      rows = [
        {
          balance: this.badCashControl
            ? '999.00'
            : money(cents(this.state.cash.opening_amount) + this.state.cashNet),
        },
      ];
    else if (s.includes('FROM payment_lines')) rows = this.state.lines;
    else if (s.includes('FROM payment_methods m JOIN payment_method_contexts c'))
      rows = Array.from({ length: this.methodCount }, () => ({
        id: id(13),
        method_version: 2,
        context_version: this.contextVersion,
        method_type: this.methodType,
        requires_reference: this.requiresReference,
        creates_deposit: false,
        creates_receivable: false,
      }));
    else if (s.includes('FROM customers')) {
      if (!this.noCustomer) rows = [{ id: customer }];
    } else if (s.includes('FROM sales_invoices')) {
      if (!this.noInvoice) rows = [this.state.invoice];
    } else if (s.includes('FROM receivable_ledger WHERE'))
      rows = [
        {
          row_count: this.sourceCount,
          balance: this.sourceCount === '0' ? null : money(this.state.ar),
        },
      ];
    else if (s.includes('SELECT clock_timestamp()'))
      rows = [{ posted_at: new Date('2026-11-06T10:00:00Z') }];
    else if (s.includes('UPDATE payment_lines')) {
      this.events.push('LINE');
      this.state.lines[0]!.settlement_status = 'SETTLED';
      this.state.header.version_no++;
    } else if (s.includes('INSERT INTO payment_cash_tenders')) {
      this.events.push('TENDER');
      this.state.tenders.push([...p]);
    } else if (s.includes('UPDATE payment_receipts')) {
      this.events.push('RECEIPT');
      this.state.header.status = 'POSTED';
      this.state.header.version_no++;
    } else if (s.includes('INSERT INTO payment_allocations')) {
      this.events.push('ALLOCATION');
      this.state.allocations.push(p[5] as string);
      this.state.header.version_no++;
    } else if (s.includes('INSERT INTO receivable_ledger')) {
      this.events.push('AR');
      this.state.ar -= cents(p[9] as string);
      this.state.arWrites.push(money(-cents(p[9] as string)));
    } else if (s.includes('UPDATE sales_invoices')) {
      this.events.push('INVOICE');
      this.state.invoice.paid_amount_cache = p[0] as string;
      this.state.invoice.remaining_amount_cache = p[1] as string;
    } else if (s.includes('INSERT INTO cash_movements')) {
      this.events.push('CASH');
      const n = cents(p[7] as string) * (s.includes("'PAYMENT_CHANGE'") ? -1n : 1n);
      this.state.cashNet += n;
      this.state.movements.push(money(n));
    } else if (s.includes('UPDATE cash_sessions')) {
      this.events.push('CASH_CACHE');
      this.state.cash.expected_amount_cache = p[0] as string;
    } else if (s.includes('INSERT INTO payment_postings')) {
      this.events.push('POSTING');
      this.state.posting = p[0] as string;
    } else throw new Error('Unexpected fake SQL: ' + s.slice(0, 120));
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No streaming');
  }
}
const dbs: Kysely<DatabaseSchema>[] = [];
function fixture() {
  const b = new Boundary(),
    db = new Kysely<DatabaseSchema>({
      dialect: {
        createDriver: () => b,
        createAdapter: () => new PostgresAdapter(),
        createQueryCompiler: () => new PostgresQueryCompiler(),
        createIntrospector: (k) => new PostgresIntrospector(k),
      },
    });
  dbs.push(db);
  const access = new AccessPolicyService(db);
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
  const audit = vi.fn(async (..._args: Parameters<AuditService['append']>) => {
    b.events.push('AUDIT');
    if (b.fail === 'AUDIT') throw new Error('SCRIPTED_AUDIT');
    b.state.evidence.push('AUDIT');
    return id(90);
  });
  const outbox = vi.fn(async (..._args: Parameters<OutboxService['append']>) => {
    b.events.push('OUTBOX');
    if (b.fail === 'OUTBOX') throw new Error('SCRIPTED_OUTBOX');
    b.state.evidence.push('OUTBOX');
    if (b.revokeAtEvidence === 'session') b.session = false;
    if (b.revokeAtEvidence === 'permission') b.permission = false;
    if (b.revokeAtEvidence === 'scope') b.scope = false;
    if (b.revokeAtEvidence === 'context') b.selectedCounter = id(99);
    if (b.revokeAtEvidence === 'method') b.methodCount = 0;
    return id(91);
  });
  const svc = new CashPaymentPostService(
    db,
    access,
    new IdempotencyService(),
    { append: audit },
    { append: outbox },
  );
  const run = (input: unknown = body(), key = 'original-post-intent') =>
    svc.post(actor, key, receipt, input);
  return { b, svc, run, audit, outbox };
}
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('CMD-04 / AC-PAY-01-02..05 owner decision 2026-11-06 — synthetic only', () => {
  it('retains 80, snapshots tender 100/change20, posts one AR80 and cash net80, then commits evidence/receipt', async () => {
    const f = fixture(),
      result = await f.run();
    expect(result).toMatchObject({
      id: receipt,
      status: 'POSTED',
      version_no: 8,
      total_amount: '80.00',
      unallocated_amount: '0.00',
    });
    expect(f.b.state.ar).toBe(0n);
    expect(f.b.state.arWrites).toEqual(['-80.00']);
    expect(f.b.state.allocations).toEqual(['80.00']);
    expect(f.b.state.movements).toEqual(['100.00', '-20.00']);
    expect(f.b.state.cash.expected_amount_cache).toBe('90.00');
    expect(f.b.state.tenders[0]).toEqual(expect.arrayContaining(['80.00', '100.00', '20.00']));
    expect(f.b.state.invoice).toMatchObject({
      paid_amount_cache: '100.00',
      remaining_amount_cache: '0.00',
    });
    expect(f.b.state.evidence).toEqual(['AUDIT', 'OUTBOX']);
    expect(f.b.events.at(-1)).toBe('COMMIT');
    expect(f.b.events.indexOf('LINE')).toBeGreaterThan(f.b.events.indexOf('IDEM_LOCK'));
    const auditTrx = f.audit.mock.calls[0]?.[0],
      outboxTrx = f.outbox.mock.calls[0]?.[0];
    expect(auditTrx).toBe(outboxTrx);
    expect(f.b.queries.some((q) => q.sql.includes("SET status='VERIFIED'"))).toBe(false);
    expect(f.b.queries.some((q) => /^INSERT INTO customer_deposit_ledger\b/u.test(q.sql))).toBe(
      false,
    );
  });
  it('partial invoice payment remains allowed when all receipt funds are allocated', async () => {
    const f = fixture();
    f.b.state.header.total_amount = '40.00';
    Object.assign(f.b.draftBasis, {
      amount: '40.00',
      tendered_amount: '40.00',
      change_amount: '0.00',
    });
    f.b.state.lines[0]!.amount = '40.00';
    const request = body();
    request.cash_tenders[0]!.tendered_amount = '40.00';
    request.cash_tenders[0]!.change_amount = '0.00';
    request.allocations[0]!.amount = '40.00';
    await f.run(request);
    expect(f.b.state.ar).toBe(4000n);
    expect(f.b.state.movements).toEqual(['40.00']);
    expect(f.b.state.invoice.remaining_amount_cache).toBe('40.00');
    expect(f.b.queries.find((q) => q.sql.includes('UPDATE sales_invoices'))?.parameters[2]).toBe(
      'PARTIAL',
    );
  });
  it('cash arithmetic exceeds binary safe integer without loss', () => {
    expect(cashAmount('9007199254740993.02', '0.01', '9007199254740993.01').amount).toBe(
      '9007199254740993.01',
    );
  });
  it.each(['-1.00', '0.001', '100000000000000000.00', 'NaN'])(
    'invalid tender %s is rejected before DB',
    async (v) => {
      const f = fixture(),
        request = body();
      request.cash_tenders[0]!.tendered_amount = v;
      await expect(f.run(request)).rejects.toThrow();
      expect(f.b.events).toEqual([]);
    },
  );
  it('client cannot supply company, posting status or a fake verifier', async () => {
    const f = fixture();
    await expect(f.run({ ...body(), company_id: id(99), status: 'VERIFIED' })).rejects.toThrow();
    expect(f.b.events).toEqual([]);
  });
  it.each(['session', 'permission', 'scope', 'context'] as const)(
    'current %s is enforced before writes',
    async (kind) => {
      const f = fixture();
      if (kind === 'session') f.b.session = false;
      if (kind === 'permission') f.b.permission = false;
      if (kind === 'scope') f.b.scope = false;
      if (kind === 'context') f.b.selectedCounter = id(99);
      await expect(f.run()).rejects.toMatchObject({
        status:
          kind === 'session' ? 401 : kind === 'permission' ? 403 : kind === 'scope' ? 404 : 409,
      });
      expect(f.b.state.posting).toBeNull();
      expect(f.b.keys.size).toBe(0);
    },
  );
  it('out-of-scope POSTED receipt returns scoped 404 before state/OCC conflict', async () => {
    const f = fixture();
    f.b.scope = false;
    f.b.state.header.status = 'POSTED';
    await expect(f.run()).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
    expect(f.b.state.arWrites).toEqual([]);
  });
  it.each(['BANK_TRANSFER', 'QRIS', 'CARD', 'GIRO', 'DEPOSIT', 'OTHER'])(
    'unsupported %s never becomes a verified cash receipt',
    async (type) => {
      const f = fixture();
      f.b.methodType = type;
      await expect(f.run()).rejects.toMatchObject({ status: 503 });
      expect(f.b.events).not.toContain('LINE');
    },
  );
  it.each([0, 2])('missing/ambiguous method contexts count=%s fail closed', async (count) => {
    const f = fixture();
    f.b.methodCount = count;
    await expect(f.run()).rejects.toMatchObject({ status: 503 });
    expect(f.b.state.posting).toBeNull();
  });
  it('required method reference cannot be omitted', async () => {
    const f = fixture();
    f.b.requiresReference = true;
    await expect(f.run()).rejects.toMatchObject({ status: 422 });
  });
  it('wrong tender calculation aborts', async () => {
    const f = fixture(),
      request = body();
    request.cash_tenders[0]!.change_amount = '10.00';
    await expect(f.run(request)).rejects.toMatchObject({ status: 409 });
  });
  it('duplicate or cross-receipt tender binding is rejected', async () => {
    const f = fixture(),
      request = body();
    request.cash_tenders.push({ ...request.cash_tenders[0]! });
    await expect(f.run(request)).rejects.toMatchObject({ status: 409 });
  });
  it('positive unallocated amount is blocked without implicit deposit', async () => {
    const f = fixture(),
      request = body();
    request.allocations[0]!.amount = '79.00';
    await expect(f.run(request)).rejects.toMatchObject({ status: 409 });
    expect(f.b.state.arWrites).toEqual([]);
  });
  it('invoice outstanding is rechecked instead of trusting allocated client amount', async () => {
    const f = fixture();
    f.b.state.ar = 7000n;
    f.b.state.invoice.remaining_amount_cache = '70.00';
    f.b.state.invoice.paid_amount_cache = '30.00';
    await expect(f.run()).rejects.toMatchObject({ status: 422 });
    expect(f.b.state.posting).toBeNull();
  });
  it.each([
    'missing-ledger',
    'ledger-cache',
    'cash-cache',
    'wrong-customer',
    'wrong-branch',
    'inactive-invoice',
    'closed-drawer',
    'wrong-cashier',
    'stale-version',
    'verified-receipt',
    'unknown-settlement',
  ])('canonical source %s withholds all effects', async (kind) => {
    const f = fixture();
    if (kind === 'missing-ledger') f.b.sourceCount = '0';
    if (kind === 'ledger-cache') f.b.state.ar = 7900n;
    if (kind === 'cash-cache') f.b.badCashControl = true;
    if (kind === 'wrong-customer') f.b.state.invoice.customer_id = id(99);
    if (kind === 'wrong-branch') f.b.state.invoice.branch_id = id(99);
    if (kind === 'inactive-invoice') f.b.state.invoice.status = 'DRAFT';
    if (kind === 'closed-drawer') f.b.state.cash.status = 'CLOSED';
    if (kind === 'wrong-cashier') f.b.state.cash.cashier_id = id(99);
    if (kind === 'stale-version') f.b.state.header.version_no = 6;
    if (kind === 'verified-receipt') f.b.state.header.status = 'VERIFIED';
    if (kind === 'unknown-settlement') f.b.state.lines[0]!.settlement_status = 'LEGACY_UNKNOWN';
    await expect(f.run()).rejects.toThrow();
    expect(f.b.state.arWrites).toEqual([]);
    expect(f.b.keys.size).toBe(0);
  });
  it.each([
    'INSERT INTO payment_allocations',
    'INSERT INTO receivable_ledger',
    'UPDATE sales_invoices',
    'INSERT INTO cash_movements',
    'INSERT INTO payment_postings',
    'AUDIT',
    'OUTBOX',
    'UPDATE idempotency_keys',
    'COMMIT',
  ])('failure at %s rolls back the scripted state and returns no posted result', async (stage) => {
    const f = fixture(),
      before = structuredClone(f.b.state);
    f.b.fail = stage;
    await expect(f.run()).rejects.toThrow('SCRIPTED_' + stage);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
    expect(f.b.state).toEqual(before);
    expect(f.b.keys.size).toBe(0);
  });
  it.each(['session', 'permission', 'scope', 'context', 'method'] as const)(
    'late %s change during evidence withholds response and rolls back',
    async (kind) => {
      const f = fixture(),
        before = structuredClone(f.b.state);
      f.b.revokeAtEvidence = kind;
      await expect(f.run()).rejects.toThrow();
      expect(f.b.state).toEqual(before);
      expect(f.b.events.at(-1)).toBe('ROLLBACK');
    },
  );
  it('same-key replay returns original receipt after cash closure without a second ledger effect', async () => {
    const f = fixture(),
      first = await f.run(),
      after = structuredClone(f.b.state);
    f.b.state.cash.status = 'CLOSED';
    f.b.selectedCounter = id(99);
    const mark = f.b.events.length;
    expect(await f.run()).toEqual(first);
    expect(f.b.events.slice(mark)).not.toContain('AR');
    expect(f.b.state.arWrites).toEqual(after.arWrites);
    expect(f.audit).toHaveBeenCalledOnce();
  });
  it('unknown-result retry with a changed payload conflicts on the actual idempotency hash', async () => {
    const f = fixture();
    await f.run();
    const request = body();
    request.cash_tenders[0]!.tendered_amount = '101.00';
    request.cash_tenders[0]!.change_amount = '21.00';
    await expect(f.run(request)).rejects.toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(f.audit).toHaveBeenCalledOnce();
  });
  it.each(['permission', 'scope'] as const)('replay rechecks current %s', async (kind) => {
    const f = fixture();
    await f.run();
    if (kind === 'permission') f.b.permission = false;
    else f.b.scope = false;
    await expect(f.run()).rejects.toThrow();
    expect(f.audit).toHaveBeenCalledOnce();
  });
  it.each(['invoice', 'method', 'target', 'tender'] as const)(
    'immutable draft blocks changed %s',
    async (kind) => {
      const f = fixture(),
        input = body();
      if (kind === 'invoice') f.b.state.invoice.version_no++;
      if (kind === 'method') f.b.contextVersion++;
      if (kind === 'target') input.allocations[0]!.sales_invoice_id = id(99);
      if (kind === 'tender') {
        input.cash_tenders[0]!.tendered_amount = '101.00';
        input.cash_tenders[0]!.change_amount = '21.00';
      }
      await expect(f.run(input)).rejects.toMatchObject({ status: 409 });
      expect(f.b.state.arWrites).toEqual([]);
    },
  );
  it('new key cannot re-post an already posted receipt', async () => {
    const f = fixture();
    await f.run();
    await expect(f.run(body(), 'different-intent')).rejects.toMatchObject({ status: 409 });
    expect(f.b.state.arWrites).toEqual(['-80.00']);
  });
  it('controller emits ETag/success only after commit; inconsistent header/body versions are rejected', async () => {
    const f = fixture(),
      // PAY-NC-01b: a cash receipt is not owned by the non-cash slice.
      controller = new CashPaymentPostController(f.svc, {
        owns: () => Promise.resolve(false),
      } as unknown as NonCashPaymentService),
      reply = {
        code: vi.fn().mockReturnThis(),
        header: vi.fn().mockReturnThis(),
      } as unknown as FastifyReply;
    const req = {
      actor,
      id: actor.requestId,
      headers: { 'if-match': '"v6"' },
    } as unknown as AuthenticatedRequest;
    await expect(controller.post(req, 'x', receipt, body(), reply)).rejects.toMatchObject({
      status: 422,
    });
    expect(f.b.events).toEqual([]);
    req.headers['if-match'] = '"v5"';
    f.b.fail = 'COMMIT';
    await expect(controller.post(req, 'x', receipt, body(), reply)).rejects.toThrow();
    expect(reply.code).not.toHaveBeenCalled();
    f.b.fail = null;
    await controller.post(req, 'x', receipt, body(), reply);
    expect(reply.code).toHaveBeenCalledWith(200);
    expect(f.b.events.at(-1)).toBe('COMMIT');
  });
  it('source barriers and inactive registration are explicit, without executing SQL', () => {
    const ddl = readFileSync(
      'packages/database/migrations/000060_payment_cash_posting.sql',
      'utf8',
    );
    expect(ddl).toContain('DEFERRABLE INITIALLY DEFERRED');
    expect(ddl).toContain('payment_cash_tenders_immutable');
    expect(ddl).toContain("transaction_isolation')<>'read committed'");
    expect(ddl).toContain('id=NEW.sales_invoice_id FOR UPDATE NOWAIT');
    expect(ddl).toContain('payment_cash_tenders_complete');
    expect(ddl).toContain('Cash ledger net mismatch');
    expect(ddl).toContain('Payment ledger cache mismatch');
    expect(ddl).toContain('payment_receipts_posting_required');
    expect(ddl).toContain('Posted receipt requires its canonical posting');
    expect(ddl).toContain('Unexpected AR posting entries');
    expect(ddl).toContain('t.posting_id AS tender_posting_id');
    expect(ddl).not.toMatch(/^\s*(GRANT|TRUNCATE|DROP)\b/mu);
    expect(ddl).not.toContain('SECURITY DEFINER');
    // SIP-06a (Owner 2026-11-14): registered in AppModule behind SalesRuntimeGuard.
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain('PaymentsModule');
    const sqls = fixture().b.queries;
    expect(sqls).toEqual([]);
  });
});
