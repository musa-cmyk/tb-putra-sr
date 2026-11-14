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
import { AppError } from '../../src/common/contracts.js';
import { AccessPolicyService } from '../../src/modules/identity-access/access-policy.service.js';
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { AuditService } from '../../src/modules/audit/audit.service.js';
import type { OutboxService } from '../../src/modules/outbox/outbox.service.js';
import type { DocumentNumberService } from '../../src/modules/purchasing/document-number.service.js';
import type { CashPaymentPostService } from '../../src/modules/payments/cash-payment-post.service.js';
import { CashPaymentDraftService } from '../../src/modules/payments/cash-payment-draft.service.js';
const id = (n: number) => `d5000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
  companyId: id(1),
  userId: id(2),
  sessionId: id(3),
  securityEpoch: 1,
  requestId: id(4),
};
const branch = id(5),
  counter = id(6),
  invoice = id(7),
  customer = id(8),
  cash = id(9),
  method = id(10),
  context = id(11);
const body = () => ({
  invoice_document_no: 'INV-01',
  payment_method_code: 'CASH',
  amount: '80.00',
  tendered_amount: '100.00',
  change_amount: '20.00',
  reference_no: null,
});
type Key = {
  id: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: unknown;
  expires_at: Date;
};
type State = {
  id: string | null;
  line: string | null;
  number: string;
  status: string;
  version: number;
  basis: unknown[] | null;
  cashStatus: string;
  evidence: string[];
  posted: boolean;
};
// Scripted I/O only. No SQL engine, bank, filesystem attachment or OS query.
class Boundary implements Driver, DatabaseConnection {
  state: State = {
    id: null,
    line: null,
    number: '',
    status: 'DRAFT',
    version: 1,
    basis: null,
    cashStatus: 'OPEN',
    evidence: [],
    posted: false,
  };
  keys = new Map<string, Key>();
  snapshot: { state: State; keys: Map<string, Key> } | null = null;
  events: string[] = [];
  queries: CompiledQuery[] = [];
  fail: string | null = null;
  invoiceAvailable = true;
  ledgerCount = '1';
  ledger = '80.00';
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
    if (s.includes('SELECT pg_advisory_xact_lock')) {
      // lock acquired; no rows
    } else if (s.includes('FROM idempotency_keys')) {
      const k = this.keys.get(`${p[0]}:${p[1]}:${p[2]}`);
      if (k) rows = [k];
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
      const k = [...this.keys.values()].find((k) => k.id === p[5]);
      if (!k) throw new Error('missing claim');
      Object.assign(k, {
        response_code: p[0],
        response_json: JSON.parse(p[1] as string),
        resource_type: p[2],
        resource_id: p[3],
      });
    } else if (s.includes('SELECT cs.id FROM cash_sessions')) {
      if (this.state.cashStatus === 'OPEN') rows = [{ id: cash }];
    } else if (s.includes('FROM sales_invoices')) {
      if (this.invoiceAvailable)
        rows = [
          {
            id: invoice,
            customer_id: customer,
            version_no: 3,
            original_amount: '100.00',
            paid_amount_cache: '20.00',
            remaining_amount_cache: '80.00',
          },
        ];
    } else if (s.includes('FROM customers')) rows = [{ id: customer }];
    else if (s.includes('FROM receivable_ledger'))
      rows = [
        { row_count: this.ledgerCount, balance: this.ledgerCount === '0' ? null : this.ledger },
      ];
    else if (s.includes('SELECT id,code,name FROM payment_methods'))
      rows = [{ id: method, code: 'CASH', name: 'Tunai' }];
    else if (s.includes('SELECT clock_timestamp()'))
      rows = [{ captured_at: new Date('2026-11-06T11:00:00Z') }];
    else if (s.includes('INSERT INTO payment_receipts')) {
      this.state.id = p[0] as string;
      this.state.number = p[3] as string;
      this.events.push('HEADER');
    } else if (s.includes('INSERT INTO payment_lines')) {
      this.state.line = p[0] as string;
      this.state.version++;
      this.events.push('LINE');
    } else if (s.includes('SELECT version_no FROM payment_receipts'))
      rows = [{ version_no: this.state.version }];
    else if (s.includes('INSERT INTO payment_cash_drafts')) {
      this.state.basis = [...p];
      this.events.push('BASIS');
    } else if (s.includes('SELECT r.branch_id,cs.counter_id')) {
      if (this.state.id === p[1]) rows = [{ branch_id: branch, counter_id: counter }];
    } else if (s.includes('FROM payment_receipts r JOIN payment_cash_drafts')) {
      const d = this.state.basis;
      if (d && this.state.id === p[1])
        rows = [
          {
            id: this.state.id,
            branch_id: branch,
            counter_id: counter,
            cashier_id: actor.userId,
            cash_status: this.state.cashStatus,
            customer_id: customer,
            document_no: this.state.number,
            status: this.state.status,
            version_no: this.state.version,
            total_amount: d[11],
            invoice_id: invoice,
            invoice_document_no: 'INV-01',
            invoice_version_no: d[4],
            current_invoice_version_no: 3,
            receipt_version_no: d[5],
            payment_line_id: this.state.line,
            payment_method_id: method,
            method_code: d[6],
            method_name: d[7],
            method_version: d[8],
            context_id: d[9],
            context_version: d[10],
            amount: d[11],
            tendered_amount: d[12],
            change_amount: d[13],
            reference_no: null,
          },
        ];
    } else if (s.includes('FROM payment_allocations')) {
      if (this.state.posted)
        rows = [{ sales_invoice_id: invoice, payment_line_id: this.state.line, amount: '80.00' }];
    } else if (s.includes('FROM payment_postings p JOIN payment_cash_tenders')) {
      if (this.state.posted)
        rows = [{ id: id(90), tendered_amount: '100.00', change_amount: '20.00' }];
    } else throw new Error('Unexpected fake SQL: ' + s.slice(0, 120));
    return { rows: rows as R[] };
  }
  streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
    throw new Error('No stream');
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
  const flags = {
    allowed: true,
    scope: true,
    selected: counter,
    post: true,
    method: true,
    methodVersion: 2,
    revokeAtNumber: false,
    revokeAtOutbox: false,
  };
  const scopes = () => [
    {
      source: 'USER' as const,
      source_id: actor.userId,
      scope_type: 'COMPANY' as const,
      scope_id: actor.companyId,
      effect: flags.scope ? ('ALLOW' as const) : ('DENY' as const),
    },
  ];
  const authority = vi.fn(async (_trx: unknown, _actor: unknown, permission: string) => {
    if (!flags.allowed) throw new AppError(403, 'FORBIDDEN', permission);
    return { selected_branch_id: branch, selected_counter_id: flags.selected, scopes: scopes() };
  });
  const methodGuard = vi.fn(async () => {
    if (!flags.method) throw new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'method');
    return {
      id: context,
      method_version: flags.methodVersion,
      context_version: 1,
      method_type: 'CASH',
      requires_reference: false,
      creates_deposit: false,
      creates_receivable: false,
    };
  });
  const post = { authority, method: methodGuard } as unknown as CashPaymentPostService;
  const access = new AccessPolicyService(db);
  vi.spyOn(access, 'hasPermission').mockImplementation(async () => flags.post);
  const audit = vi.fn(async (..._args: Parameters<AuditService['append']>) => {
    if (b.fail === 'AUDIT') throw new Error('SCRIPTED_AUDIT');
    b.state.evidence.push('AUDIT');
    return id(91);
  });
  const outbox = vi.fn(async (..._args: Parameters<OutboxService['append']>) => {
    if (b.fail === 'OUTBOX') throw new Error('SCRIPTED_OUTBOX');
    b.state.evidence.push('OUTBOX');
    if (flags.revokeAtOutbox) flags.allowed = false;
    return id(92);
  });
  const numbers = vi.fn(async (..._args: Parameters<DocumentNumberService['allocate']>) => {
    if (b.fail === 'NUMBER') throw new Error('SCRIPTED_NUMBER');
    if (flags.revokeAtNumber) flags.allowed = false;
    return 'PAY-01';
  });
  const service = new CashPaymentDraftService(
    db,
    post,
    access,
    new IdempotencyService(),
    { append: audit },
    { append: outbox },
    { allocate: numbers } as unknown as DocumentNumberService,
  );
  return {
    b,
    flags,
    authority,
    service,
    audit,
    outbox,
    numbers,
    create: (input: unknown = body(), key = 'create-original') => service.create(actor, key, input),
  };
}
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((d) => d.destroy()));
  vi.restoreAllMocks();
});
describe('PAY-02/PAY-03 draft snapshot source — synthetic ports and scripted driver', () => {
  it('creates one numbered immutable draft, returns no cached action authority and writes no money ledger', async () => {
    const f = fixture(),
      d = await f.create();
    expect(d).toMatchObject({
      status: 'DRAFT',
      version_no: 2,
      total_amount: '80.00',
      document_no: 'PAY-01',
      permitted_actions: [],
      allocations: [],
      posting: null,
    });
    expect(f.b.state.evidence).toEqual(['AUDIT', 'OUTBOX']);
    expect(f.b.events.at(-1)).toBe('COMMIT');
    expect(f.numbers).toHaveBeenCalledWith(
      expect.anything(),
      actor,
      branch,
      'PAYMENT_RECEIPT',
      d.id,
    );
    expect(
      f.b.queries.some((q) =>
        /^INSERT INTO (cash_movements|receivable_ledger|payment_allocations)\b/u.test(q.sql),
      ),
    ).toBe(false);
    expect(f.authority.mock.calls.every((c) => c[2] === 'payment.receipt.create')).toBe(true);
  });
  it('reads current detail with explicit post permission and snapshot-bound intent', async () => {
    const f = fixture(),
      draft = await f.create(),
      d = await f.service.read(actor, draft.id);
    expect(d.permitted_actions).toEqual(['post']);
    expect(d.draft_post_intent).toEqual(draft.draft_post_intent);
    expect(f.authority.mock.calls.at(-1)?.[2]).toBe('payment.receipt.read');
    f.flags.post = false;
    expect((await f.service.read(actor, draft.id)).permitted_actions).toEqual([]);
  });
  it('a cancelled (FAILED) draft stays readable without post authority (SIP-06c)', async () => {
    const f = fixture(),
      draft = await f.create();
    f.b.state.status = 'FAILED';
    const d = await f.service.read(actor, draft.id);
    expect(d.status).toBe('FAILED');
    expect(d.permitted_actions).toEqual([]);
  });
  it('same create key replays original draft after posting/closure without allocating another number', async () => {
    const f = fixture(),
      first = await f.create();
    f.b.state.status = 'POSTED';
    f.b.state.posted = true;
    f.b.state.version = 5;
    f.b.state.cashStatus = 'CLOSED';
    f.flags.selected = id(99);
    expect(await f.create()).toEqual(first);
    expect(f.numbers).toHaveBeenCalledOnce();
    const history = await f.service.read(actor, first.id);
    expect(history.status).toBe('POSTED');
    expect(history.allocations).toHaveLength(1);
  });
  it('changed payload with same key conflicts rather than creating a replacement receipt', async () => {
    const f = fixture();
    await f.create();
    await expect(f.create({ ...body(), reference_no: 'new' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
    });
    expect(f.numbers).toHaveBeenCalledOnce();
  });
  it.each(['create', 'read', 'replay'] as const)(
    'current permission denial protects %s',
    async (kind) => {
      const f = fixture();
      let d: Awaited<ReturnType<typeof f.create>> | undefined;
      if (kind !== 'create') d = await f.create();
      f.flags.allowed = false;
      await expect(
        kind === 'read' ? f.service.read(actor, d!.id) : f.create(),
      ).rejects.toMatchObject({ status: 403 });
    },
  );
  it('scope denial prevents detail before child money queries', async () => {
    const f = fixture(),
      d = await f.create();
    f.flags.scope = false;
    const mark = f.b.queries.length;
    await expect(f.service.read(actor, d.id)).rejects.toMatchObject({ status: 404 });
    expect(f.b.queries.slice(mark).some((q) => q.sql.includes('JOIN payment_cash_drafts'))).toBe(
      false,
    );
  });
  it.each(['amount', 'tender', 'metadata'] as const)(
    'invalid %s never reaches a transaction',
    async (kind) => {
      const f = fixture(),
        v: Record<string, unknown> = { ...body() };
      if (kind === 'amount') v.amount = '0.00';
      if (kind === 'tender') v.change_amount = '10.00';
      if (kind === 'metadata') v.company_id = id(99);
      await expect(f.create(v)).rejects.toThrow();
      expect(f.b.events).toEqual([]);
    },
  );
  it.each(['invoice', 'ledger', 'method', 'drawer'] as const)(
    'missing canonical %s fails closed with zero money writes',
    async (kind) => {
      const f = fixture();
      if (kind === 'invoice') f.b.invoiceAvailable = false;
      if (kind === 'ledger') f.b.ledgerCount = '0';
      if (kind === 'method') f.flags.method = false;
      if (kind === 'drawer') f.b.state.cashStatus = 'CLOSED';
      await expect(f.create()).rejects.toThrow();
      expect(f.b.state.id).toBeNull();
      expect(f.b.keys.size).toBe(0);
    },
  );
  it.each([
    'INSERT INTO payment_lines',
    'INSERT INTO payment_cash_drafts',
    'AUDIT',
    'OUTBOX',
    'UPDATE idempotency_keys',
    'COMMIT',
    'NUMBER',
  ])('failure at %s withholds the receipt and rolls back the model', async (stage) => {
    const f = fixture();
    f.b.fail = stage;
    await expect(f.create()).rejects.toThrow('SCRIPTED_' + stage);
    expect(f.b.state.id).toBeNull();
    expect(f.b.keys.size).toBe(0);
    expect(f.b.state.evidence).toEqual([]);
    expect(f.b.events.at(-1)).toBe('ROLLBACK');
  });
  it.each(['number', 'outbox'] as const)('late authority loss at %s aborts', async (stage) => {
    const f = fixture();
    if (stage === 'number') f.flags.revokeAtNumber = true;
    else f.flags.revokeAtOutbox = true;
    await expect(f.create()).rejects.toMatchObject({ status: 403 });
    expect(f.b.state.id).toBeNull();
  });
  it('corrupt cached permitted_actions are not reused as live authority', async () => {
    const f = fixture();
    await f.create();
    const key = [...f.b.keys.values()][0]!;
    key.response_json = { ...(key.response_json as object), permitted_actions: ['post'] };
    await expect(f.create()).rejects.toMatchObject({ status: 503 });
  });
  it.each(['counter', 'intent', 'reference', 'allocation'] as const)(
    'corrupt cached %s cannot replace the original draft receipt',
    async (field) => {
      const f = fixture();
      await f.create();
      const key = [...f.b.keys.values()][0]!;
      const cached = structuredClone(key.response_json) as Record<string, unknown>;
      if (field === 'counter') cached.counter_id = id(99);
      if (field === 'reference') cached.reference_no = 'changed';
      if (field === 'intent') {
        const intent = cached.draft_post_intent as { expected_version: number };
        intent.expected_version++;
      }
      if (field === 'allocation')
        cached.allocations = [
          { sales_invoice_id: invoice, payment_line_id: f.b.state.line, amount: '80.00' },
        ];
      key.response_json = cached;
      await expect(f.create()).rejects.toMatchObject({ status: 503 });
    },
  );
  it('an unsupported draft edit is a conflict, not a mixture of current lines and old snapshots', async () => {
    const f = fixture(),
      d = await f.create();
    f.b.state.version++;
    await expect(f.service.read(actor, d.id)).rejects.toMatchObject({
      status: 409,
      code: 'STATE_CONFLICT',
    });
  });
  it('migration adds immutable binding and source pages are enabled behind the runtime, without SQL execution', () => {
    const ddl = readFileSync('packages/database/migrations/000061_payment_cash_drafts.sql', 'utf8');
    expect(ddl).toContain('payment_cash_drafts_immutable');
    expect(ddl).toContain('Cash posting must match immutable draft intent');
    expect(ddl).not.toMatch(/^\s*(GRANT|DROP|TRUNCATE)\b/mu);
    // SIP-06a (Owner 2026-11-14): registered in AppModule behind SalesRuntimeGuard; the
    // cashier pages are on and every write still needs the approved sales runtime.
    expect(readFileSync('apps/api/src/app.module.ts', 'utf8')).toContain('PaymentsModule');
    for (const path of ['new', '[receiptId]'])
      expect(
        readFileSync(`apps/operations-web/app/payments/receipts/${path}/page.tsx`, 'utf8'),
      ).not.toContain('enabled={false}');
  });
});
