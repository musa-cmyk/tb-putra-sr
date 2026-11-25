import { parse as parseYaml } from 'yaml';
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
import { IdempotencyService } from '../../src/modules/idempotency/idempotency.service.js';
import type { ApprovalRequestService } from '../../src/modules/approvals/approval-request.service.js';
import {
  ApprovalSubjectAdapterRegistry,
  type ApprovalAdapterContext,
} from '../../src/modules/approvals/approval-subject-adapter.js';
import type { CashPaymentPostService } from '../../src/modules/payments/cash-payment-post.service.js';
import { CashReceiptListService } from '../../src/modules/payments/cash-receipt-list.service.js';
import { CashReceiptListController } from '../../src/modules/payments/cash-receipt-list.controller.js';
import { PaymentConfigurationProposalService } from '../../src/modules/payments/payment-configuration-proposal.service.js';
import {
  CashContextConfigurationAdapter,
  ReceiptSequenceConfigurationAdapter,
} from '../../src/modules/payments/payment-configuration.adapter.js';
const id = (n: number) => `d7000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor = {
    companyId: id(1),
    userId: id(2),
    sessionId: id(3),
    securityEpoch: 1,
    requestId: id(4),
  },
  branch = id(5),
  counter = id(6),
  method = id(7),
  config = id(8),
  request = id(9);
const header = (n = 10) => ({
  company_id: actor.companyId,
  id: id(n),
  branch_id: branch,
  counter_id: counter,
  customer_id: id(20),
  document_no: 'PAY-01',
  invoice_document_no: 'INV-01',
  method_code: 'CASH',
  method_name: 'Tunai',
  received_at: '2026-11-06T00:00:00.123456Z',
  status: 'DRAFT',
  version_no: 1,
  total_amount: '80.00',
  payment_kind: 'CASH',
});
const sequence = () => ({
  branch_id: branch,
  prefix_template: 'PAY-{BR}-{PERIOD}-{SEQ}',
  period_pattern: 'YYYYMM',
  effective_from: '2026-11-06T00:00:00Z',
  effective_to: null,
});
const contextInput = () => ({
  counter_id: counter,
  expected_method_version: 2,
  effective_from: '2026-11-06T00:00:00Z',
  effective_to: null,
});
class Boundary implements Driver, DatabaseConnection {
  queries: CompiledQuery[] = [];
  events: string[] = [];
  rows: unknown[] = [header()];
  fail: string | null = null;
  commitFails = false;
  exists = false;
  methodVersion = 2;
  methodType = 'CASH';
  activeCounter = true;
  anchorId: string | null = null;
  kind = 'RECEIPT_SEQUENCE';
  requestRows: unknown[] = [{ id: request }];
  keys = new Map<string, Record<string, unknown>>();
  snapshot: unknown = null;
  async init() {}
  async acquireConnection() {
    return this;
  }
  async releaseConnection() {}
  async destroy() {}
  async beginTransaction() {
    this.events.push('BEGIN');
    this.snapshot = { anchorId: this.anchorId, keys: structuredClone(this.keys) };
  }
  async commitTransaction() {
    this.events.push('COMMIT');
    if (this.commitFails) throw Error('scripted commit failure');
  }
  async rollbackTransaction() {
    this.events.push('ROLLBACK');
    const s = this.snapshot as { anchorId: string | null; keys: typeof this.keys } | null;
    if (s) {
      this.anchorId = s.anchorId;
      this.keys = s.keys;
    }
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    this.queries.push(q);
    const s = q.sql,
      p = q.parameters;
    let rows: unknown[] = [];
    if (this.fail && s.includes(this.fail))
      throw Object.assign(Error('scripted'), { code: '42P01' });
    if (s.includes('clock_timestamp() AS captured_at'))
      rows = [{ captured_at: new Date('2026-11-06T00:00:00Z') }];
    else if (s.includes('SELECT r.company_id,r.id')) rows = this.rows;
    else if (s.includes('FROM user_sessions')) rows = [{ id: actor.sessionId }];
    else if (s.includes('SELECT c.branch_id FROM counters'))
      rows = this.activeCounter ? [{ branch_id: branch }] : [];
    else if (s.includes('FROM idempotency_keys')) {
      const k = this.keys.get(`${p[0]}:${p[1]}:${p[2]}`);
      if (k) rows = [k];
    } else if (s.includes('INSERT INTO idempotency_keys'))
      this.keys.set(`${p[1]}:${p[2]}:${p[3]}`, {
        id: p[0],
        request_hash: p[4],
        resource_type: null,
        resource_id: null,
        response_code: null,
        response_json: null,
        expires_at: new Date('2099-01-01'),
      });
    else if (s.includes('UPDATE idempotency_keys')) {
      const k = [...this.keys.values()].find((v) => v.id === p[5]);
      if (!k) throw Error('missing claim');
      Object.assign(k, {
        response_code: p[0],
        response_json: JSON.parse(p[1] as string),
        resource_type: p[2],
        resource_id: p[3],
      });
    } else if (s.includes('INSERT INTO payment_configuration_subjects')) {
      this.anchorId = p[0] as string;
      this.events.push('ANCHOR');
    } else if (s.includes('SELECT a.id FROM approval_requests a JOIN')) rows = [{ id: request }];
    else if (s.includes('SELECT id,kind,branch_id'))
      rows = this.anchorId
        ? [
            {
              id: this.anchorId,
              kind: this.kind,
              branch_id: branch,
              counter_id: this.kind === 'METHOD_CONTEXT' ? counter : null,
              payment_method_id: this.kind === 'METHOD_CONTEXT' ? method : null,
            },
          ]
        : [];
    else if (s.includes('SELECT version_no FROM')) rows = this.exists ? [{ version_no: 1 }] : [];
    else if (s.includes('SELECT code,clock_timestamp()'))
      rows = [{ code: 'B01', current_time: new Date('2026-11-06T00:00:00Z') }];
    else if (s.includes('SELECT id FROM counters'))
      rows = this.activeCounter ? [{ id: counter }] : [];
    else if (s.includes('SELECT version_no,method_type'))
      rows = [
        {
          version_no: this.methodVersion,
          method_type: this.methodType,
          creates_deposit: false,
          creates_receivable: false,
        },
      ];
    else if (s.includes('SELECT EXISTS')) rows = [{ used: this.exists }];
    else if (s.includes("status IN ('PENDING','IN_REVIEW')")) rows = this.requestRows;
    else if (
      s.includes('INSERT INTO payment_method_contexts') ||
      s.includes('INSERT INTO document_sequences')
    ) {
      rows = [{ id: p[0], version_no: 1 }];
      this.events.push('OPERATING_INSERT');
    } else if (
      s.includes('SELECT pg_advisory_xact_lock') ||
      s.includes('SELECT id FROM payment_methods')
    ) {
      // accepted without rows
    } else throw Error('UNEXPECTED SCRIPTED SQL ' + s);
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
    scopes = [
      {
        source: 'USER' as const,
        source_id: actor.userId,
        scope_type: 'COMPANY' as const,
        scope_id: actor.companyId,
        effect: 'ALLOW' as const,
      },
    ];
  vi.spyOn(access, 'scopes').mockResolvedValue(scopes);
  vi.spyOn(access, 'hasPermission').mockResolvedValue(true);
  const authority = vi.fn().mockImplementation(async () => ({
    selected_branch_id: branch,
    selected_counter_id: counter,
    scopes,
  }));
  const list = new CashReceiptListService(db, access, {
    authority,
  } as unknown as CashPaymentPostService);
  const engine = vi.fn(async (_trx, _actor, _key, c) => {
    io.events.push('APPROVAL_CREATE');
    return {
      id: request,
      document_no: 'APR-01',
      subject_id: c.subjectId,
      subject_type: c.subjectType,
      action_code: c.actionCode,
      requested_by: actor.userId,
      subject_version_no: null,
      payload_schema_version: 1,
      status: 'PENDING',
      version_no: 1,
      scope_type: c.subjectType.includes('cash_context') ? 'COUNTER' : 'BRANCH',
      scope_id: c.subjectType.includes('cash_context') ? counter : branch,
    };
  });
  const proposal = new PaymentConfigurationProposalService(db, access, new IdempotencyService(), {
    createWithinTransaction: engine,
  } as unknown as ApprovalRequestService);
  const registry = new ApprovalSubjectAdapterRegistry(),
    seq = new ReceiptSequenceConfigurationAdapter(registry, access),
    cash = new CashContextConfigurationAdapter(registry, access);
  return { io, db, access, authority, list, engine, proposal, seq, cash, scopes };
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(dbs.splice(0).map((d) => d.destroy()));
});
describe('PAY-01 bounded scoped cash headers — scripted SQL I/O, no PostgreSQL', () => {
  it('returns only allowlisted headers with capture metadata and no company leakage', async () => {
    const f = setup(),
      v = await f.list.list(actor, {});
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).not.toHaveProperty('company_id');
    expect(v.consistency).toBe('LIVE_KEYSET_READ');
    expect(v.next).toBeNull();
    expect(f.authority).toHaveBeenCalledTimes(2);
    expect(f.io.events).toEqual(['BEGIN', 'COMMIT']);
  });
  it('binds cursor, uses microsecond tie-break key, and compiles filters/scope before LIMIT', async () => {
    const f = setup();
    f.io.rows = [header(), header(11)];
    const filters = {
      page_size: 1,
      document_no: 'PAY-01',
      invoice_document_no: 'INV-01',
      customer_id: id(20),
      method_code: 'CASH',
      status: 'DRAFT',
      received_from: '2026-11-05T07:00:00+07:00',
      received_to: '2026-11-07T00:00:00Z',
    };
    const one = await f.list.list(actor, filters);
    expect(one.next).toBeTruthy();
    const decoded = JSON.parse(Buffer.from(one.next!, 'base64url').toString());
    expect(decoded.received_at).toContain('.123456');
    f.io.rows = [];
    await f.list.list(actor, { ...filters, cursor: one.next });
    const q = f.io.queries.filter((q) => q.sql.includes('SELECT r.company_id')).at(-1)!;
    expect(q.sql.indexOf('WHERE')).toBeLessThan(q.sql.indexOf('LIMIT'));
    expect(q.sql).toContain('(r.received_at,r.id)<');
    expect(q.parameters).toContain('2026-11-05T00:00:00.000Z');
    expect(q.parameters.at(-1)).toBe(2);
    expect(q.parameters).toContain('INV-01');
  });
  for (const change of ['filter', 'actor', 'scope', 'context'])
    it('rejects cursor after ' + change + ' change', async () => {
      const f = setup();
      f.io.rows = [header(), header(11)];
      const p = await f.list.list(actor, { page_size: 1 });
      if (change === 'scope') f.scopes.push({ ...f.scopes[0], scope_id: branch });
      if (change === 'context')
        f.authority.mockResolvedValue({
          selected_branch_id: id(40),
          selected_counter_id: counter,
          scopes: f.scopes,
        });
      await expect(
        f.list.list(change === 'actor' ? { ...actor, sessionId: id(40) } : actor, {
          page_size: 1,
          cursor: p.next,
          ...(change === 'filter' ? { status: 'DRAFT' } : {}),
        }),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    });
  for (const q of [
    { cursor: 'bad' },
    { page_size: 0 },
    { page_size: 101 },
    { received_from: 'invalid' },
    { received_from: '2026-11-07T00:00:00Z', received_to: '2026-11-06T00:00:00Z' },
    { unknown: 'x' },
  ])
    it('rejects invalid query ' + JSON.stringify(q), async () => {
      const f = setup();
      await expect(f.list.list(actor, q)).rejects.toThrow();
      expect(f.io.queries).toHaveLength(0);
    });
  it('withholds forged/cross-company driver row', async () => {
    const f = setup();
    f.io.rows = [{ ...header(), company_id: id(40) }];
    await expect(f.list.list(actor, {})).rejects.toMatchObject({ status: 503 });
    expect(f.io.events).toContain('ROLLBACK');
  });
  it('withholds denied row rather than treating unavailable scope as empty', async () => {
    const f = setup();
    f.scopes.push({ ...f.scopes[0], effect: 'DENY' as 'ALLOW' });
    await expect(f.list.list(actor, {})).rejects.toMatchObject({ status: 503 });
  });
  it('rejects authority drift and final permission revoke', async () => {
    const f = setup();
    f.authority
      .mockImplementationOnce(async () => ({
        selected_branch_id: branch,
        selected_counter_id: counter,
        scopes: f.scopes,
      }))
      .mockImplementationOnce(async () => ({
        selected_branch_id: null,
        selected_counter_id: null,
        scopes: f.scopes,
      }));
    await expect(f.list.list(actor, {})).rejects.toMatchObject({ status: 409 });
  });
  it('does not turn missing schema into empty success', async () => {
    const f = setup();
    f.io.fail = 'SELECT r.company_id';
    await expect(f.list.list(actor, {})).rejects.toMatchObject({ status: 503 });
  });
  it('controller waits for result and preserves no-store/meta', async () => {
    const f = setup(),
      reply = { header: vi.fn().mockReturnThis() },
      c = new CashReceiptListController(f.list);
    const v = await c.list({ actor, id: actor.requestId } as never, {}, reply as never);
    expect(reply.header).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(v.meta).toMatchObject({ next_cursor: null, coverage: 'INVOICE_RECEIPT_SLICE' });
  });
});
describe('Canonical configuration proposals — fake approval boundary, no activation', () => {
  it('creates nonoperating anchor then existing F0-B request in one transaction', async () => {
    const f = setup(),
      v = await f.proposal.proposeSequence(actor, 'stable', sequence());
    expect(v.status).toBe('PENDING');
    expect(f.io.events).toEqual(['BEGIN', 'ANCHOR', 'APPROVAL_CREATE', 'COMMIT']);
    expect(f.io.queries.some((q) => q.sql.includes('INSERT INTO document_sequences'))).toBe(false);
    expect(f.engine.mock.calls[0]![3].proposedPayload).toMatchObject({
      kind: 'RECEIPT_SEQUENCE',
      prefix_template: sequence().prefix_template,
    });
  });
  it('replays same intent once and rejects same key with changed payload', async () => {
    const f = setup(),
      a = await f.proposal.proposeSequence(actor, 'stable', sequence()),
      b = await f.proposal.proposeSequence(actor, 'stable', sequence());
    expect(a).toEqual(b);
    expect(f.engine).toHaveBeenCalledTimes(1);
    await expect(
      f.proposal.proposeSequence(actor, 'stable', { ...sequence(), prefix_template: 'NEW-{SEQ}' }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it('missing F0-B policy rolls back anchor and idempotency', async () => {
    const f = setup();
    f.engine.mockRejectedValue(Error('No matched policy/checker'));
    await expect(f.proposal.proposeSequence(actor, 'stable', sequence())).rejects.toThrow();
    expect(f.io.anchorId).toBeNull();
    expect(f.io.keys.size).toBe(0);
    expect(f.io.events).toContain('ROLLBACK');
  });
  it('commit failure withholds success', async () => {
    const f = setup();
    f.io.commitFails = true;
    await expect(f.proposal.proposeSequence(actor, 'stable', sequence())).rejects.toThrow();
    expect(f.io.events).toContain('ROLLBACK');
  });
  it('requires exact maker permission before idempotency or anchor', async () => {
    const f = setup();
    vi.mocked(f.access.hasPermission).mockResolvedValue(false);
    await expect(f.proposal.proposeSequence(actor, 'stable', sequence())).rejects.toMatchObject({
      status: 403,
    });
    expect(f.io.anchorId).toBeNull();
    expect(f.engine).not.toHaveBeenCalled();
  });
  it('denies scope before creating context proposal', async () => {
    const f = setup();
    vi.mocked(f.access.scopes).mockResolvedValue([]);
    await expect(
      f.proposal.proposeContext(actor, 'stable', method, contextInput()),
    ).rejects.toMatchObject({ status: 403 });
    expect(f.io.anchorId).toBeNull();
  });
  it('binds counter hierarchy and exact method version in proposed payload', async () => {
    const f = setup();
    await f.proposal.proposeContext(actor, 'stable', method, contextInput());
    expect(f.engine.mock.calls[0]![3]).toMatchObject({
      actionCode: 'master.payment_method.update',
      proposedPayload: {
        branch_id: branch,
        counter_id: counter,
        payment_method_id: method,
        expected_method_version: 2,
      },
    });
  });
});
async function adapterContext(
  f: ReturnType<typeof setup>,
  cash = false,
): Promise<ApprovalAdapterContext> {
  f.io.anchorId = config;
  f.io.kind = cash ? 'METHOD_CONTEXT' : 'RECEIPT_SEQUENCE';
  const a = cash ? f.cash : f.seq;
  const subject = await a.readSubject(f.db as never, {
    actor,
    subjectId: config,
    actionCode: a.supportedActionCodes[0]!,
  });
  return {
    actor,
    transaction: f.db as never,
    subjectId: config,
    actionCode: a.supportedActionCodes[0]!,
    subject: subject!,
  };
}
const seqProposal = () => ({ ...sequence(), configuration_id: config, kind: 'RECEIPT_SEQUENCE' });
const cashProposal = () => ({
  ...contextInput(),
  configuration_id: config,
  kind: 'METHOD_CONTEXT',
  branch_id: branch,
  payment_method_id: method,
});
describe('Configuration F0-B subject adapter — fake kernel/SQL boundary only', () => {
  it('uses mandatory independent checker only for numbering; context follows policy', () => {
    const f = setup();
    expect(f.seq.requiresIndependentChecker).toBe(true);
    expect(f.cash.requiresIndependentChecker).toBe(false);
  });
  it('accepts explicit valid numbering and uses allocator lock key', async () => {
    const f = setup(),
      c = await adapterContext(f);
    await f.seq.validateProposal(c, seqProposal(), 1);
    await f.seq.acquireSubjectLock(c);
    expect(f.io.queries.at(-1)!.parameters).toContain(
      `f4-number:${actor.companyId}:PAYMENT_RECEIPT`,
    );
  });
  for (const input of [
    { prefix_template: '{UNKNOWN}-{SEQ}' },
    { prefix_template: 'PAY-{SEQ}' },
    { prefix_template: 'X'.repeat(63) + '{SEQ}' },
    { effective_to: '2026-11-05T00:00:00Z' },
  ])
    it('rejects unsupported/expired numbering ' + JSON.stringify(input), async () => {
      const f = setup(),
        c = await adapterContext(f);
      await expect(f.seq.validateProposal(c, { ...seqProposal(), ...input }, 1)).rejects.toThrow();
    });
  it('binds immutable anchor and rejects cross-kind/company scope', async () => {
    const f = setup(),
      c = await adapterContext(f);
    await expect(
      f.seq.validateProposal(c, { ...seqProposal(), branch_id: id(50) }, 1),
    ).rejects.toThrow();
    await expect(
      f.seq.validateProposal({ ...c, actor: { ...actor, companyId: id(50) } }, seqProposal(), 1),
    ).rejects.toThrow();
  });
  it('does not interpret unknown policy condition as approval', async () => {
    const f = setup(),
      c = await adapterContext(f);
    expect(() => f.seq.matchesPolicyCondition(c, seqProposal(), { unknown: true })).toThrow();
  });
  it('requires current cash method version, no noncash or unknown overlap', async () => {
    const f = setup(),
      c = await adapterContext(f, true);
    await f.cash.validateProposal(c, cashProposal(), 1);
    f.io.methodVersion = 3;
    await expect(f.cash.validateProposal(c, cashProposal(), 1)).rejects.toThrow();
    f.io.methodVersion = 2;
    f.io.methodType = 'TRANSFER';
    await expect(f.cash.validateProposal(c, cashProposal(), 1)).rejects.toThrow();
    // PAY-NC-01a (NC-01): bank transfer and static QRIS are enabled per counter; credit is not.
    for (const type of ['BANK_TRANSFER', 'QRIS']) {
      f.io.methodType = type;
      await f.cash.validateProposal(c, cashProposal(), 1);
    }
    f.io.methodType = 'RECEIVABLE';
    await expect(f.cash.validateProposal(c, cashProposal(), 1)).rejects.toThrow();
  });
  it('rechecks overlap during final activation and does not insert', async () => {
    const f = setup(),
      c = await adapterContext(f, true);
    f.io.exists = true;
    await expect(f.cash.activateApprovedProposal(c, cashProposal(), 1)).rejects.toThrow();
    expect(f.io.events).not.toContain('OPERATING_INSERT');
  });
  it('requires exact live approval payload before callback insert', async () => {
    const f = setup(),
      c = await adapterContext(f);
    f.io.requestRows = [];
    await expect(f.seq.activateApprovedProposal(c, seqProposal(), 1)).rejects.toThrow();
    expect(f.io.events).not.toContain('OPERATING_INSERT');
  });
  it('callback returns audit/outbox and approved request link, does not publish externally', async () => {
    const f = setup(),
      c = await adapterContext(f);
    const out = await f.seq.activateApprovedProposal(c, seqProposal(), 1);
    expect(out.safeResult).toMatchObject({
      approval_request_id: request,
      configuration_id: config,
    });
    expect(out.subject.versionNo).toBe(1);
    expect(out.audit.action).toBe('admin.document_sequence.created');
    expect(out.event.aggregateId).toBe(config);
    const q = f.io.queries.find((q) => q.sql.includes('INSERT INTO document_sequences'))!;
    expect(q.parameters).toContain(request);
  });
});
describe('Source gates (static only)', () => {
  it('registers payments and configuration modules separately in AppModule (SIP-06a)', () => {
    const app = readFileSync('apps/api/src/app.module.ts', 'utf8');
    expect(app).toMatch(/PaymentsModule/);
    expect(app).toMatch(/PaymentConfigurationModule/);
    const payment = readFileSync('apps/api/src/modules/payments/payments.module.ts', 'utf8');
    expect(payment).not.toMatch(/import.*PaymentConfigurationModule/);
  });
  it('migration is additive and binds approved payload without seeding/grants', () => {
    const s = readFileSync(
      'packages/database/migrations/000062_payment_configuration_proposals.sql',
      'utf8',
    );
    expect(s).toContain('DEFERRABLE INITIALLY DEFERRED');
    expect(s).toContain("a.status='APPROVED'");
    expect(s).toContain('proposed_payload_json');
    expect(s).toContain('FOR UPDATE NOWAIT');
    expect(s).toContain(
      "NEW.document_type='PAYMENT_RECEIPT' OR OLD.document_type='PAYMENT_RECEIPT'",
    );
    expect(s).toContain('Approved configuration binding cannot be removed');
    expect(s).not.toMatch(/\b(?:GRANT|INSERT INTO approval_policies|CREATE ROLE)\b(?! or)/);
  });
});

describe('Final additive OpenAPI/source alignment', () => {
  it('extends the closed Meta locally and accepts exact decimal pattern', () => {
    const d = parseYaml(
      readFileSync('packages/api-contract/openapi/v1/payment-cash-draft.yaml', 'utf8'),
    );
    const meta = d.components.schemas.CashReceiptPage.properties.meta;
    expect(meta.additionalProperties).toBe(false);
    expect(meta).not.toHaveProperty('allOf');
    for (const k of [
      'request_id',
      'server_time',
      'next_cursor',
      'data_as_of',
      'coverage',
      'consistency',
    ]) {
      expect(meta.required).toContain(k);
      expect(meta.properties).toHaveProperty(k);
    }
    const money = new RegExp(
      d.components.schemas.CashReceiptHeader.properties.total_amount.pattern,
    );
    expect(money.test('9007199254740993.00')).toBe(true);
    expect(money.test('9e3')).toBe(false);
    expect(d.paths['/api/v1/payment-receipts'].get['x-required-permission']).toBe(
      'payment.receipt.read',
    );
    expect(d.paths['/api/v1/payment-receipts'].post.operationId).toBe('createCashPaymentDraft');
  });
  it('uses canonical configuration permissions and requires explicit values without defaults', () => {
    const d = parseYaml(
      readFileSync('packages/api-contract/openapi/v1/payment-configuration.yaml', 'utf8'),
    );
    expect(
      d.paths['/api/v1/document-sequences/creation-requests'].post['x-required-permission'],
    ).toBe('admin.document_sequence.create');
    expect(
      d.paths['/api/v1/payment-methods/{methodId}/contexts/creation-requests'].post[
        'x-required-permission'
      ],
    ).toBe('master.payment_method.update');
    expect(d.components.schemas.ReceiptSequenceConfiguration.required).toContain('prefix_template');
    expect(
      d.components.schemas.ReceiptSequenceConfiguration.properties.prefix_template,
    ).not.toHaveProperty('default');
    expect(d.components.schemas.CashContextConfiguration.required).toContain(
      'expected_method_version',
    );
  });
});
