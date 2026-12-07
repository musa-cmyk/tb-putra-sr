import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesReturnService } from './sales-return.service.js';

// RET-06 (Owner decisions 2026-11-26 RET-04 and 2026-12-03): a fully received sales return is
// settled once by the cashier (`return.sales.settle`), with no second approval:
// 1. it first reduces what the customer still owes on the invoice (offset);
// 2. the rest goes back in cash from the cashier's own open drawer in the return's branch.
// Receivable: RETURN_CREDIT (-value) + RETURN_REFUND (+refund); the offset counts as settled on the
// invoice cache so paid + remaining = original keeps holding. Cash: SALES_RETURN_REFUND (-refund).
// The database commit check of 000092 reconciles every effect.
// DEP-04 (Owner 2026-12-06): the customer may choose to keep the refund as deposit instead
// (`refund_to: DEPOSIT`): no drawer, no transfer, one RETURN_REFUND deposit entry (000102).

type Trx = Transaction<DatabaseSchema>;
export const SALES_RETURN_SETTLE = 'return.sales.settle';

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
export const salesReturnSettleInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    refund_to: z.enum(['CASH', 'DEPOSIT']).optional(),
  })
  .strict();
type RefundTo = 'CASH' | 'DEPOSIT';

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);

/** RET-04 (Owner): the return value first reduces what is still owed; the rest is refunded. */
export function splitSettlement(returnValue: string, owed: string) {
  const value = scaled(returnValue, 2),
    balance = scaled(owed, 2);
  const offset = balance <= 0n ? 0n : balance < value ? balance : value;
  return { offset: formatted(offset, 2), refund: formatted(value - offset, 2) };
}

/** FEE-01: the restocking fee rates (0 when the Owner set none) and this return's fee. */
export type Restocking = { fee: string; sellable_pct: string; damaged_pct: string };
export async function restockingFee(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
  returnId: string,
  rates?: { sellable_pct: string; damaged_pct: string },
): Promise<Restocking> {
  const r = rates ??
    (
      await sql<{
        sellable_pct: string;
        damaged_pct: string;
      }>`SELECT sellable_pct::text,damaged_pct::text
        FROM return_fee_settings WHERE company_id=${companyId} FOR SHARE`.execute(trx)
    ).rows[0] ?? { sellable_pct: '0.00', damaged_pct: '0.00' };
  const fee = (
    await sql<{
      fee: string;
    }>`SELECT sales_return_restocking_fee(${companyId}::uuid,${returnId}::uuid,
      ${r.sellable_pct}::numeric,${r.damaged_pct}::numeric)::numeric(19,2)::text fee`.execute(trx)
  ).rows[0]!.fee;
  return { fee, sellable_pct: r.sellable_pct, damaged_pct: r.damaged_pct };
}
/**
 * The part of the return value credited to the invoice: value minus the restocking fee (FEE-01)
 * and the pickup fee (PICKUP-01). Nothing is left to credit -> refused.
 */
export const creditValue = (returnValue: string, fee: string, pickup = '0.00') => {
  const credit = scaled(returnValue, 2) - scaled(fee, 2) - scaled(pickup, 2);
  if (credit <= 0n)
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'Biaya restocking dan ongkir jemput menghabiskan nilai retur; hubungi Pemilik.',
    );
  return formatted(credit, 2);
};

export type Invoice = {
  id: string;
  document_no: string;
  status: string;
  customer_id: string;
  original_amount: string;
  paid: string;
  remaining: string;
  balance: string | null;
  non_cash: number;
};
type Drawer = { id: string; document_no: string; expected: string };

