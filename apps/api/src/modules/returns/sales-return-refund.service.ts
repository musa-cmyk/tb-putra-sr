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
import { ApprovalRequestService } from '../approvals/approval-request.service.js';
import { OWNER_DIRECT_PERMISSION } from '../approvals/approval-subject-adapter.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesReturnService } from './sales-return.service.js';
import {
  SALES_RETURN_SETTLE,
  SalesReturnSettleService,
  splitSettlement,
  restockingFee,
  creditValue,
} from './sales-return-settle.service.js';

// RFD-01 (Owner decision 2026-11-26): money paid by transfer/QRIS goes back by **transfer** from
// the Owner/Finance, **approved by the Pemeriksa**, with the transfer reference recorded, never
// from the cash drawer. For a fully received return of an invoice paid (in part) by transfer or
// QRIS, whose value is not all offset against what is still owed (RET-04: offset first):
//   1. request (`return.sales.settle`): the split is fixed and sent to the Pemeriksa (F0-B);
//   2. approval: the transfer request becomes APPROVED;
//   3. pay (`return.sales.refund_transfer`, someone other than the requester): the company bank
//      and transfer reference are recorded and the return is settled exactly like RET-06, but
//      with no cash movement. The database commit check (000095) reconciles every effect.

type Trx = Transaction<DatabaseSchema>;
export const REFUND_SUBJECT = 'sales.return.refund';
export const REFUND_ACTION = 'return.sales.refund_transfer';

const uuid = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
    'ID tidak valid',
  );
const requestInput = z
  .object({ expected_version: z.number().int().positive().max(2147483646) })
  .strict();
const payInput = z
  .object({
    expected_version: z.number().int().positive().max(2147483646),
    bank_id: uuid,
    reference_no: z
      .string()
      .transform((v) => v.normalize('NFC').trim())
      .pipe(z.string().min(1).max(160)),
  })
  .strict();
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);

export type RefundTransferRow = {
  id: string;
  company_id: string;
  sales_return_id: string;
  status: string;
  return_value: string;
  offset_amount: string;
  refund_amount: string;
  restocking_fee: string;
  restock_sellable_pct: string;
  restock_damaged_pct: string;
  approval_request_id: string | null;
  approval_status: string | null;
  requested_by: string;
  version_no: number;
  branch_id: string;
  document_no: string;
  sales_invoice_id: string;
};

