import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { scaled } from '../purchasing/purchasing-quantity.js';
import { reconcilePaymentAllocationTotals } from './payment-allocation-totals.js';
import {
  boundedMoney,
  cashAmount,
  cashPaymentPostSchema,
  money,
  positiveMoney,
  postedCashReceiptSchema,
  uuid,
  type PostedCashReceipt,
} from './cash-payment-contract.js';

type Trx = Transaction<DatabaseSchema>;
const actorSchema = z
  .object({
    companyId: uuid,
    userId: uuid,
    sessionId: uuid,
    securityEpoch: z.number().int().nonnegative(),
    requestId: z.string().min(1),
  })
  .strict();
const headerSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    customer_id: uuid.nullable(),
    cash_session_id: uuid.nullable(),
    status: z.string(),
    version_no: z.number().int().positive(),
    total_amount: positiveMoney,
  })
  .strict();
const lineSchema = z
  .object({
    id: uuid,
    company_id: uuid,
    payment_receipt_id: uuid,
    line_no: z.number().int().positive(),
    payment_method_id: uuid,
    amount: positiveMoney,
    settlement_status: z.string(),
    reference_no: z.string().nullable(),
  })
  .strict();
const contextSchema = z
  .object({
    id: uuid,
    method_version: z.number().int().positive(),
    context_version: z.number().int().positive(),
    method_type: z.string(),
    requires_reference: z.boolean(),
    creates_deposit: z.boolean(),
    creates_receivable: z.boolean(),
  })
  .strict();
const invoiceSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    customer_id: uuid.nullable(),
    status: z.string(),
    version_no: z.number().int().positive(),
    original_amount: positiveMoney,
    paid_amount_cache: money,
    remaining_amount_cache: money,
  })
  .strict();
const controlSchema = z
  .object({ row_count: z.string().regex(/^[1-9]\d{0,9}$/), balance: money })
  .strict();
const unavailable = (message = 'Canonical payment source is unavailable') =>
  new AppError(503, 'DEPENDENCY_UNAVAILABLE', message);
const conflict = () =>
  new AppError(409, 'STATE_CONFLICT', 'Payment state or version changed', false);
const stamp = (v: unknown) => (v instanceof Date && Number.isFinite(v.getTime()) ? v : null);