@Injectable()
export class SalesReturnSettleService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(SalesReturnService) readonly returns: SalesReturnService,
  ) {}

  // The receivable writer requires read committed (000060).
  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Retur sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  /** `reader`: the preview is also open to the Owner/Finance who records transfer refunds (RFD-01). */
  async start(trx: Trx, actor: ActorContext, id: string, reader = false) {
    if (
      !(await this.access.hasPermission(actor, SALES_RETURN_SETTLE, trx)) &&
      !(reader && (await this.access.hasPermission(actor, 'return.sales.refund_transfer', trx)))
    )
      throw new AppError(403, 'FORBIDDEN', 'Izin menyelesaikan retur diperlukan.');
    const found = await this.returns.row(trx, actor.companyId, id).catch(() => null);
    if (
      !found ||
      !this.access.isContextAllowed(
        await this.access.scopes(actor, trx),
        actor.companyId,
        found.branch_id,
      )
    )
      throw new AppError(404, 'NOT_FOUND', 'Retur penjualan tidak ditemukan.');
    return found;
  }

  async invoice(trx: Trx, companyId: string, id: string, lock = false) {
    return (
      await sql<Invoice>`SELECT i.id,i.document_no,i.status,i.customer_id,i.original_amount::text,
          i.paid_amount_cache::text paid,i.remaining_amount_cache::text remaining,
          (SELECT sum(r.amount_delta) FROM receivable_ledger r WHERE r.company_id=i.company_id
            AND r.sales_invoice_id=i.id)::text balance,
          (SELECT count(*) FROM payment_allocations a WHERE a.company_id=i.company_id
            AND a.sales_invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM payment_cash_tenders t
              WHERE t.company_id=a.company_id AND t.payment_line_id=a.payment_line_id))::int non_cash
        FROM sales_invoices i WHERE i.company_id=${companyId} AND i.id=${id}::uuid
        ${lock ? sql`FOR UPDATE OF i` : sql``}`.execute(trx)
    ).rows[0]!;
  }

  /** The settling cashier's own open drawer in the return's branch. */
  private async drawer(trx: Trx, actor: ActorContext, branchId: string, lock = false) {
    const rows = (
      await sql<Drawer>`SELECT id,document_no,expected_amount_cache::text expected FROM cash_sessions
        WHERE company_id=${actor.companyId} AND branch_id=${branchId}::uuid
          AND cashier_id=${actor.userId} AND status='OPEN' ORDER BY id
        ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx)
    ).rows;
    return rows.length === 1 ? rows[0]! : null;
  }

  /** DEP-04: an open transfer-back request for this return blocks keeping the money as deposit. */
  private async openTransfer(trx: Trx, companyId: string, id: string) {
    return (
      await sql<{ n: number }>`SELECT count(*)::int n FROM sales_return_refund_transfers
        WHERE company_id=${companyId} AND sales_return_id=${id}::uuid
          AND status IN ('REQUESTED','APPROVED')`.execute(trx)
    ).rows[0]!.n;
  }

  private problem(
    status: string,
    invoice: Invoice,
    refund: string,
    drawer: Drawer | null,
    refundTo: RefundTo = 'CASH',
    openTransfer = 0,
  ) {
    if (status === 'SETTLED') return 'Retur ini sudah selesai.';
    if (status !== 'RECEIVED') return 'Retur bisa diselesaikan setelah semua barangnya diterima.';
    if (!['POSTED', 'LOCKED'].includes(invoice.status)) return 'Faktur retur ini sudah dibatalkan.';
    if (refundTo === 'DEPOSIT') {
      if (scaled(refund, 2) <= 0n)
        return 'Tidak ada uang yang dikembalikan untuk disimpan sebagai deposit.';
      if (openTransfer > 0)
        return 'Retur ini sudah punya pengajuan transfer balik; uangnya tidak bisa lagi disimpan sebagai deposit.';
      return null;
    }
    if (scaled(refund, 2) > 0n) {
      // RFD-01 (Owner 2026-11-26): transfer/QRIS money goes back by transfer from the Owner or
      // Finance, a later slice; this cash refund serves invoices paid in cash only.
      if (invoice.non_cash > 0)
        return 'Faktur ini dibayar transfer/QRIS; uangnya dikembalikan lewat transfer balik: ajukan, Pemeriksa menyetujui, lalu Pemilik/Keuangan mencatat transfernya.';
      if (!drawer) return 'Buka laci kas Anda di cabang ini untuk mengembalikan uang pelanggan.';
      if (scaled(drawer.expected, 2) < scaled(refund, 2))
        return 'Uang di laci kas tidak cukup untuk dikembalikan.';
    }
    return null;
  }

  /** What the cashier sees before settling: offset, cash refund, drawer, and why not (if not). */
  async preview(actor: ActorContext, rawId: string) {
    const id = uuid.parse(rawId);
    return this.transaction(async (trx) => {
      const row = await this.start(trx, actor, id, true);
      const invoice = await this.invoice(trx, actor.companyId, row.sales_invoice_id);
      const owed = invoice.balance ?? '0.00';
      const restock = await restockingFee(trx, actor.companyId, id);
      const split = splitSettlement(
        creditValue(row.return_value, restock.fee, row.pickup_fee),
        owed,
      );
      const drawer = await this.drawer(trx, actor, row.branch_id);
      // RFD-01: an invoice paid (in part) by transfer/QRIS refunds by approved transfer.
      const route =
        scaled(split.refund, 2) === 0n ? 'NONE' : invoice.non_cash > 0 ? 'TRANSFER' : 'CASH';
      const openTransfer = await this.openTransfer(trx, actor.companyId, id);
      const transfer = (
        await sql<{
          id: string;
          status: string;
          approval_status: string | null;
          approval_no: string | null;
        }>`SELECT t.id,t.status,a.status approval_status,a.document_no approval_no
          FROM sales_return_refund_transfers t
          LEFT JOIN approval_requests a ON a.company_id=t.company_id AND a.id=t.approval_request_id
          WHERE t.company_id=${actor.companyId} AND t.sales_return_id=${id}::uuid
          ORDER BY t.requested_at DESC LIMIT 1`.execute(trx)
      ).rows[0];
      return json({
        id,
        document_no: row.document_no,
        status: SalesReturnService.statusOf(row),
        version_no: row.version_no,
        invoice_no: invoice.document_no,
        return_value: row.return_value,
        // FEE-01: restocking fee kept by the store; the rest is credited.
        restocking_fee: restock.fee,
        restock_sellable_pct: restock.sellable_pct,
        restock_damaged_pct: restock.damaged_pct,
        // PICKUP-01: pickup fee fixed on the request (0 when the customer brought the goods).
        pickup_fee: row.pickup_fee,
        invoice_owed: formatted(scaled(owed, 2), 2),
        offset_amount: split.offset,
        refund_amount: split.refund,
        drawer: drawer && { id: drawer.id, document_no: drawer.document_no },
        refund_route: route,
        transfer: transfer ?? null,
        can_pay_transfer: await this.access.hasPermission(
          actor,
          'return.sales.refund_transfer',
          trx,
        ),
        problem: this.problem(row.status, invoice, split.refund, drawer),
        // DEP-04: the customer may keep the refund as deposit (null = allowed).
        deposit_problem: this.problem(
          row.status,
          invoice,
          split.refund,
          drawer,
          'DEPOSIT',
          openTransfer,
        ),
      });
    });
  }

  /** RET-06: reduce what is owed first, then refund the rest in cash from the cashier's drawer. */
  async settle(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = salesReturnSettleInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const found = await this.start(trx, actor, id);
      // Lock order: invoice, return (as a new request), then the drawer (as a cash payment).
      await this.returns.lock(trx, actor.companyId, id);
      const row = await this.returns.row(trx, actor.companyId, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: SALES_RETURN_SETTLE,
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (row.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Retur sudah berubah; muat ulang.');
      const invoice = await this.invoice(trx, actor.companyId, found.sales_invoice_id, true);
      const owed = invoice.balance ?? '0.00';
      if (
        scaled(owed, 2) !== scaled(invoice.remaining, 2) ||
        scaled(invoice.paid, 2) + scaled(invoice.remaining, 2) !==
          scaled(invoice.original_amount, 2) ||
        scaled(owed, 2) < 0n
      )
        throw new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'Catatan piutang faktur ini tidak cocok; hubungi admin.',
        );
      const restock = await restockingFee(trx, actor.companyId, id);
      const credit = creditValue(row.return_value, restock.fee, row.pickup_fee);
      const split = splitSettlement(credit, owed);
      const refunding = scaled(split.refund, 2) > 0n;
      const refundTo: RefundTo = input.refund_to ?? 'CASH';
      const toDeposit = refundTo === 'DEPOSIT';
      if (toDeposit)
        // The deposit ledger guard locks the customer; take it now in the usual order.
        await sql`SELECT 1 FROM customers WHERE company_id=${actor.companyId}
          AND id=${invoice.customer_id}::uuid FOR UPDATE`.execute(trx);
      const drawer =
        refunding && !toDeposit ? await this.drawer(trx, actor, row.branch_id, true) : null;
      const problem = this.problem(
        row.status,
        invoice,
        split.refund,
        drawer,
        refundTo,
        toDeposit ? await this.openTransfer(trx, actor.companyId, id) : 0,
      );
      if (problem) throw conflict(problem);
      const at = (
        await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
      ).rows[0]!.at.toISOString();
      const settlementId = randomUUID(),
        receivablePostingId = randomUUID(),
        cashPostingId = refunding && !toDeposit ? randomUUID() : null,
        depositPostingId = refunding && toDeposit ? randomUUID() : null;

      // 1. Receivable: the return credits the invoice; cash going back is owed back first.
      await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},1,${at}::timestamptz,${actor.userId},
          ${invoice.customer_id}::uuid,${invoice.id}::uuid,'RETURN_CREDIT',-${credit}::numeric,
          'sales_return_settlement',${settlementId}::uuid)`.execute(trx);
      if (refunding)
        await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},2,${at}::timestamptz,${actor.userId},
            ${invoice.customer_id}::uuid,${invoice.id}::uuid,'RETURN_REFUND',${split.refund}::numeric,
            'sales_return_settlement',${settlementId}::uuid)`.execute(trx);
      // 2. The offset counts as settled on the invoice (paid + remaining = original).
      if (scaled(split.offset, 2) > 0n) {
        const paid = formatted(scaled(invoice.paid, 2) + scaled(split.offset, 2), 2),
          remaining = formatted(scaled(invoice.remaining, 2) - scaled(split.offset, 2), 2);
        await sql`UPDATE sales_invoices SET paid_amount_cache=${paid}::numeric,
            remaining_amount_cache=${remaining}::numeric,
            payment_status=${remaining === '0.00' ? 'PAID' : 'PARTIAL'},updated_at=${at}::timestamptz,
            updated_by=${actor.userId},version_no=version_no+1
          WHERE company_id=${actor.companyId} AND id=${invoice.id}::uuid`.execute(trx);
      }
      // 3. Cash leaves the settling cashier's own drawer.
      if (refunding && drawer && cashPostingId) {
        const expectedAfter = formatted(scaled(drawer.expected, 2) - scaled(split.refund, 2), 2);
        await sql`INSERT INTO cash_movements(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            cash_session_id,movement_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${cashPostingId},1,${at}::timestamptz,${actor.userId},
            ${drawer.id}::uuid,'SALES_RETURN_REFUND',-${split.refund}::numeric,'sales_return_settlement',
            ${settlementId}::uuid)`.execute(trx);
        await sql`UPDATE cash_sessions SET expected_amount_cache=${expectedAfter}::numeric,version_no=version_no+1,
            updated_at=${at}::timestamptz,updated_by=${actor.userId}
          WHERE company_id=${actor.companyId} AND id=${drawer.id}::uuid`.execute(trx);
      }
      // 4. Witness, then the return (its guard requires this transaction's witness).
      await sql`INSERT INTO sales_return_settlements(id,company_id,sales_return_id,sales_invoice_id,return_value,
          offset_amount,refund_amount,invoice_balance_before,receivable_posting_id,cash_session_id,cash_posting_id,
          refund_method,deposit_posting_id,return_version_before,return_version_after,actor_id,settled_at,
          restocking_fee,restock_sellable_pct,restock_damaged_pct,pickup_fee)
        VALUES(${settlementId},${actor.companyId},${id}::uuid,${invoice.id}::uuid,${row.return_value}::numeric,
          ${split.offset}::numeric,${split.refund}::numeric,${owed}::numeric,${receivablePostingId}::uuid,
          ${drawer?.id ?? null}::uuid,${cashPostingId}::uuid,${depositPostingId ? 'DEPOSIT' : null},
          ${depositPostingId}::uuid,${row.version_no},${row.version_no + 1},
          ${actor.userId},${at}::timestamptz,${restock.fee}::numeric,${restock.sellable_pct}::numeric,
          ${restock.damaged_pct}::numeric,${row.pickup_fee}::numeric)`.execute(trx);
      // 5. DEP-04: the refund stays with the store as the customer's deposit.
      if (depositPostingId)
        await sql`INSERT INTO customer_deposit_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
            customer_id,entry_type,amount_delta,reference_type,reference_id)
          VALUES(${randomUUID()},${actor.companyId},${depositPostingId}::uuid,1,${at}::timestamptz,${actor.userId},
            ${invoice.customer_id}::uuid,'RETURN_REFUND',${split.refund}::numeric,'sales_return_settlement',
            ${settlementId}::uuid)`.execute(trx);
      await sql`UPDATE sales_returns SET status='SETTLED',version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      const result = {
        id,
        document_no: row.document_no,
        status: 'SETTLED' as const,
        version_no: row.version_no + 1,
        settlement_id: settlementId,
        invoice_no: invoice.document_no,
        return_value: row.return_value,
        offset_amount: split.offset,
        refund_amount: split.refund,
        cash_session_id: drawer?.id ?? null,
        refund_to: refunding ? refundTo : null,
        restocking_fee: restock.fee,
        pickup_fee: row.pickup_fee,
        settled_at: at,
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.return.settled',
        entityType: 'sales_return',
        entityId: id,
        requestId: actor.requestId,
        branchId: row.branch_id,
        before: record({ status: row.status, version_no: row.version_no }),
        after: record(result),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_return',
        aggregateId: id,
        eventType: 'sales.return.settled',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(result),
        resourceType: 'sales_return',
        resourceId: id,
      });
      return json(result);
    });
  }
}