@Injectable()
export class SalesReturnRefundService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(ApprovalRequestService) readonly requests: ApprovalRequestService,
    @Inject(SalesReturnService) readonly returns: SalesReturnService,
    @Inject(SalesReturnSettleService) readonly settlements: SalesReturnSettleService,
  ) {}

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '23505' && e.constraint === 'sales_return_refund_transfers_reference_uq')
          throw conflict('Nomor referensi transfer ini sudah dipakai untuk rekening yang sama.');
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Retur sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  async row(trx: Trx, companyId: string, id: string, lock = false): Promise<RefundTransferRow> {
    const row = (
      await sql<RefundTransferRow>`SELECT t.id,t.company_id,t.sales_return_id,t.status,t.return_value::text,
          t.offset_amount::text,t.refund_amount::text,t.restocking_fee::text,t.restock_sellable_pct::text,
          t.restock_damaged_pct::text,t.approval_request_id,a.status approval_status,
          t.requested_by,t.version_no,r.branch_id,r.document_no,r.sales_invoice_id
        FROM sales_return_refund_transfers t
        JOIN sales_returns r ON r.company_id=t.company_id AND r.id=t.sales_return_id
        LEFT JOIN approval_requests a ON a.company_id=t.company_id AND a.id=t.approval_request_id
        WHERE t.company_id=${companyId} AND t.id=${id}::uuid
        ${lock ? sql`FOR UPDATE OF t` : sql``}`.execute(trx)
    ).rows[0];
    if (!row) throw new AppError(404, 'NOT_FOUND', 'Pengajuan transfer balik tidak ditemukan.');
    return row;
  }

  /** The live transfer refund of a return (requested, approved or paid), if any. */
  async live(trx: Trx, companyId: string, returnId: string) {
    return (
      await sql<{
        id: string;
        status: string;
        approval_status: string | null;
        refund_amount: string;
        offset_amount: string;
      }>`SELECT t.id,t.status,a.status approval_status,t.refund_amount::text,t.offset_amount::text
        FROM sales_return_refund_transfers t
        LEFT JOIN approval_requests a ON a.company_id=t.company_id AND a.id=t.approval_request_id
        WHERE t.company_id=${companyId} AND t.sales_return_id=${returnId}::uuid
          AND t.status IN ('REQUESTED','APPROVED','PAID')`.execute(trx)
    ).rows[0];
  }

  /** What the Pemeriksa approves: the return, the invoice and the split, fixed at request time. */
  async canonical(trx: Trx, row: RefundTransferRow): Promise<JsonValue> {
    const invoice = await this.settlements.invoice(trx, row.company_id, row.sales_invoice_id);
    return json({
      sales_return_id: row.sales_return_id,
      document_no: row.document_no,
      invoice_no: invoice.document_no,
      invoice_open: ['POSTED', 'LOCKED'].includes(invoice.status),
      invoice_owed: formatted(scaled(invoice.balance ?? '0.00', 2), 2),
      return_value: row.return_value,
      offset_amount: row.offset_amount,
      refund_amount: row.refund_amount,
    });
  }

  /** Requests that ended at the Pemeriksa are closed so a new request can be made. */
  private async closeEnded(trx: Trx, actor: ActorContext, returnId: string) {
    await sql`UPDATE sales_return_refund_transfers t SET status=CASE WHEN a.status='REJECTED' THEN 'REJECTED' ELSE 'CANCELLED' END,
        version_no=t.version_no+1,ended_at=clock_timestamp()
      FROM approval_requests a
      WHERE t.company_id=${actor.companyId} AND t.sales_return_id=${returnId}::uuid AND t.status='REQUESTED'
        AND a.company_id=t.company_id AND a.id=t.approval_request_id
        AND a.status IN ('REJECTED','RETURNED','CANCELLED','EXPIRED')`.execute(trx);
  }

  /** RFD-01 step 1: the cashier asks for a transfer refund; it waits for the Pemeriksa. */
  async request(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = requestInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      const found = await this.settlements.start(trx, actor, id);
      await this.returns.lock(trx, actor.companyId, id);
      const ret = await this.returns.row(trx, actor.companyId, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'return.sales.refund_transfer.request',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (ret.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Retur sudah berubah; muat ulang.');
      if (ret.status !== 'RECEIVED')
        throw conflict('Transfer balik bisa diajukan setelah semua barang retur diterima.');
      const invoice = await this.settlements.invoice(trx, actor.companyId, found.sales_invoice_id);
      if (!['POSTED', 'LOCKED'].includes(invoice.status))
        throw conflict('Faktur retur ini sudah dibatalkan.');
      if (invoice.non_cash === 0)
        throw conflict('Faktur ini dibayar tunai; selesaikan retur lewat laci kas.');
      // FEE-01: the restocking fee (current rates) is fixed on the request.
      const restock = await restockingFee(trx, actor.companyId, id);
      const split = splitSettlement(
        creditValue(ret.return_value, restock.fee, ret.pickup_fee),
        invoice.balance ?? '0.00',
      );
      if (scaled(split.refund, 2) === 0n)
        throw conflict('Tidak ada uang yang dikembalikan; selesaikan retur langsung.');
      await this.closeEnded(trx, actor, id);
      if (await this.live(trx, actor.companyId, id))
        throw conflict('Retur ini sudah punya pengajuan transfer balik.');
      const transferId = randomUUID();
      await sql`INSERT INTO sales_return_refund_transfers(id,company_id,sales_return_id,status,return_value,
          offset_amount,refund_amount,requested_by,requested_at,restocking_fee,restock_sellable_pct,
          restock_damaged_pct,pickup_fee)
        VALUES(${transferId},${actor.companyId},${id}::uuid,'REQUESTED',${ret.return_value}::numeric,
          ${split.offset}::numeric,${split.refund}::numeric,${actor.userId},clock_timestamp(),
          ${restock.fee}::numeric,${restock.sellable_pct}::numeric,${restock.damaged_pct}::numeric,
          ${ret.pickup_fee}::numeric)`.execute(trx);
      const row = await this.row(trx, actor.companyId, transferId);
      const approval = await this.requests.createWithinTransaction(
        trx,
        actor,
        `sales-return-refund:${transferId}`,
        {
          subjectType: REFUND_SUBJECT,
          subjectId: transferId,
          actionCode: REFUND_ACTION,
          proposedPayload: await this.canonical(trx, row),
          payloadSchemaVersion: 1,
          expectedSubjectVersion: 1,
        },
      );
      await sql`UPDATE sales_return_refund_transfers SET approval_request_id=${approval.id}::uuid
        WHERE company_id=${actor.companyId} AND id=${transferId}::uuid`.execute(trx);
      const result = {
        id: transferId,
        sales_return_id: id,
        document_no: ret.document_no,
        status: 'REQUESTED' as const,
        offset_amount: split.offset,
        refund_amount: split.refund,
        approval: { id: approval.id, document_no: approval.document_no, status: approval.status },
      };
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.return.refund_transfer.requested',
        entityType: 'sales_return',
        entityId: id,
        requestId: actor.requestId,
        branchId: ret.branch_id,
        before: null,
        after: record(result),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_return',
        aggregateId: id,
        eventType: 'sales.return.refund_transfer.requested',
        requestId: actor.requestId,
        payload: record(result),
      });
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 201,
        responseJson: json(result),
        resourceType: 'sales_return',
        resourceId: id,
      });
      return json(result);
    });
  }

  /** RFD-01 step 2 (F0-B activation): the request becomes APPROVED; nothing moves yet. */
  async activate(trx: Trx, actor: ActorContext, transferId: string) {
    const row = await this.row(trx, actor.companyId, transferId, true);
    if (row.status !== 'REQUESTED') throw conflict('Pengajuan transfer balik ini sudah selesai.');
    await sql`UPDATE sales_return_refund_transfers SET status='APPROVED',version_no=version_no+1
      WHERE company_id=${actor.companyId} AND id=${transferId}::uuid`.execute(trx);
    return {
      id: transferId,
      sales_return_id: row.sales_return_id,
      document_no: row.document_no,
      status: 'APPROVED',
      refund_amount: row.refund_amount,
    };
  }

  /** Lock order as RET-06: invoice, return, then the transfer request. */
  async lock(trx: Trx, companyId: string, transferId: string) {
    const row = await this.row(trx, companyId, transferId);
    await this.returns.lock(trx, companyId, row.sales_return_id);
    await this.row(trx, companyId, transferId, true);
  }

  /** RFD-01 step 3: the Owner/Finance records the transfer back; the return is settled. */
  async pay(actor: ActorContext, key: string, rawId: string, raw: unknown) {
    const id = uuid.parse(rawId),
      input = payInput.parse(raw);
    z.string().min(1).max(128).parse(key);
    return this.transaction(async (trx) => {
      if (!(await this.access.hasPermission(actor, REFUND_ACTION, trx)))
        throw new AppError(403, 'FORBIDDEN', 'Izin mencatat transfer balik diperlukan.');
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
      await this.returns.lock(trx, actor.companyId, id);
      const ret = await this.returns.row(trx, actor.companyId, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'return.sales.refund_transfer.pay',
        key,
        requestHash: this.idempotency.requestHash({ id, input, actor: actor.userId }),
      });
      if (claim.replay) return claim.responseJson;
      if (ret.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Retur sudah berubah; muat ulang.');
      if (ret.status !== 'RECEIVED') throw conflict('Retur ini tidak menunggu transfer balik.');
      const live = await this.live(trx, actor.companyId, id);
      if (!live || live.status !== 'APPROVED' || live.approval_status !== 'APPROVED')
        throw conflict('Transfer balik harus disetujui Pemeriksa dulu.');
      const transfer = await this.row(trx, actor.companyId, live.id, true);
      // OWNER-DIRECT-01: the Owner may both request and pay; anyone else needs a second person.
      if (
        transfer.requested_by === actor.userId &&
        !(await this.access.hasPermission(actor, OWNER_DIRECT_PERMISSION, trx))
      )
        throw new AppError(
          403,
          'FORBIDDEN',
          'Transfer balik dicatat oleh Pemilik/Keuangan, bukan oleh yang mengajukan.',
        );
      const bank = (
        await sql<{ id: string; name: string }>`SELECT id,name FROM banks
          WHERE company_id=${actor.companyId} AND id=${input.bank_id}::uuid AND active
            AND deleted_at IS NULL AND (branch_id IS NULL OR branch_id=${ret.branch_id}::uuid)
          FOR SHARE`.execute(trx)
      ).rows[0];
      if (!bank)
        throw AppError.validation('bank_id', 'BANK_UNKNOWN', 'Rekening toko tidak ditemukan.');
      const invoice = await this.settlements.invoice(
        trx,
        actor.companyId,
        ret.sales_invoice_id,
        true,
      );
      const owed = invoice.balance ?? '0.00';
      if (
        scaled(owed, 2) !== scaled(invoice.remaining, 2) ||
        scaled(invoice.paid, 2) + scaled(invoice.remaining, 2) !==
          scaled(invoice.original_amount, 2)
      )
        throw new AppError(
          503,
          'SERVICE_UNAVAILABLE',
          'Catatan piutang faktur ini tidak cocok; hubungi admin.',
        );
      if (!['POSTED', 'LOCKED'].includes(invoice.status))
        throw conflict('Faktur retur ini sudah dibatalkan.');
      // FEE-01: recompute the fee with the rates fixed on the request.
      const restock = await restockingFee(trx, actor.companyId, id, {
        sellable_pct: transfer.restock_sellable_pct,
        damaged_pct: transfer.restock_damaged_pct,
      });
      const credit = creditValue(ret.return_value, restock.fee, ret.pickup_fee);
      const split = splitSettlement(credit, owed);
      if (
        restock.fee !== transfer.restocking_fee ||
        split.offset !== transfer.offset_amount ||
        split.refund !== transfer.refund_amount
      )
        throw conflict(
          'Sisa utang faktur berubah sejak transfer balik disetujui; minta kasir mengajukan ulang.',
        );
      const at = (
        await sql<{ at: Date }>`SELECT clock_timestamp() AS "at"`.execute(trx)
      ).rows[0]!.at.toISOString();
      const settlementId = randomUUID(),
        receivablePostingId = randomUUID();
      await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},1,${at}::timestamptz,${actor.userId},
          ${invoice.customer_id}::uuid,${invoice.id}::uuid,'RETURN_CREDIT',-${credit}::numeric,
          'sales_return_settlement',${settlementId}::uuid)`.execute(trx);
      await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,sales_invoice_id,entry_type,amount_delta,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},2,${at}::timestamptz,${actor.userId},
          ${invoice.customer_id}::uuid,${invoice.id}::uuid,'RETURN_REFUND',${split.refund}::numeric,
          'sales_return_settlement',${settlementId}::uuid)`.execute(trx);
      if (scaled(split.offset, 2) > 0n) {
        const paid = formatted(scaled(invoice.paid, 2) + scaled(split.offset, 2), 2),
          remaining = formatted(scaled(invoice.remaining, 2) - scaled(split.offset, 2), 2);
        await sql`UPDATE sales_invoices SET paid_amount_cache=${paid}::numeric,
            remaining_amount_cache=${remaining}::numeric,
            payment_status=${remaining === '0.00' ? 'PAID' : 'PARTIAL'},updated_at=${at}::timestamptz,
            updated_by=${actor.userId},version_no=version_no+1
          WHERE company_id=${actor.companyId} AND id=${invoice.id}::uuid`.execute(trx);
      }
      await sql`INSERT INTO sales_return_settlements(id,company_id,sales_return_id,sales_invoice_id,return_value,
          offset_amount,refund_amount,invoice_balance_before,receivable_posting_id,cash_session_id,cash_posting_id,
          refund_method,refund_transfer_id,return_version_before,return_version_after,actor_id,settled_at,
          restocking_fee,restock_sellable_pct,restock_damaged_pct,pickup_fee)
        VALUES(${settlementId},${actor.companyId},${id}::uuid,${invoice.id}::uuid,${ret.return_value}::numeric,
          ${split.offset}::numeric,${split.refund}::numeric,${owed}::numeric,${receivablePostingId}::uuid,
          NULL,NULL,'TRANSFER',${transfer.id}::uuid,${ret.version_no},${ret.version_no + 1},
          ${actor.userId},${at}::timestamptz,${restock.fee}::numeric,${restock.sellable_pct}::numeric,
          ${restock.damaged_pct}::numeric,${ret.pickup_fee}::numeric)`.execute(trx);
      await sql`UPDATE sales_return_refund_transfers SET status='PAID',version_no=version_no+1,
          bank_id=${bank.id}::uuid,reference_no=${input.reference_no},paid_by=${actor.userId},
          paid_at=${at}::timestamptz
        WHERE company_id=${actor.companyId} AND id=${transfer.id}::uuid`.execute(trx);
      await sql`UPDATE sales_returns SET status='SETTLED',version_no=version_no+1,updated_at=now(),
          updated_by=${actor.userId} WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(
        trx,
      );
      const result = {
        id,
        document_no: ret.document_no,
        status: 'SETTLED' as const,
        version_no: ret.version_no + 1,
        settlement_id: settlementId,
        invoice_no: invoice.document_no,
        return_value: ret.return_value,
        offset_amount: split.offset,
        refund_amount: split.refund,
        refund_method: 'TRANSFER' as const,
        bank: bank.name,
        reference_no: input.reference_no,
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
        branchId: ret.branch_id,
        before: record({ status: ret.status, version_no: ret.version_no }),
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

  /** Short Indonesian summary for the Pemeriksa. */
  async describe(trx: Trx, row: RefundTransferRow): Promise<JsonValue> {
    const c = (await this.canonical(trx, row)) as { invoice_no: string };
    return json({
      ringkasan: `Transfer balik retur ${row.document_no} (faktur ${c.invoice_no}): kembalikan Rp ${row.refund_amount} lewat transfer${scaled(row.offset_amount, 2) > 0n ? `, setelah memotong utang Rp ${row.offset_amount}` : ''}.`,
      retur: row.document_no,
      faktur: c.invoice_no,
      nilai_retur: row.return_value,
      potong_utang: row.offset_amount,
      transfer_balik: row.refund_amount,
      jika_disetujui:
        'Pemilik/Keuangan mentransfer uangnya dan mencatat nomor referensi; baru setelah itu retur selesai.',
    });
  }
}

export { SALES_RETURN_SETTLE };
