import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { InventoryPostingService } from '../inventory/inventory-posting.service.js';
import { DocumentNumberService } from '../purchasing/document-number.service.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { parseSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesPost } from './sales-confirm-authority.js';
import { allocateSalesNumber } from './sales-live-numbering.js';
import { SalesCreditService } from './sales-credit.service.js';

// SIP-A (CMD-03 / SAL-07, Lock API "Post sales pickup"). Owner decision
// 00-governance/SALES_INVOICE_POSTING_OWNER_DECISION_2026-11-14.md.
// One read-committed transaction (the receivable writer requires it): invoice + lines,
// SALE_ISSUE stock out at weighted-average cost (SIP-04), one INVOICE receivable origin,
// posting witness, order POSTED, audit + outbox, idempotency. Cash is collected afterwards
// by CMD-04 against this invoice; credit, delivery and payment-at-post are out of scope.

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const salesPostInput = z
  .object({ expected_version: z.number().int().positive().max(2147483646) })
  .strict();

type Header = {
  id: string;
  branch_id: string;
  document_no: string;
  status: string;
  version_no: number;
  customer_id: string | null;
  fulfillment_type: string;
  settlement_intent: string | null;
  payment_status: string;
  fee_total: string;
  grand_total: string;
  currency_code: string;
};
type Line = {
  id: string;
  line_no: number;
  sku_id: string;
  stock_location_id: string;
  qty_base: string;
  selling_price: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
  description: string;
};
type Cost = { reference_line_id: string; unit_cost: string | null; value_delta: string | null };

const conflict = (message: string, retryable = false) =>
  new AppError(409, 'STATE_CONFLICT', message, retryable);
const unavailable = (message: string) => new AppError(409, 'DEPENDENCY_UNAVAILABLE', message);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const record = (value: object) => JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;

// DEMO numbering on the synthetic runtime; LIVE uses the approved activation prefix
// {INVOICE_PREFIX}/{KODE_CABANG}/{YYYYMM}/{0001} per branch (SIP-03, SIP-05).
export const salesInvoiceDemoFormat = {
  sequenceScope: 'COMPANY',
  template: 'DEMO-INV-{SEQ}',
  period: 'NONE',
  minimumDigits: 6,
} as const;

