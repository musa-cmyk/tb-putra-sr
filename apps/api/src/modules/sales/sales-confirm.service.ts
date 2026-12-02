import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema, JsonValue } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  PricingResolverService,
  type ConfiguredPriceSnapshot,
} from '../pricing/pricing-resolver.service.js';
import { AuditService } from '../audit/audit.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';
import { parseSalesPosContext, type SalesPosContext } from './sales-draft-authority.js';
import { authorizeSalesConfirm, readSalesConfirmGrant } from './sales-confirm-authority.js';
import { calculateSalesDraft } from './sales-draft-calculation.js';
import { exactProduct, formatted, scaled } from '../purchasing/purchasing-quantity.js';
import { SalesManualConfirmAdapter } from './sales-manual-confirm.adapter.js';
import { authorizeSalesManualPosOperation } from './sales-manual-pos-authority.js';
import { readSalesCustomerBinding } from './sales-customer-context.js';
import {
  SalesStockReservationService,
  acquireSalesStockLocks,
} from './sales-stock-reservation.service.js';

import { SalesOrderApprovalService } from './sales-order-approval.service.js';
import { SalesCreditService } from './sales-credit.service.js';

type Trx = Transaction<DatabaseSchema>;
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const salesConfirmInput = z
  .object({
    manual_proposal_id: uuid.optional(),
    expected_version: z.number().int().positive().max(2147483646),
    // Timing selalu diverifikasi terhadap konfigurasi canonical, bukan dipilih oleh caller.
    reservation_policy: z.string().min(1).max(64).optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict();
type Header = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  customer_id: string | null;
  fulfillment_type: string;
  settlement_intent: 'CASH' | 'CREDIT' | null;
  payment_status: string;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  fee_total: string;
  rounding_adjustment: string;
  grand_total: string;
  currency_code: string;
};
type Line = {
  id: string;
  line_no: number;
  sku_id: string;
  unit_id: string;
  stock_location_id: string;
  qty: string;
  qty_base: string;
  conversion_to_base: string;
  selling_price: string;
  list_price: string;
  minimum_price_snapshot: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
};
type Unit = { id: string; version_no: number; revision_no: number; conversion_to_base: string };
type Lineage = { id: string; lineage: { unit: Unit; quote: ConfiguredPriceSnapshot } };
const unavailable = (message: string) => new AppError(409, 'DEPENDENCY_UNAVAILABLE', message);
const changed = (message: string) => new AppError(409, 'VERSION_CONFLICT', message);
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;
const priceBinding = (p: ConfiguredPriceSnapshot) => ({
  source: p.source,
  context: p.context,
  approval: p.approval,
  tier: p.tier,
  selling_price: p.selling_price,
  minimum_price: p.minimum_price,
  effective_from: p.effective_from,
  effective_to: p.effective_to,
  customer_binding: p.customer_binding ?? null,
});

@Injectable()
export class SalesConfirmService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(PricingResolverService) readonly pricing: PricingResolverService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime,
    @Inject(AuditService) readonly audit: AuditService,
    @Inject(OutboxService) readonly outbox: OutboxService,
    @Inject(IdempotencyService) readonly idempotency: IdempotencyService,
    @Optional() @Inject(SalesManualConfirmAdapter) readonly manual?: SalesManualConfirmAdapter,
    @Optional()
    @Inject(SalesStockReservationService)
    readonly reservations?: SalesStockReservationService,
    @Optional() @Inject(SalesOrderApprovalService) readonly approvals?: SalesOrderApprovalService,
    @Optional() @Inject(SalesCreditService) readonly credit?: SalesCreditService,
  ) {}
  private async transaction<T>(work: (trx: Trx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.db.transaction().setIsolationLevel('serializable').execute(work);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (
          attempt < 2 &&
          (e.code === '40001' ||
            e.code === '40P01' ||
            (e.code === '23505' && e.constraint === 'idempotency_keys_scope_key_uq'))
        )
          continue;
        if (e.code === '40001' || e.code === '40P01')
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Sumber berubah bersamaan; muat ulang order.',
            true,
          );
        throw error;
      }
    }
  }
  async confirm(
    actor: ActorContext,
    key: string,
    rawId: string,
    raw: unknown,
    rawContext: SalesPosContext,
  ) {
    const id = uuid.parse(rawId),
      input = salesConfirmInput.parse(raw),
      context = parseSalesPosContext(rawContext);
    return this.transaction(async (trx) => {
      const grant = await authorizeSalesConfirm(
        trx,
        actor,
        this.pricing.pricing.access,
        this.runtime,
        context,
        id,
      );
      const claim = await this.idempotency.claim(trx, {
        companyId: actor.companyId,
        actorId: actor.userId,
        scope: 'sales.order.confirm',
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
          throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Receipt terikat pada order berbeda.');
        const manualReceipt = (
          await sql`SELECT id FROM sales_order_confirmations WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid AND jsonb_typeof(snapshot_json->'manual_price')='object'`.execute(
            trx,
          )
        ).rows;
        if (manualReceipt.length || input.manual_proposal_id)
          await authorizeSalesManualPosOperation(
            trx,
            actor,
            this.pricing.pricing.access,
            this.runtime,
            context,
            'PRICE_OVERRIDE',
          );
        return claim.responseJson;
      }
      const order = (
        await sql<Header>`SELECT id,document_no,status,version_no,customer_id,fulfillment_type,settlement_intent,payment_status,
        subtotal,discount_total,tax_total,fee_total,rounding_adjustment,grand_total,currency_code FROM sales_orders
        WHERE company_id=${actor.companyId} AND id=${id}::uuid`.execute(trx)
      ).rows[0]!;
      if (order.version_no !== input.expected_version)
        throw changed('Versi order berubah; muat ulang sebelum konfirmasi.');
      if (!['DRAFT', 'RETURNED'].includes(order.status))
        throw new AppError(409, 'STATE_CONFLICT', 'Status order tidak dapat dikonfirmasi.');
      if (order.settlement_intent === null)
        throw AppError.validation(
          'settlement_intent',
          'REQUIRED',
          'Pilih dan simpan cara pelunasan pesanan sebelum konfirmasi.',
        );
      // CRD-01b: a credit sale (pickup or delivery, DLV-02a) needs a customer allowed credit (BR-05.05); the limit and overdue
      // policy are checked again at POST under the profile lock.
      let credit: Awaited<ReturnType<SalesCreditService['confirmBinding']>> | null = null;
      if (order.settlement_intent === 'CREDIT') {
        if (order.customer_id === null)
          throw AppError.validation(
            'customer_id',
            'IDENTIFIED_CUSTOMER_REQUIRED',
            'Pesanan kredit memerlukan pelanggan teridentifikasi.',
          );
        if (!this.credit) throw unavailable('Layanan kredit pelanggan belum tersedia.');
        if (input.manual_proposal_id)
          throw unavailable('Penjualan kredit dengan harga khusus belum tersedia.');
        credit = await this.credit.confirmBinding(trx, actor.companyId, order.customer_id);
      } else if (order.settlement_intent !== 'CASH')
        throw unavailable('Cara pelunasan tersimpan tidak tersedia.');
      const customerBinding = await readSalesCustomerBinding(
        trx,
        actor.companyId,
        readSalesConfirmGrant(grant, trx).customerId,
      );
      if (
        input.reservation_policy !== undefined &&
        (input.reservation_policy !== 'ON_CONFIRM' || order.fulfillment_type !== 'DELIVERY')
      )
        throw unavailable('Timing reservasi tidak sesuai dengan konfigurasi delivery ON_CONFIRM.');
      if (
        !['PICKUP', 'DELIVERY'].includes(order.fulfillment_type) ||
        (order.fulfillment_type === 'DELIVERY' && !this.reservations)
      )
        throw unavailable('Layanan reservasi delivery canonical belum tersedia.');
      // DLV-02: a delivery fee is allowed only on a DELIVERY sale (and is recomputed below).
      if (
        order.payment_status !== 'NOT_STARTED' ||
        (order.fee_total !== '0.00' && order.fulfillment_type !== 'DELIVERY') ||
        order.currency_code !== 'IDR'
      )
        throw unavailable('Bagian ini hanya pesanan tanpa pembayaran; ongkir hanya untuk antar.');
      if (
        !this.manual &&
        (
          await sql`SELECT id FROM sales_manual_price_applications WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid
          UNION ALL SELECT id FROM sales_manual_price_proposals WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid AND order_version=${order.version_no}`.execute(
            trx,
          )
        ).rows.length
      )
        throw unavailable(
          'Order dengan pengajuan atau penerapan harga manual belum dapat dikonfirmasi pada tahap ini.',
        );
      if (input.manual_proposal_id) {
        if (!this.approvals) throw unavailable('Adapter persetujuan pesanan belum tersedia.');
        const receipt = await this.approvals.submit(
          trx,
          actor,
          id,
          input.manual_proposal_id,
          context,
          grant,
        );
        await this.idempotency.complete(trx, {
          id: claim.id,
          actorId: actor.userId,
          responseCode: 200,
          responseJson: receipt,
          resourceType: 'sales_order',
          resourceId: id,
        });
        return receipt;
      }
      const manual = await this.manual?.evaluate(grant, trx);
      if (!manual && order.discount_total !== '0.00')
        throw unavailable(
          'Diskon tidak mempunyai penerapan harga manual yang sah pada versi order ini.',
        );
      const mode = await this.runtime.mode(trx, actor.companyId);
      const marker = (
        await sql`SELECT id FROM audit_logs WHERE company_id=${actor.companyId} AND entity_id=${id}::uuid AND action='sales.order.created' AND after_json->>'draft_profile'=${mode.profile}`.execute(
          trx,
        )
      ).rows;
      const history = (
        await sql<{
          after_json: { lines: Lineage[]; receipt: { version_no: number } };
        }>`SELECT after_json FROM audit_logs
        WHERE company_id=${actor.companyId} AND entity_id=${id}::uuid AND action IN ('sales.order.created','sales.order.updated')
        AND (after_json->'receipt'->>'version_no')::integer=${manual?.source_order_version ?? order.version_no} ORDER BY created_at DESC,id DESC`.execute(
          trx,
        )
      ).rows;
      if (marker.length !== 1 || history.length !== 1)
        throw unavailable(
          'Lineage writer untuk versi order ini tidak tersedia atau tidak tunggal.',
        );
      const lines = (
        await sql<Line>`SELECT id,line_no,sku_id,unit_id,stock_location_id,qty,qty_base,conversion_to_base,selling_price,list_price,
        minimum_price_snapshot,discount_amount,tax_amount,line_total FROM sales_order_items WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid ORDER BY line_no FOR SHARE`.execute(
          trx,
        )
      ).rows;
      const skus = [...new Set(lines.map((l) => l.sku_id))].sort();
      await sql`SELECT l.id FROM price_lists l WHERE l.company_id=${actor.companyId} AND EXISTS(SELECT 1 FROM price_list_items i
        WHERE i.company_id=l.company_id AND i.price_list_id=l.id AND i.sku_id IN (${sql.join(skus)})) ORDER BY l.id FOR SHARE`.execute(
        trx,
      );
      await sql`SELECT id FROM price_list_items WHERE company_id=${actor.companyId} AND sku_id IN (${sql.join(skus)}) ORDER BY id FOR SHARE`.execute(
        trx,
      );
      const totals = manual?.snapshot.totals ?? calculateSalesDraft(lines, mode, order.fee_total),
        snapshots = [];
      for (const [index, line] of lines.entries()) {
        const valid = (
          await sql`SELECT sl.id FROM stock_locations sl JOIN warehouses w ON w.company_id=sl.company_id AND w.id=sl.warehouse_id
          WHERE sl.company_id=${actor.companyId} AND sl.id=${line.stock_location_id}::uuid AND sl.warehouse_id=${context.warehouse_id}::uuid
          AND sl.branch_id=${context.branch_id}::uuid AND sl.location_type='WAREHOUSE' AND sl.active AND sl.deleted_at IS NULL AND sl.sellable
          AND w.active AND w.deleted_at IS NULL FOR SHARE OF sl,w`.execute(trx)
        ).rows;
        if (!valid.length)
          throw new AppError(
            409,
            'STATE_CONFLICT',
            'Lokasi sumber penjualan tidak aktif atau tidak dapat dijual.',
          );
        const asOf = readSalesConfirmGrant(grant, trx).asOf;
        const units = (
          await sql<Unit>`SELECT su.id,su.version_no,su.revision_no,su.conversion_to_base FROM sku_units su
          JOIN product_skus s ON s.company_id=su.company_id AND s.id=su.sku_id JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
          JOIN units u ON u.company_id=su.company_id AND u.id=su.unit_id WHERE su.company_id=${actor.companyId} AND su.sku_id=${line.sku_id}::uuid
          AND su.unit_id=${line.unit_id}::uuid AND su.active AND su.deleted_at IS NULL AND su.allow_sales AND su.effective_from<=${asOf}::timestamptz
          AND (su.effective_to IS NULL OR su.effective_to>${asOf}::timestamptz) AND s.active AND s.sales_enabled AND s.deleted_at IS NULL
          AND p.active AND p.deleted_at IS NULL AND u.active AND u.deleted_at IS NULL FOR SHARE OF su,s,p,u`.execute(
            trx,
          )
        ).rows;
        const old = history[0]!.after_json.lines.find((l) => l.id === line.id)?.lineage;
        const unit = units[0];
        if (
          !old ||
          units.length !== 1 ||
          !unit ||
          unit.id !== old.unit.id ||
          unit.version_no !== old.unit.version_no ||
          unit.revision_no !== old.unit.revision_no ||
          unit.conversion_to_base !== line.conversion_to_base ||
          unit.conversion_to_base !== old.unit.conversion_to_base
        )
          throw changed('Sumber unit/konversi berubah atau lineage baris tidak tersedia.');
        if (exactProduct(line.qty, 4, line.conversion_to_base, 8, 4) !== line.qty_base)
          throw changed('Jumlah satuan dasar tidak cocok.');
        const quote = await this.pricing.resolveSalesConfirmWithinTransaction(
          grant,
          line.sku_id,
          line.unit_id,
          trx,
        );
        if (
          this.idempotency.requestHash(priceBinding(quote)) !==
            this.idempotency.requestHash(priceBinding(old.quote)) ||
          (!manual && line.selling_price !== quote.selling_price) ||
          line.list_price !== quote.selling_price ||
          line.minimum_price_snapshot !== quote.minimum_price
        )
          throw changed('Sumber/versi harga berubah; tinjau order dan buat draf baru.');
        if (!manual) this.pricing.validateUndiscountedFloor(quote, line.selling_price);
        const money = totals.lines[index]!;
        const manualLine = manual?.snapshot.calculation.lines[index];
        const discount = manualLine
          ? formatted(
              scaled(manualLine.line_discount_amount, 2) +
                scaled(manualLine.invoice_discount_allocated_amount, 2),
              2,
            )
          : '0.00';
        if (
          line.discount_amount !== discount ||
          line.tax_amount !== money.tax_amount ||
          line.line_total !== money.line_total
        )
          throw changed('Rincian perhitungan order tidak cocok.');
        snapshots.push({ line_id: line.id, unit, quote, qty_base: line.qty_base });
      }
      for (const field of [
        'subtotal',
        'discount_total',
        'tax_total',
        'fee_total',
        'grand_total',
        'rounding_adjustment',
      ] as const)
        if (order[field] !== totals[field])
          throw changed('Total order tidak cocok dengan perhitungan server.');
      if (
        (
          await sql`SELECT id FROM sales_order_adjustments WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid`.execute(
            trx,
          )
        ).rows.length
      )
        throw unavailable('Adjustment order belum termasuk bagian konfirmasi ini.');
      const demands = new Map<string, { sku: string; location: string; qty: bigint }>();
      const reservationPlan =
        (await this.reservations?.plan(grant, trx, order.fulfillment_type, lines)) ?? null;
      await acquireSalesStockLocks(trx, actor.companyId, lines);
      for (const l of lines) {
        const k = l.sku_id + ':' + l.stock_location_id,
          old = demands.get(k);
        demands.set(k, {
          sku: l.sku_id,
          location: l.stock_location_id,
          qty: (old?.qty ?? 0n) + scaled(l.qty_base, 4),
        });
      }
      const stock = [];
      for (const [, d] of [...demands].sort(([a], [b]) => a.localeCompare(b))) {
        const balance = (
          await sql<{
            qty_balance: string;
            reserved_qty: string;
            available_qty: string;
            version_no: number;
          }>`SELECT qty_balance,reserved_qty,available_qty,version_no FROM stock_balances
          WHERE company_id=${actor.companyId} AND sku_id=${d.sku}::uuid AND stock_location_id=${d.location}::uuid FOR UPDATE`.execute(
            trx,
          )
        ).rows[0];
        const canonical = (
          await sql<{ on_hand: string; reserved: string }>`SELECT
          (SELECT coalesce(sum(qty_delta_base),0)::numeric(19,4)::text FROM inventory_ledger WHERE company_id=${actor.companyId} AND sku_id=${d.sku}::uuid AND stock_location_id=${d.location}::uuid) on_hand,
          (SELECT coalesce(sum(quantity_reserved_base-quantity_consumed_base),0)::numeric(19,4)::text FROM stock_reservations WHERE company_id=${actor.companyId} AND sku_id=${d.sku}::uuid AND stock_location_id=${d.location}::uuid AND status IN ('ACTIVE','PARTIAL')) reserved`.execute(
            trx,
          )
        ).rows[0]!;
        if (
          !balance ||
          balance.qty_balance !== canonical.on_hand ||
          balance.reserved_qty !== canonical.reserved
        )
          throw unavailable(
            'Proyeksi stok belum direkonsiliasi dengan ledger/reservasi canonical.',
          );
        if (scaled(balance.available_qty, 4) < d.qty)
          throw new AppError(
            409,
            'INSUFFICIENT_STOCK',
            'Stok tersedia tidak cukup untuk seluruh baris SKU/lokasi.',
          );
        stock.push({
          sku_id: d.sku,
          stock_location_id: d.location,
          requested_qty_base: formatted(d.qty, 4),
          ...balance,
        });
      }
      const receipt = {
        id,
        document_no: order.document_no,
        status: 'CONFIRMED',
        version_no: order.version_no + 1,
        grand_total: order.grand_total,
        payment_status: 'NOT_STARTED',
        settlement_intent: order.settlement_intent,
        reservation_ids: reservationPlan?.reservations.map((r) => r.id) ?? [],
        fulfillment_type: order.fulfillment_type,
        customer_id: order.customer_id,
        reservation_policy: reservationPlan ? 'ON_CONFIRM' : null,
        approval_requirements: [],
        confirmation_only: true,
        synthetic_demo_only: mode.kind === 'DEMO',
        posting_available: false,
        manual_price_applied: Boolean(manual),
      };
      const snapshot = {
        classification:
          order.fulfillment_type === 'DELIVERY'
            ? 'LOCAL025_SYNTHETIC_DELIVERY'
            : 'LOCAL025_SYNTHETIC_PICKUP',
        context,
        actor: {
          user_id: actor.userId,
          session_id: actor.sessionId,
          security_epoch: actor.securityEpoch,
        },
        order_version: order.version_no,
        settlement_intent: order.settlement_intent,
        fulfillment_type: order.fulfillment_type,
        customer_binding: customerBinding,
        reservation_policy: reservationPlan?.policy ?? null,
        reservations: reservationPlan?.reservations ?? [],
        as_of: readSalesConfirmGrant(grant, trx).asOf,
        lines: snapshots,
        totals,
        stock,
        note: input.note ?? null,
        manual_price: manual ?? null,
        ...(credit ? { credit } : {}),
      };
      const snapshotHash = this.idempotency.requestHash(snapshot);
      await sql`INSERT INTO sales_order_confirmations(id,company_id,sales_order_id,order_version_before,order_version_after,actor_id,actor_session_id,snapshot_json,snapshot_hash,result_json)
        VALUES(${randomUUID()},${actor.companyId},${id},${order.version_no},${receipt.version_no},${actor.userId},${actor.sessionId},${JSON.stringify(snapshot)}::jsonb,${snapshotHash},${JSON.stringify(receipt)}::jsonb)`.execute(
        trx,
      );
      if (reservationPlan) await this.reservations!.reserve(grant, trx, reservationPlan);
      await sql`UPDATE sales_orders SET status='CONFIRMED',version_no=${receipt.version_no},updated_by=${actor.userId},updated_at=now()
        WHERE company_id=${actor.companyId} AND id=${id}::uuid AND version_no=${order.version_no}`.execute(
        trx,
      );
      await this.audit.append(trx, {
        companyId: actor.companyId,
        actorUserId: actor.userId,
        actorType: 'USER',
        action: 'sales.order.confirmed',
        entityType: 'sales_order',
        entityId: id,
        requestId: actor.requestId,
        branchId: context.branch_id,
        before: json({ status: order.status, version_no: order.version_no }),
        after: json({ receipt, snapshot_hash: snapshotHash }),
      });
      await this.outbox.append(trx, {
        companyId: actor.companyId,
        aggregateType: 'sales_order',
        aggregateId: id,
        eventType: 'sales.order.confirmed',
        requestId: actor.requestId,
        payload: receipt,
      });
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
