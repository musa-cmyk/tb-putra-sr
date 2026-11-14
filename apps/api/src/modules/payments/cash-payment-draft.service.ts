import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { CashPaymentPostService } from './cash-payment-post.service.js';
import { cashAmount, money, positiveMoney, uuid } from './cash-payment-contract.js';
import {
  cashDraftCreateSchema,
  cashDraftReceiptSchema,
  type CashDraftReceipt,
} from './cash-payment-draft-contract.js';
import { scaled } from '../purchasing/purchasing-quantity.js';
type Trx = Transaction<DatabaseSchema>;
const identity = z
  .object({
    companyId: uuid,
    userId: uuid,
    sessionId: uuid,
    securityEpoch: z.number().int().nonnegative(),
    requestId: z.string().min(1),
  })
  .strict();
const unavailable = () =>
  new AppError(503, 'DEPENDENCY_UNAVAILABLE', 'Canonical cash draft source unavailable');
const conflict = () =>
  new AppError(409, 'STATE_CONFLICT', 'Draft invoice or counter context changed', false);
const missing = () => new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment receipt not found');
const joinedSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    cashier_id: uuid,
    cash_status: z.string(),
    customer_id: uuid,
    document_no: z.string().min(1).max(64),
    status: z.string(),
    version_no: z.number().int().positive(),
    total_amount: positiveMoney,
    invoice_id: uuid,
    invoice_document_no: z.string().min(1).max(64),
    invoice_version_no: z.number().int().positive(),
    current_invoice_version_no: z.number().int().positive(),
    receipt_version_no: z.number().int().positive(),
    payment_line_id: uuid,
    payment_method_id: uuid,
    method_code: z.string().min(1).max(32),
    method_name: z.string().min(1).max(96),
    method_version: z.number().int().positive(),
    context_id: uuid,
    context_version: z.number().int().positive(),
    reference_no: z.string().max(160).nullable(),
    amount: positiveMoney,
    tendered_amount: positiveMoney,
    change_amount: money,
  })
  .strict();