@Injectable()
export class SalesPostService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Inject(InventoryPostingService) readonly inventory: InventoryPostingService,
    @Inject(DocumentNumberService) readonly numbers: DocumentNumberService,
    @Optional() @Inject(SalesCreditService) readonly credit?: SalesCreditService,
  ) {}

  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('read committed').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (attempt < 2 && e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq')
          continue;
        if (e.code === '40001' || e.code === '40P01' || e.code === '55P03')
          throw conflict('Pesanan sedang diproses bersamaan; muat ulang lalu coba lagi.', true);
        throw error;
      }
    }
  }

  async post(
    actor: ActorContext,
    key: string,
    rawId: string,
    raw: unknown,
    rawContext: SalesPosContext,
  ) {
    const id = uuid.parse(rawId),
      input = salesPostInput.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      await authorizeSalesPost(trx, actor, this.access, this.runtime, context, id);
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.order.post',
        key,
        requestHash: this.idempotency.requestHash({
          id,
          input,
          context,
          actor: actor.userId,
          session: actor.sessionId,
          epoch: actor.securityEpoch,
        }),
      });
      if (claim.replay) {
        if (claim.resourceId !== id)
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Kunci terikat pada pesanan lain.');
        return claim.responseJson;
      }
      const order = (
        await sql<Header>`SELECT id,branch_id,document_no,status,version_no,customer_id,fulfillment_type,
          settlement_intent,payment_status,fee_total::text,grand_total::text,currency_code
          FROM sales_orders WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx)
      ).rows[0]!;
      if (order.version_no !== input.expected_version)
        throw new AppError(409, 'VERSION_CONFLICT', 'Versi pesanan berubah; muat ulang.');
      if (!['CONFIRMED', 'APPROVED'].includes(order.status))
        throw conflict('Hanya pesanan terkonfirmasi atau disetujui yang dapat diposting.');
      // DLV-02a: a delivery sale is invoiced now; its stock stays reserved until dispatch.
      if (order.fulfillment_type !== 'PICKUP' && order.fulfillment_type !== 'DELIVERY')
        throw unavailable('Cara penyerahan pesanan tidak tersedia.');
      const delivery = order.fulfillment_type === 'DELIVERY';
      if (order.settlement_intent !== 'CASH' && order.settlement_intent !== 'CREDIT')
        throw unavailable('Cara pelunasan pesanan tidak tersedia.');
      if (order.settlement_intent === 'CREDIT' && !this.credit)
        throw unavailable('Layanan kredit pelanggan belum tersedia.');
      if (order.customer_id === null)
        throw AppError.validation(
          'customer_id',
          'CUSTOMER_REQUIRED',
          "Pilih pelanggan; gunakan pelanggan 'Umum' untuk pembeli tanpa nama.",
        );
      // DLV-02: the delivery fee (DELIVERY only) is already in grand_total and the invoice amount.
      if (
        order.payment_status !== 'NOT_STARTED' ||
        (order.fee_total !== '0.00' && order.fulfillment_type !== 'DELIVERY') ||
        order.currency_code !== 'IDR'
      )
        throw unavailable('Pesanan dengan pembayaran/biaya tambahan belum dapat diposting.');
      if (scaled(order.grand_total, 2) <= 0n)
        throw conflict('Pesanan dengan total nol tidak dapat diposting.');
      // CONFIRMED carries a confirmation witness; APPROVED (price below minimum) carries the
      // independent checker's APPROVE outcome. Either must bind the current order version.
      const confirmations = (
        order.status === 'CONFIRMED'
          ? await sql`SELECT id FROM sales_order_confirmations WHERE company_id=${actor.companyId}
              AND sales_order_id=${id}::uuid AND order_version_after=${order.version_no}`.execute(
              trx,
            )
          : await sql`SELECT id FROM sales_order_approval_outcomes WHERE company_id=${actor.companyId}
              AND sales_order_id=${id}::uuid AND resolution='APPROVE'
              AND order_version_after=${order.version_no}`.execute(trx)
      ).rows;
      if (confirmations.length !== 1)
        throw conflict('Bukti konfirmasi untuk versi pesanan ini tidak tersedia.');
      // CRD-01b: credit limit and overdue policy re-checked now, under the profile lock (BR-03.09/10).
      const credit =
        order.settlement_intent === 'CREDIT'
          ? await this.credit!.postGate(trx, actor.companyId, {
              id,
              document_no: order.document_no,
              status: order.status,
              version_no: order.version_no,
              branch_id: order.branch_id,
              counter_id: null,
              customer_id: order.customer_id,
              fulfillment_type: order.fulfillment_type,
              settlement_intent: order.settlement_intent,
              grand_total: order.grand_total,
            })
          : null;

      const lines = (
        await sql<Line>`SELECT l.id,l.line_no,l.sku_id,l.stock_location_id,l.qty_base::text,
          l.selling_price::text,l.discount_amount::text,l.tax_amount::text,l.line_total::text,
          left(p.name || ' (' || s.sku || ')',240) description
          FROM sales_order_items l
          JOIN product_skus s ON s.company_id=l.company_id AND s.id=l.sku_id
          JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
          WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${id}::uuid
          ORDER BY l.line_no FOR SHARE OF l`.execute(trx)
      ).rows;
      if (!lines.length) throw conflict('Pesanan tanpa baris tidak dapat diposting.');
      if (delivery) {
        // BR-09.03: each line must still hold its full, unconsumed reservation from confirm.
        const held = (
          await sql<{
            sales_order_item_id: string;
          }>`SELECT r.sales_order_item_id FROM stock_reservations r
            JOIN sales_order_items i ON i.company_id=r.company_id AND i.id=r.sales_order_item_id
            WHERE r.company_id=${actor.companyId} AND r.sales_order_id=${id}::uuid AND r.status='ACTIVE'
              AND r.quantity_consumed_base=0 AND r.quantity_reserved_base=i.qty_base
              AND r.sku_id=i.sku_id AND r.stock_location_id=i.stock_location_id
            FOR SHARE OF r`.execute(trx)
        ).rows;
        const extra = (
          await sql`SELECT id FROM stock_reservations WHERE company_id=${actor.companyId}
            AND sales_order_id=${id}::uuid AND (status<>'ACTIVE' OR quantity_consumed_base<>0)`.execute(
            trx,
          )
        ).rows;
        if (
          extra.length ||
          held.length !== lines.length ||
          new Set(held.map((r) => r.sales_order_item_id)).size !== lines.length
        )
          throw conflict('Reservasi stok pesanan antar tidak utuh; muat ulang pesanan.');
      }

      // BR-05.06: a credit invoice is due the profile's term after the invoice (business) date.
      const at = (
        await sql<{ at: Date; day: string; due: string }>`SELECT clock_timestamp() AS "at",
          to_char(clock_timestamp() AT TIME ZONE 'Asia/Jakarta','YYYY-MM-DD') AS "day",
          to_char((clock_timestamp() AT TIME ZONE 'Asia/Jakarta')::date
            + ${credit?.profile.payment_term_days ?? 0}::int,'YYYY-MM-DD') AS "due"`.execute(trx)
      ).rows[0]!;
      const postedAt = at.at.toISOString();
      const invoiceId = randomUUID();
      const mode = await this.runtime.mode(trx, actor.companyId);
      const invoiceNo = await allocateSalesNumber(
        trx,
        actor,
        this.numbers,
        mode,
        order.branch_id,
        'SALES_INVOICE',
        invoiceId,
        salesInvoiceDemoFormat,
      );
      // Cash pickup: due on the invoice date; credit: invoice date + term (BR-05.06).
      await sql`INSERT INTO sales_invoices(id,company_id,branch_id,document_no,status,created_by,updated_by,
          sales_order_id,customer_id,invoice_date,due_date,original_amount,paid_amount_cache,
          remaining_amount_cache,payment_status)
        VALUES(${invoiceId},${actor.companyId},${order.branch_id},${invoiceNo},'DRAFT',${actor.userId},
          ${actor.userId},${id}::uuid,${order.customer_id}::uuid,${at.day}::date,${at.due}::date,
          ${order.grand_total}::numeric,0,${order.grand_total}::numeric,'UNPAID')`.execute(trx);
      for (const line of lines)
        await sql`INSERT INTO sales_invoice_items(id,company_id,line_no,sales_invoice_id,sales_order_item_id,
            description,qty_base,unit_price,discount_amount,tax_amount,line_total)
          VALUES(${randomUUID()},${actor.companyId},${line.line_no},${invoiceId},${line.id}::uuid,
            ${line.description},${line.qty_base}::numeric,${line.selling_price}::numeric,
            ${line.discount_amount}::numeric,${line.tax_amount}::numeric,${line.line_total}::numeric)`.execute(
          trx,
        );

      // Pickup: stock leaves now at weighted-average cost (the engine rejects negative
      // availability). Delivery: nothing leaves until dispatch, so there is no cost yet.
      let stock: { posting_id: string } | null = null;
      let costs: Cost[] = [];
      if (!delivery) {
        stock = await this.inventory.postBatchWithinTransaction(
          trx,
          actor,
          `sales.order.post:${invoiceId}`,
          lines.map((line) => ({
            posting_type: 'SALE_ISSUE' as const,
            movement_type: 'SALE_ISSUE' as const,
            stock_location_id: line.stock_location_id,
            sku_id: line.sku_id,
            quantity: line.qty_base,
            occurred_at: postedAt,
            reference_type: 'SALES_INVOICE',
            reference_id: invoiceId,
            reference_line_id: line.id,
            correlation_id: id,
          })),
        );
        costs = (
          await sql<Cost>`SELECT reference_line_id,unit_cost::text,value_delta::text FROM inventory_ledger
            WHERE company_id=${actor.companyId} AND inventory_posting_id=${stock.posting_id}::uuid
            ORDER BY sequence_no`.execute(trx)
        ).rows;
      }
      const cogs =
        !delivery && costs.every((c) => c.value_delta !== null)
          ? formatted(
              costs.reduce((sum, c) => sum - scaled(c.value_delta!, 2), 0n),
              2,
            )
          : null;

      const receivablePostingId = randomUUID();
      await sql`INSERT INTO receivable_ledger(id,company_id,posting_id,sequence_no,occurred_at,created_by,
          customer_id,sales_invoice_id,entry_type,amount_delta,due_date,reference_type,reference_id)
        VALUES(${randomUUID()},${actor.companyId},${receivablePostingId},1,${postedAt}::timestamptz,
          ${actor.userId},${order.customer_id}::uuid,${invoiceId},'INVOICE',${order.grand_total}::numeric,
          ${at.due}::date,'sales_invoice',${invoiceId})`.execute(trx);
      await sql`UPDATE sales_invoices SET status='POSTED',posted_at=${postedAt}::timestamptz,
          posted_by=${actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${invoiceId}`.execute(trx);

      const receipt = {
        id,
        document_no: order.document_no,
        status: 'POSTED' as const,
        version_no: order.version_no + 1,
        posted_at: postedAt,
        grand_total: order.grand_total,
        settlement_intent: order.settlement_intent,
        invoice: {
          id: invoiceId,
          document_no: invoiceNo,
          status: 'POSTED' as const,
          invoice_date: at.day,
          due_date: at.due,
          original_amount: order.grand_total,
          remaining_amount: order.grand_total,
          payment_status: 'UNPAID' as const,
        },
        inventory_posting_id: stock?.posting_id ?? null,
        cost_of_goods_sold: cogs,
        fulfillment_type: order.fulfillment_type,
      };
      const snapshot = {
        context,
        actor: { user_id: actor.userId, session_id: actor.sessionId },
        order_version: order.version_no,
        invoice_id: invoiceId,
        invoice_no: invoiceNo,
        lines: lines.map((line) => ({
          ...line,
          cost: costs.find((c) => c.reference_line_id === line.id) ?? null,
        })),
        receivable_posting_id: receivablePostingId,
        cost_of_goods_sold: cogs,
        ...(credit
          ? {
              credit: {
                profile_id: credit.profile.id,
                profile_version: credit.profile.version_no,
                credit_limit: credit.profile.credit_limit,
                payment_term_days: credit.profile.payment_term_days,
                exposure_before: credit.exposure.outstanding,
                overdue_invoices: credit.exposure.overdue_invoices,
                override_id: credit.override?.id ?? null,
              },
            }
          : {}),
      };
      const snapshotHash = this.idempotency.requestHash(snapshot);
      await sql`INSERT INTO sales_order_postings(id,company_id,sales_order_id,sales_invoice_id,
          order_version_before,order_version_after,inventory_posting_id,receivable_posting_id,
          actor_id,actor_session_id,posted_at,snapshot_json,snapshot_hash)
        VALUES(${randomUUID()},${actor.companyId},${id}::uuid,${invoiceId},${order.version_no},
          ${receipt.version_no},${stock?.posting_id ?? null}::uuid,${receivablePostingId},${actor.userId},
          ${actor.sessionId},${postedAt}::timestamptz,${JSON.stringify(snapshot)}::jsonb,${snapshotHash})`.execute(
        trx,
      );
      if (credit)
        await this.credit!.recordPosting(trx, actor, {
          gate: credit,
          orderId: id,
          invoiceId,
          customerId: order.customer_id,
          grandTotal: order.grand_total,
          invoiceDate: at.day,
          dueDate: at.due,
          postedAt,
        });
      const updated =
        await sql`UPDATE sales_orders SET status='POSTED',version_no=${receipt.version_no},
          posted_at=${postedAt}::timestamptz,posted_by=${actor.userId},updated_at=now(),updated_by=${actor.userId}
        WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${order.version_no}`.execute(
          trx,
        );
      if (updated.numAffectedRows !== 1n)
        throw conflict('Versi pesanan berubah; muat ulang.', true);

      for (const [action, entityType, entityId, before] of [
        [
          'sales.order.posted',
          'sales_order',
          id,
          { status: order.status, version_no: order.version_no },
        ],
        ['sales.invoice.posted', 'sales_invoice', invoiceId, null],
      ] as const) {
        await this.audit.append(trx, {
          companyId: actor.companyId,
          actorUserId: actor.userId,
          actorType: 'USER',
          action,
          entityType,
          entityId,
          requestId: actor.requestId,
          branchId: order.branch_id,
          ...(before ? { before: json(before) } : {}),
          after: json({ receipt, snapshot_hash: snapshotHash }),
        });
        await this.outbox.append(trx, {
          companyId: actor.companyId,
          aggregateType: entityType,
          aggregateId: entityId,
          eventType: action,
          requestId: actor.requestId,
          payload: record(receipt),
        });
      }
      await this.idempotency.complete(trx, {
        id: claim.id,
        actorId: actor.userId,
        responseCode: 200,
        responseJson: json(receipt),
        resourceType: 'sales_order',
        resourceId: id,
      });
      return json(receipt);
    });
  }
}