// Inactive CMD-04 participant. No activation, noncash verifier, invoice-origin or credit writer.
@Injectable()
export class CashPaymentPostService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async authority(
    trx: Trx,
    actor: ActorContext,
    permission:
      | 'payment.receipt.post'
      | 'payment.receipt.create'
      | 'payment.receipt.read' = 'payment.receipt.post',
  ) {
    const found = await sql<{
      selected_branch_id: string | null;
      selected_counter_id: string | null;
    }>`
      SELECT s.selected_branch_id,s.selected_counter_id FROM user_sessions s
      JOIN users u ON u.company_id=s.company_id AND u.id=s.user_id
      JOIN companies c ON c.id=s.company_id
      WHERE s.company_id=${actor.companyId}::uuid AND s.id=${actor.sessionId}::uuid
        AND s.user_id=${actor.userId}::uuid AND s.security_epoch=${actor.securityEpoch}
        AND s.status='ACTIVE' AND s.revoked_at IS NULL
        AND s.absolute_expires_at>clock_timestamp() AND s.idle_expires_at>clock_timestamp()
        AND u.active AND u.deleted_at IS NULL AND u.account_status='ACTIVE' AND c.active
      FOR UPDATE OF s,u NOWAIT FOR SHARE OF c NOWAIT`.execute(trx);
    if (found.rows.length !== 1)
      throw new AppError(401, 'AUTH_SESSION_REVOKED', 'Active server session required');
    if (!(await this.access.hasPermission(actor, permission, trx)))
      throw new AppError(403, 'FORBIDDEN', 'Payment posting permission required');
    const selected = z
      .object({ selected_branch_id: uuid.nullable(), selected_counter_id: uuid.nullable() })
      .strict()
      .parse(found.rows[0]);
    return { ...selected, scopes: await this.access.scopes(actor, trx) };
  }
  async method(trx: Trx, actor: ActorContext, methodId: string, branch: string, counter: string) {
    const found =
      await sql<unknown>`SELECT c.id,m.version_no AS method_version,c.version_no AS context_version,
      m.method_type,m.requires_reference,m.creates_deposit,m.creates_receivable
      FROM payment_methods m JOIN payment_method_contexts c
        ON c.company_id=m.company_id AND c.payment_method_id=m.id
      WHERE m.company_id=${actor.companyId}::uuid AND m.id=${methodId}::uuid
        AND m.active AND m.deleted_at IS NULL AND c.active AND c.direct_post_enabled
        AND c.branch_id=${branch}::uuid AND c.counter_id=${counter}::uuid
        AND c.effective_from<=clock_timestamp() AND (c.effective_to IS NULL OR c.effective_to>clock_timestamp())
      FOR SHARE OF m,c NOWAIT`.execute(trx);
    const parsed = contextSchema.safeParse(found.rows[0]);
    if (
      found.rows.length !== 1 ||
      !parsed.success ||
      parsed.data.method_type !== 'CASH' ||
      parsed.data.creates_deposit ||
      parsed.data.creates_receivable
    )
      throw unavailable(
        'Cash method/context is not explicitly available; other methods remain blocked',
      );
    return parsed.data;
  }
  async post(
    rawActor: ActorContext,
    key: string,
    receiptId: string,
    body: unknown,
  ): Promise<PostedCashReceipt> {
    const actor = Object.freeze(actorSchema.parse(rawActor));
    const id = uuid.parse(receiptId),
      input = cashPaymentPostSchema.parse(body);
    z.string().min(1).max(128).parse(key);
    try {
      return await this.db
        .transaction()
        .setIsolationLevel('read committed')
        .execute(async (trx) => {
          let auth = await this.authority(trx, actor);
          const claim = await this.idempotency.claim(trx, {
            companyId: actor.companyId,
            actorId: actor.userId,
            scope: 'payment.receipt.post',
            key,
            requestHash: this.idempotency.requestHash({ actor: actor.userId, id, input }),
          });
          const selected =
            await sql<unknown>`SELECT id,branch_id,customer_id,cash_session_id,status,version_no,total_amount::text
          FROM payment_receipts WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid FOR UPDATE NOWAIT`.execute(
              trx,
            );
          if (!selected.rows.length)
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment receipt not found');
          const header = headerSchema.parse(selected.rows[0]);
          if (selected.rows.length !== 1 || header.id !== id) throw unavailable();
          // Visibility precedes state/OCC checks, including already-posted receipts.
          // Otherwise 404 vs 409 would disclose an out-of-scope receipt's existence.
          const visibility = header.cash_session_id
            ? (
                await sql<{ counter_id: string }>`SELECT counter_id FROM cash_sessions
              WHERE company_id=${actor.companyId}::uuid AND id=${header.cash_session_id}::uuid`.execute(
                  trx,
                )
              ).rows
            : [{ counter_id: null }];
          if (
            visibility.length !== 1 ||
            !this.access.isContextAllowed(
              auth.scopes,
              actor.companyId,
              header.branch_id,
              null,
              visibility[0]?.counter_id ?? null,
            )
          )
            throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment receipt not found');
          if (claim.replay) {
            const result = postedCashReceiptSchema.safeParse(claim.responseJson);
            if (
              !result.success ||
              claim.responseCode !== 200 ||
              claim.resourceType !== 'payment_receipt' ||
              claim.resourceId !== id ||
              result.data.id !== id ||
              result.data.branch_id !== header.branch_id ||
              result.data.customer_id !== header.customer_id ||
              result.data.total_amount !== header.total_amount
            )
              throw unavailable('Stored posting receipt binding is invalid');
            const posted = await sql<{
              counter_id: string;
            }>`SELECT cs.counter_id FROM payment_postings p
            JOIN cash_sessions cs ON cs.company_id=p.company_id AND cs.id=p.cash_session_id
            WHERE p.company_id=${actor.companyId}::uuid AND p.id=${result.data.posting_id}::uuid
              AND p.payment_receipt_id=${id}::uuid AND p.posted_by=${actor.userId}::uuid`.execute(
              trx,
            );
            if (
              posted.rows.length !== 1 ||
              !['POSTED', 'REVERSED'].includes(header.status) ||
              !this.access.isContextAllowed(
                auth.scopes,
                actor.companyId,
                header.branch_id,
                null,
                posted.rows[0]!.counter_id,
              )
            )
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment receipt not found');
            // Recheck expiry/current scope after replay reads; no active-drawer requirement.
            auth = await this.authority(trx, actor);
            if (
              !this.access.isContextAllowed(
                auth.scopes,
                actor.companyId,
                header.branch_id,
                null,
                posted.rows[0]!.counter_id,
              )
            )
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Payment receipt not found');
            // Return original authorized receipt, even after cash closure or linked reversal.
            return result.data;
          }
          if (
            !['DRAFT', 'PENDING_VERIFICATION'].includes(header.status) ||
            header.version_no !== input.expected_version
          )
            throw conflict();
          const boundDraft =
            await sql<unknown>`SELECT payment_line_id,sales_invoice_id,invoice_version_no,
 receipt_version_no,method_version,context_id,context_version,amount::text,tendered_amount::text,change_amount::text
 FROM payment_cash_drafts WHERE company_id=${actor.companyId}::uuid AND payment_receipt_id=${id}::uuid FOR SHARE NOWAIT`.execute(
              trx,
            );
          const basis = z
            .object({
              payment_line_id: uuid,
              sales_invoice_id: uuid,
              invoice_version_no: z.number().int().positive(),
              receipt_version_no: z.number().int().positive(),
              method_version: z.number().int().positive(),
              context_id: uuid,
              context_version: z.number().int().positive(),
              amount: positiveMoney,
              tendered_amount: positiveMoney,
              change_amount: money,
            })
            .strict()
            .safeParse(boundDraft.rows[0]);
          if (boundDraft.rows.length !== 1 || !basis.success)
            throw unavailable('Immutable cash draft binding required');
          const b = basis.data;
          if (
            input.expected_version !== b.receipt_version_no ||
            input.allocations.length !== 1 ||
            input.cash_tenders.length !== 1 ||
            input.allocations[0]!.payment_line_id !== b.payment_line_id ||
            input.allocations[0]!.sales_invoice_id !== b.sales_invoice_id ||
            input.allocations[0]!.amount !== b.amount ||
            input.cash_tenders[0]!.payment_line_id !== b.payment_line_id ||
            input.cash_tenders[0]!.tendered_amount !== b.tendered_amount ||
            input.cash_tenders[0]!.change_amount !== b.change_amount
          )
            throw conflict();
          if (!header.customer_id || !header.cash_session_id)
            throw unavailable('This slice requires a customer invoice and owning cash session');
          const cashFound =
            await sql<unknown>`SELECT cs.id,cs.branch_id,cs.counter_id,cs.cashier_id,cs.status,
          cs.opening_amount::text,cs.expected_amount_cache::text FROM cash_sessions cs
          JOIN counters c ON c.company_id=cs.company_id AND c.id=cs.counter_id AND c.branch_id=cs.branch_id
          JOIN branches b ON b.company_id=cs.company_id AND b.id=cs.branch_id
          WHERE cs.company_id=${actor.companyId}::uuid AND cs.id=${header.cash_session_id}::uuid
            AND c.active AND c.deleted_at IS NULL AND b.active AND b.deleted_at IS NULL
          FOR UPDATE OF cs NOWAIT FOR SHARE OF c,b NOWAIT`.execute(trx);
          const cash = z
            .object({
              id: uuid,
              branch_id: uuid,
              counter_id: uuid,
              cashier_id: uuid,
              status: z.string(),
              opening_amount: money,
              expected_amount_cache: money,
            })
            .strict()
            .safeParse(cashFound.rows[0]);
          if (
            cashFound.rows.length !== 1 ||
            !cash.success ||
            cash.data.id !== header.cash_session_id ||
            cash.data.branch_id !== header.branch_id ||
            cash.data.cashier_id !== actor.userId ||
            cash.data.status !== 'OPEN'
          )
            throw conflict();
          const drawer = cash.data;
          const checkScope = () => {
            if (
              auth.selected_branch_id !== header.branch_id ||
              auth.selected_counter_id !== drawer.counter_id
            )
              throw conflict();
            if (
              !this.access.isContextAllowed(
                auth.scopes,
                actor.companyId,
                header.branch_id,
                null,
                drawer.counter_id,
              )
            )
              throw new AppError(
                403,
                'SCOPE_FORBIDDEN',
                'Payment counter is outside current authority',
              );
          };
          checkScope();
          const foundLines =
            await sql<unknown>`SELECT id,company_id,payment_receipt_id,line_no,payment_method_id,
          amount::text,settlement_status,reference_no FROM payment_lines
          WHERE company_id=${actor.companyId}::uuid AND payment_receipt_id=${id}::uuid ORDER BY id LIMIT 101 FOR UPDATE NOWAIT`.execute(
              trx,
            );
          const lines = z.array(lineSchema).min(1).max(100).parse(foundLines.rows);
          const lineIds = new Set(lines.map((l) => l.id)),
            tenders = new Map(input.cash_tenders.map((t) => [t.payment_line_id, t]));
          if (
            lineIds.size !== lines.length ||
            tenders.size !== input.cash_tenders.length ||
            tenders.size !== lines.length ||
            [...tenders.keys()].some((k) => !lineIds.has(k))
          )
            throw AppError.validation(
              'cash_tenders',
              'BINDING',
              'One tender for every canonical line required',
            );
          const allocations = input.allocations.map((a) => ({
            ...a,
            id: randomUUID(),
            company_id: actor.companyId,
            customer_deposit_ledger_id: null,
          }));
          const total = reconcilePaymentAllocationTotals({
            company_id: actor.companyId,
            receipt_id: id,
            total_amount: header.total_amount,
            lines: lines.map(({ id, company_id, payment_receipt_id, line_no, amount }) => ({
              id,
              company_id,
              payment_receipt_id,
              line_no,
              amount,
            })),
            allocations,
          });
          if (total.unallocated_amount !== '0.00')
            throw AppError.validation(
              'allocations',
              'FULL_ALLOCATION_REQUIRED',
              'Every retained amount needs a valid target',
            );
          const methods = new Map<string, z.infer<typeof contextSchema>>();
          for (const line of lines) {
            if (line.settlement_status !== 'UNSETTLED') throw conflict();
            cashAmount(
              tenders.get(line.id)!.tendered_amount,
              tenders.get(line.id)!.change_amount,
              line.amount,
            );
            const method = await this.method(
              trx,
              actor,
              line.payment_method_id,
              header.branch_id,
              drawer.counter_id,
            );
            if (method.requires_reference && !line.reference_no?.trim())
              throw AppError.validation('reference_no', 'REQUIRED', 'Method reference required');
            if (
              method.id !== b.context_id ||
              method.context_version !== b.context_version ||
              method.method_version !== b.method_version
            )
              throw conflict();
            methods.set(line.id, method);
          }
          const customer = await sql<{ id: string }>`SELECT id FROM customers
          WHERE company_id=${actor.companyId}::uuid AND id=${header.customer_id}::uuid FOR UPDATE NOWAIT`.execute(
            trx,
          );
          if (customer.rows.length !== 1 || customer.rows[0]?.id !== header.customer_id)
            throw unavailable();
          const invoiceAmounts = new Map<string, bigint>();
          for (const a of allocations)
            invoiceAmounts.set(
              a.sales_invoice_id,
              (invoiceAmounts.get(a.sales_invoice_id) ?? 0n) + scaled(a.amount, 2),
            );
          const invoices = new Map<string, { paid: string; remaining: string }>();
          for (const invoiceId of [...invoiceAmounts.keys()].sort()) {
            const found =
              await sql<unknown>`SELECT id,branch_id,customer_id,status,version_no,original_amount::text,
            paid_amount_cache::text,remaining_amount_cache::text FROM sales_invoices
            WHERE company_id=${actor.companyId}::uuid AND id=${invoiceId}::uuid FOR UPDATE NOWAIT`.execute(
                trx,
              );
            const inv = invoiceSchema.safeParse(found.rows[0]);
            if (
              found.rows.length !== 1 ||
              !inv.success ||
              inv.data.id !== invoiceId ||
              inv.data.branch_id !== header.branch_id ||
              inv.data.customer_id !== header.customer_id ||
              !['POSTED', 'LOCKED'].includes(inv.data.status)
            )
              throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Authorized posted invoice not found');
            if (inv.data.version_no !== b.invoice_version_no) throw conflict();
            const aggregate =
              await sql<unknown>`SELECT count(*)::text AS row_count,sum(amount_delta)::text AS balance
            FROM receivable_ledger WHERE company_id=${actor.companyId}::uuid
              AND customer_id=${header.customer_id}::uuid AND sales_invoice_id=${invoiceId}::uuid`.execute(
                trx,
              );
            const control = controlSchema.safeParse(aggregate.rows[0]);
            if (
              aggregate.rows.length !== 1 ||
              !control.success ||
              control.data.balance !== inv.data.remaining_amount_cache ||
              scaled(inv.data.paid_amount_cache, 2) + scaled(control.data.balance, 2) !==
                scaled(inv.data.original_amount, 2)
            )
              throw unavailable('Complete invoice ledger/cache reconciliation required');
            const allocated = invoiceAmounts.get(invoiceId)!;
            if (allocated > scaled(control.data.balance, 2))
              throw AppError.validation(
                'allocations',
                'INVOICE_OVERALLOCATED',
                'Payment exceeds current invoice outstanding',
              );
            invoices.set(invoiceId, {
              paid: boundedMoney(scaled(inv.data.paid_amount_cache, 2) + allocated),
              remaining: boundedMoney(scaled(control.data.balance, 2) - allocated),
            });
          }
          const cashControl = await sql<{
            balance: string;
          }>`SELECT (cs.opening_amount+coalesce(sum(m.amount_delta),0))::text AS balance
          FROM cash_sessions cs LEFT JOIN cash_movements m ON m.company_id=cs.company_id AND m.cash_session_id=cs.id
          WHERE cs.company_id=${actor.companyId}::uuid AND cs.id=${drawer.id}::uuid GROUP BY cs.id`.execute(
            trx,
          );
          if (
            cashControl.rows.length !== 1 ||
            cashControl.rows[0]?.balance !== drawer.expected_amount_cache
          )
            throw unavailable('Cash ledger/header reconciliation required');
          money.parse(cashControl.rows[0].balance);
          const expectedAfter = boundedMoney(
            scaled(cashControl.rows[0].balance, 2) + scaled(header.total_amount, 2),
          );
          auth = await this.authority(trx, actor);
          checkScope();
          const at = stamp(
            (await sql<{ posted_at: unknown }>`SELECT clock_timestamp() AS posted_at`.execute(trx))
              .rows[0]?.posted_at,
          );
          if (!at) throw unavailable('Server posting time unavailable');
          const postingId = randomUUID();
          for (const line of lines) {
            const t = tenders.get(line.id)!,
              m = methods.get(line.id)!;
            // DRAFT/PENDING line guard bumps receipt OCC. No forged VERIFIED transition.
            await sql`UPDATE payment_lines SET settlement_status='SETTLED'
            WHERE company_id=${actor.companyId}::uuid AND id=${line.id}::uuid AND settlement_status='UNSETTLED'`.execute(
              trx,
            );
            await sql`INSERT INTO payment_cash_tenders(id,company_id,posting_id,payment_line_id,method_version,
            context_id,context_version,amount,tendered_amount,change_amount)
            VALUES(${randomUUID()},${actor.companyId},${postingId},${line.id},${m.method_version},${m.id},${m.context_version},
              ${line.amount}::numeric,${t.tendered_amount}::numeric,${t.change_amount}::numeric)`.execute(
              trx,
            );
          }
          // Posting parent precedes allocations because the existing source guard accepts POSTED.
          // All effects are invisible until commit; deferred posting completeness checks final state.
          await sql`UPDATE payment_receipts SET status='POSTED',posted_at=${at},posted_by=${actor.userId},
          unallocated_amount_cache=0,updated_at=${at},updated_by=${actor.userId},version_no=version_no+1
          WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid`.execute(trx);
          let sequence = 0;
          for (const a of allocations) {
            await sql`INSERT INTO payment_allocations(id,company_id,created_by,payment_line_id,sales_invoice_id,
            customer_deposit_ledger_id,amount,allocated_at)
            VALUES(${a.id},${actor.companyId},${actor.userId},${a.payment_line_id},${a.sales_invoice_id},NULL,${a.amount}::numeric,${at})`.execute(
              trx,
            );
            await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,customer_id,
            sales_invoice_id,payment_allocation_id,entry_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${actor.companyId},${postingId},${++sequence},${at},${actor.userId},${header.customer_id},
              ${a.sales_invoice_id},${a.id},'PAYMENT',-${a.amount}::numeric,'payment_receipt',${id})`.execute(
              trx,
            );
          }
          for (const [invoiceId, values] of invoices) {
            await sql`UPDATE sales_invoices SET paid_amount_cache=${values.paid}::numeric,remaining_amount_cache=${values.remaining}::numeric,
            payment_status=${values.remaining === '0.00' ? 'PAID' : 'PARTIAL'},updated_at=${at},updated_by=${actor.userId},version_no=version_no+1
            WHERE company_id=${actor.companyId}::uuid AND id=${invoiceId}::uuid`.execute(trx);
          }
          sequence = 0;
          for (const line of lines) {
            const t = tenders.get(line.id)!;
            await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,cash_session_id,
            movement_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${actor.companyId},${postingId},${++sequence},${at},${actor.userId},${drawer.id},
              'PAYMENT_RECEIPT',${t.tendered_amount}::numeric,'payment_receipt',${id})`.execute(
              trx,
            );
            if (t.change_amount !== '0.00')
              await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,cash_session_id,
            movement_type,amount_delta,reference_type,reference_id)
            VALUES(${randomUUID()},${actor.companyId},${postingId},${++sequence},${at},${actor.userId},${drawer.id},
              'PAYMENT_CHANGE',-${t.change_amount}::numeric,'payment_receipt',${id})`.execute(trx);
          }
          await sql`UPDATE cash_sessions SET expected_amount_cache=${expectedAfter}::numeric,version_no=version_no+1,
          updated_at=${at},updated_by=${actor.userId} WHERE company_id=${actor.companyId}::uuid AND id=${drawer.id}::uuid`.execute(
            trx,
          );
          await sql`INSERT INTO payment_postings(id,company_id,payment_receipt_id,cash_session_id,posted_at,posted_by)
          VALUES(${postingId},${actor.companyId},${id},${drawer.id},${at},${actor.userId})`.execute(
            trx,
          );
          const final = await sql<{ version_no: number }>`SELECT version_no FROM payment_receipts
          WHERE company_id=${actor.companyId}::uuid AND id=${id}::uuid`.execute(trx);
          const result = postedCashReceiptSchema.parse({
            id,
            branch_id: header.branch_id,
            customer_id: header.customer_id,
            posting_id: postingId,
            status: 'POSTED',
            version_no: final.rows[0]?.version_no,
            total_amount: header.total_amount,
            unallocated_amount: '0.00',
          });
          await this.audit.append(trx, {
            companyId: actor.companyId,
            actorUserId: actor.userId,
            actorType: 'USER',
            action: 'payment.receipt.posted',
            entityType: 'payment_receipt',
            entityId: id,
            branchId: header.branch_id,
            requestId: actor.requestId,
            after: result,
          });
          await this.outbox.append(trx, {
            companyId: actor.companyId,
            aggregateType: 'payment_receipt',
            aggregateId: id,
            eventType: 'payment.receipt.posted',
            requestId: actor.requestId,
            payload: result,
          });
          await this.idempotency.complete(trx, {
            id: claim.id,
            actorId: actor.userId,
            responseCode: 200,
            responseJson: result,
            resourceType: 'payment_receipt',
            resourceId: id,
          });
          // Reject expiry/revocation/context drift or scheduled method expiration during writes/evidence.
          auth = await this.authority(trx, actor);
          checkScope();
          for (const line of lines) {
            const current = await this.method(
              trx,
              actor,
              line.payment_method_id,
              header.branch_id,
              drawer.counter_id,
            );
            const before = methods.get(line.id)!;
            if (
              current.id !== before.id ||
              current.context_version !== before.context_version ||
              current.method_version !== before.method_version
            )
              throw conflict();
          }
          return result;
        });
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      if (['42P01', '42703', '42883'].includes(code))
        throw unavailable('Canonical payment schema unavailable');
      if (['55P03', '40P01', '40001', '23505'].includes(code)) throw conflict();
      throw error;
    }
  }
}