@Injectable()
export class CashPaymentDraftService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly post: CashPaymentPostService,
    private readonly access: AccessPolicyService,
    private readonly idem: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly numbers: DocumentNumberService,
  ) {}
  private async load(
    trx: Trx,
    actor: ActorContext,
    id: string,
    readiness: boolean,
  ): Promise<CashDraftReceipt> {
    let auth = await this.post.authority(
      trx,
      actor,
      readiness ? 'payment.receipt.read' : 'payment.receipt.create',
    );
    const roots = await sql<{
      branch_id: string;
      counter_id: string | null;
    }>`SELECT r.branch_id,cs.counter_id FROM payment_receipts r
      LEFT JOIN cash_sessions cs ON cs.company_id=r.company_id AND cs.id=r.cash_session_id
      WHERE r.company_id=${actor.companyId}::uuid AND r.id=${id}::uuid FOR SHARE OF r NOWAIT`.execute(
      trx,
    );
    const root = roots.rows[0];
    if (
      roots.rows.length !== 1 ||
      !root ||
      !this.access.isContextAllowed(
        auth.scopes,
        actor.companyId,
        root.branch_id,
        null,
        root.counter_id,
      )
    )
      throw missing();
    const rows =
      await sql<unknown>`SELECT r.id,r.branch_id,cs.counter_id,cs.cashier_id,cs.status AS cash_status,r.customer_id,
      r.document_no,r.status,r.version_no,r.total_amount::text,i.id AS invoice_id,i.document_no AS invoice_document_no,
      d.invoice_version_no,i.version_no AS current_invoice_version_no,d.receipt_version_no,d.payment_line_id,l.payment_method_id,
      d.method_code,d.method_name,d.method_version,d.context_id,d.context_version,d.amount::text,d.tendered_amount::text,d.change_amount::text,l.reference_no
      FROM payment_receipts r JOIN payment_cash_drafts d ON d.company_id=r.company_id AND d.payment_receipt_id=r.id
      JOIN payment_lines l ON l.company_id=d.company_id AND l.id=d.payment_line_id AND l.payment_receipt_id=r.id
      JOIN sales_invoices i ON i.company_id=d.company_id AND i.id=d.sales_invoice_id AND i.customer_id=r.customer_id AND i.branch_id=r.branch_id
      JOIN cash_sessions cs ON cs.company_id=r.company_id AND cs.id=r.cash_session_id AND cs.branch_id=r.branch_id
      WHERE r.company_id=${actor.companyId}::uuid AND r.id=${id}::uuid FOR SHARE OF r,l,i,cs NOWAIT`.execute(
        trx,
      );
    const parsed = joinedSchema.safeParse(rows.rows[0]);
    if (rows.rows.length !== 1 || !parsed.success) throw unavailable();
    const b = parsed.data;
    cashAmount(b.tendered_amount, b.change_amount, b.amount);
    if (
      b.id !== id ||
      b.branch_id !== root.branch_id ||
      b.counter_id !== root.counter_id ||
      b.total_amount !== b.amount
    )
      throw unavailable();
    const actual = await sql<{
      sales_invoice_id: string;
      payment_line_id: string;
      amount: string;
    }>`SELECT sales_invoice_id,payment_line_id,amount::text
      FROM payment_allocations WHERE company_id=${actor.companyId}::uuid AND payment_line_id=${b.payment_line_id}::uuid LIMIT 2`.execute(
      trx,
    );
    const posted = await sql<{
      id: string;
      tendered_amount: string;
      change_amount: string;
    }>`SELECT p.id,t.tendered_amount::text,t.change_amount::text
      FROM payment_postings p JOIN payment_cash_tenders t ON t.company_id=p.company_id AND t.posting_id=p.id
      WHERE p.company_id=${actor.companyId}::uuid AND p.payment_receipt_id=${id}::uuid AND t.payment_line_id=${b.payment_line_id}::uuid LIMIT 2`.execute(
      trx,
    );
    if (['DRAFT', 'PENDING_VERIFICATION'].includes(b.status)) {
      if (b.version_no !== b.receipt_version_no) throw conflict();
      if (actual.rows.length || posted.rows.length) throw unavailable();
    } else if (['POSTED', 'REVERSED'].includes(b.status)) {
      if (
        actual.rows.length !== 1 ||
        posted.rows.length !== 1 ||
        actual.rows[0]?.sales_invoice_id !== b.invoice_id ||
        actual.rows[0]?.payment_line_id !== b.payment_line_id ||
        actual.rows[0]?.amount !== b.amount ||
        posted.rows[0]?.tendered_amount !== b.tendered_amount ||
        posted.rows[0]?.change_amount !== b.change_amount
      )
        throw unavailable();
    } else if (b.status === 'FAILED') {
      // SIP-06c: a cancelled draft keeps its history and never gained allocations or postings.
      if (actual.rows.length || posted.rows.length) throw unavailable();
    } else throw unavailable();
    let canPost = false;
    if (
      readiness &&
      b.version_no === b.receipt_version_no &&
      b.invoice_version_no === b.current_invoice_version_no &&
      ['DRAFT', 'PENDING_VERIFICATION'].includes(b.status) &&
      b.cash_status === 'OPEN' &&
      b.cashier_id === actor.userId &&
      auth.selected_branch_id === b.branch_id &&
      auth.selected_counter_id === b.counter_id &&
      (await this.access.hasPermission(actor, 'payment.receipt.post', trx))
    ) {
      try {
        const method = await this.post.method(
          trx,
          actor,
          b.payment_method_id,
          b.branch_id,
          b.counter_id,
        );
        canPost =
          method.id === b.context_id &&
          method.method_version === b.method_version &&
          method.context_version === b.context_version;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
      }
    }
    auth = await this.post.authority(
      trx,
      actor,
      readiness ? 'payment.receipt.read' : 'payment.receipt.create',
    );
    if (
      !this.access.isContextAllowed(auth.scopes, actor.companyId, b.branch_id, null, b.counter_id)
    )
      throw missing();
    return cashDraftReceiptSchema.parse({
      id: b.id,
      branch_id: b.branch_id,
      counter_id: b.counter_id,
      customer_id: b.customer_id,
      document_no: b.document_no,
      status: b.status,
      version_no: b.version_no,
      total_amount: b.total_amount,
      invoice: {
        id: b.invoice_id,
        document_no: b.invoice_document_no,
        version_no: b.invoice_version_no,
      },
      method: { id: b.payment_method_id, code: b.method_code, name: b.method_name, type: 'CASH' },
      draft_post_intent: {
        expected_version: b.receipt_version_no,
        cash_tenders: [
          {
            payment_line_id: b.payment_line_id,
            tendered_amount: b.tendered_amount,
            change_amount: b.change_amount,
          },
        ],
        allocations: [
          { payment_line_id: b.payment_line_id, sales_invoice_id: b.invoice_id, amount: b.amount },
        ],
      },
      reference_no: b.reference_no,
      verification_status: 'CASH_DIRECT_POST_SLICE',
      allocations: actual.rows,
      posting: posted.rows[0] ?? null,
      permitted_actions: canPost ? ['post'] : [],
      coverage: 'CASH_INVOICE_DRAFT_SLICE',
    });
  }
  async read(rawActor: ActorContext, rawId: string) {
    const actor = Object.freeze(identity.parse(rawActor)),
      id = uuid.parse(rawId);
    return this.run((trx) => this.load(trx, actor, id, true));
  }
  async create(rawActor: ActorContext, key: string, body: unknown): Promise<CashDraftReceipt> {
    const actor = Object.freeze(identity.parse(rawActor)),
      input = cashDraftCreateSchema.parse(body);
    z.string().min(1).max(128).parse(key);
    cashAmount(input.tendered_amount, input.change_amount, input.amount);
    return this.run(async (trx) => {
      let auth = await this.post.authority(trx, actor, 'payment.receipt.create');
      const claim = await this.idem.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'payment.receipt.create',
        key,
        requestHash: this.idem.requestHash({ actor: actor.userId, input }),
      });
      if (claim.replay) {
        const original = cashDraftReceiptSchema.safeParse(claim.responseJson);
        if (
          !original.success ||
          original.data.status !== 'DRAFT' ||
          original.data.permitted_actions.length ||
          claim.responseCode !== 201 ||
          claim.resourceType !== 'payment_receipt' ||
          claim.resourceId !== original.data.id ||
          original.data.invoice.document_no !== input.invoice_document_no ||
          original.data.method.code !== input.payment_method_code ||
          original.data.total_amount !== input.amount ||
          original.data.draft_post_intent.cash_tenders[0]?.tendered_amount !==
            input.tendered_amount ||
          original.data.draft_post_intent.cash_tenders[0]?.change_amount !== input.change_amount
        )
          throw unavailable();
        const current = await this.load(trx, actor, original.data.id, false);
        if (
          current.counter_id !== original.data.counter_id ||
          current.reference_no !== original.data.reference_no ||
          current.method.id !== original.data.method.id ||
          current.method.name !== original.data.method.name ||
          current.invoice.version_no !== original.data.invoice.version_no ||
          this.idem.requestHash(current.draft_post_intent) !==
            this.idem.requestHash(original.data.draft_post_intent) ||
          original.data.version_no !== original.data.draft_post_intent.expected_version ||
          original.data.allocations.length !== 0 ||
          original.data.posting !== null ||
          current.document_no !== original.data.document_no ||
          current.invoice.id !== original.data.invoice.id ||
          current.customer_id !== original.data.customer_id ||
          current.branch_id !== original.data.branch_id
        )
          throw unavailable();
        return original.data;
      }
      const branch = auth.selected_branch_id,
        counter = auth.selected_counter_id;
      if (!branch || !counter) throw conflict();
      if (!this.access.isContextAllowed(auth.scopes, actor.companyId, branch, null, counter))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Current counter is outside authority');
      const cashFound = await sql<{ id: string }>`SELECT cs.id FROM cash_sessions cs
        JOIN counters c ON c.company_id=cs.company_id AND c.id=cs.counter_id AND c.branch_id=cs.branch_id
        JOIN branches b ON b.company_id=cs.company_id AND b.id=cs.branch_id
        WHERE cs.company_id=${actor.companyId}::uuid AND cs.branch_id=${branch}::uuid AND cs.counter_id=${counter}::uuid
          AND cs.cashier_id=${actor.userId}::uuid AND cs.status='OPEN' AND c.active AND c.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL
        FOR UPDATE OF cs NOWAIT FOR SHARE OF c,b NOWAIT`.execute(trx);
      if (cashFound.rows.length !== 1) throw conflict();
      const session = uuid.parse(cashFound.rows[0]!.id);
      const found = await sql<{
        id: string;
        customer_id: string;
        version_no: number;
        original_amount: string;
        paid_amount_cache: string;
        remaining_amount_cache: string;
      }>`
        SELECT id,customer_id,version_no,original_amount::text,paid_amount_cache::text,remaining_amount_cache::text FROM sales_invoices
        WHERE company_id=${actor.companyId}::uuid AND branch_id=${branch}::uuid AND document_no=${input.invoice_document_no}
          AND status IN ('POSTED','LOCKED') AND customer_id IS NOT NULL FOR UPDATE NOWAIT`.execute(
        trx,
      );
      if (found.rows.length !== 1)
        throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Authorized invoice not found');
      const inv = z
        .object({
          id: uuid,
          customer_id: uuid,
          version_no: z.number().int().positive(),
          original_amount: positiveMoney,
          paid_amount_cache: money,
          remaining_amount_cache: money,
        })
        .strict()
        .parse(found.rows[0]);
      const customer = await sql<{
        id: string;
      }>`SELECT id FROM customers WHERE company_id=${actor.companyId}::uuid AND id=${inv.customer_id}::uuid FOR UPDATE NOWAIT`.execute(
        trx,
      );
      if (customer.rows.length !== 1 || customer.rows[0]?.id !== inv.customer_id)
        throw unavailable();
      const ar = await sql<{
        row_count: string;
        balance: string;
      }>`SELECT count(*)::text AS row_count,sum(amount_delta)::text AS balance
        FROM receivable_ledger WHERE company_id=${actor.companyId}::uuid AND customer_id=${inv.customer_id}::uuid AND sales_invoice_id=${inv.id}::uuid`.execute(
        trx,
      );
      const control = z
        .object({ row_count: z.string().regex(/^[1-9]\d*$/), balance: money })
        .strict()
        .safeParse(ar.rows[0]);
      if (
        ar.rows.length !== 1 ||
        !control.success ||
        control.data.balance !== inv.remaining_amount_cache ||
        scaled(inv.paid_amount_cache, 2) + scaled(control.data.balance, 2) !==
          scaled(inv.original_amount, 2)
      )
        throw unavailable();
      if (scaled(input.amount, 2) > scaled(control.data.balance, 2))
        throw AppError.validation(
          'amount',
          'INVOICE_OVERALLOCATED',
          'Payment exceeds current invoice outstanding',
        );
      const matched = await sql<{
        id: string;
        code: string;
        name: string;
      }>`SELECT id,code,name FROM payment_methods
        WHERE company_id=${actor.companyId}::uuid AND code=${input.payment_method_code} AND active AND deleted_at IS NULL FOR SHARE NOWAIT`.execute(
        trx,
      );
      if (matched.rows.length !== 1) throw unavailable();
      const master = z
        .object({ id: uuid, code: z.string().min(1).max(32), name: z.string().min(1).max(96) })
        .strict()
        .parse(matched.rows[0]);
      let method = await this.post.method(trx, actor, master.id, branch, counter);
      if (method.requires_reference && !input.reference_no?.trim())
        throw AppError.validation('reference_no', 'REQUIRED', 'Method reference required');
      const id = randomUUID(),
        line = randomUUID();
      const number = await this.numbers.allocate(trx, actor, branch, 'PAYMENT_RECEIPT', id);
      if (!number.trim() || number.length > 64) throw conflict();
      auth = await this.post.authority(trx, actor, 'payment.receipt.create');
      if (
        auth.selected_branch_id !== branch ||
        auth.selected_counter_id !== counter ||
        !this.access.isContextAllowed(auth.scopes, actor.companyId, branch, null, counter)
      )
        throw conflict();
      const fresh = await this.post.method(trx, actor, master.id, branch, counter);
      if (
        method.id !== fresh.id ||
        method.method_version !== fresh.method_version ||
        method.context_version !== fresh.context_version
      )
        throw conflict();
      method = fresh;
      const at = (
        await sql<{ captured_at: unknown }>`SELECT clock_timestamp() AS captured_at`.execute(trx)
      ).rows[0]?.captured_at;
      if (!(at instanceof Date) || !Number.isFinite(at.getTime())) throw unavailable();
      await sql`INSERT INTO payment_receipts(id,company_id,branch_id,document_no,status,customer_id,received_at,total_amount,
        unallocated_amount_cache,cash_session_id,created_by,updated_by)
        VALUES(${id},${actor.companyId},${branch},${number},'DRAFT',${inv.customer_id},${at},${input.amount}::numeric,${input.amount}::numeric,${session},${actor.userId},${actor.userId})`.execute(
        trx,
      );
      await sql`INSERT INTO payment_lines(id,company_id,line_no,payment_receipt_id,payment_method_id,amount,reference_no,settlement_status)
        VALUES(${line},${actor.companyId},1,${id},${master.id},${input.amount}::numeric,${input.reference_no},'UNSETTLED')`.execute(
        trx,
      );
      const version = (
        await sql<{
          version_no: number;
        }>`SELECT version_no FROM payment_receipts WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid`.execute(
          trx,
        )
      ).rows[0]?.version_no;
      if (!Number.isSafeInteger(version) || !version || version < 1) throw unavailable();
      await sql`INSERT INTO payment_cash_drafts(company_id,payment_receipt_id,payment_line_id,sales_invoice_id,invoice_version_no,
        receipt_version_no,method_code,method_name,method_version,context_id,context_version,amount,tendered_amount,change_amount,created_by)
        VALUES(${actor.companyId},${id},${line},${inv.id},${inv.version_no},${version},${master.code},${master.name},${method.method_version},${method.id},${method.context_version},
          ${input.amount}::numeric,${input.tendered_amount}::numeric,${input.change_amount}::numeric,${actor.userId})`.execute(
        trx,
      );
      const result = await this.load(trx, actor, id, false);
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'payment.receipt.created',
        entityType: 'payment_receipt',
        entityId: id,
        branchId: branch,
        requestId: actor.requestId,
        after: result,
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'payment_receipt',
        aggregateId: id,
        eventType: 'payment.receipt.created',
        requestId: actor.requestId,
        payload: result,
      });
      await this.idem.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: result,
        resourceType: 'payment_receipt',
        resourceId: id,
      });
      auth = await this.post.authority(trx, actor, 'payment.receipt.create');
      if (
        auth.selected_branch_id !== branch ||
        auth.selected_counter_id !== counter ||
        !this.access.isContextAllowed(auth.scopes, actor.companyId, branch, null, counter)
      )
        throw conflict();
      const final = await this.post.method(trx, actor, master.id, branch, counter);
      if (
        final.id !== method.id ||
        final.context_version !== method.context_version ||
        final.method_version !== method.method_version
      )
        throw conflict();
      return result;
    });
  }
  private async run<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    try {
      return await this.db.transaction().setIsolationLevel('read committed').execute(work);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code)) throw unavailable();
      if (['55P03', '40P01', '40001', '23505'].includes(code)) throw conflict();
      throw error;
    }
  }
}
