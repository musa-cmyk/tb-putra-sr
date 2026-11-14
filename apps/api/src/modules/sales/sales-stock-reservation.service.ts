import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import { scaled, formatted } from '../purchasing/purchasing-quantity.js';
import {
  readSalesConfirmGrant,
  readSalesCancelGrant,
  type SalesConfirmGrant,
  type SalesCancelGrant,
} from './sales-confirm-authority.js';
import { SalesReservationPolicyService } from './sales-reservation-policy.service.js';
type Trx = Transaction<DatabaseSchema>;
type Line = { id: string; sku_id: string; stock_location_id: string; qty_base: string };
export async function acquireSalesStockLocks(
  trx: Trx,
  company: string,
  lines: readonly { sku_id: string; stock_location_id: string }[],
) {
  for (const key of [
    ...new Set(lines.map((l) => `inventory-balance:${company}:${l.stock_location_id}:${l.sku_id}`)),
  ].sort())
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`.execute(trx);
}
type Policy = Awaited<ReturnType<SalesReservationPolicyService['resolveWithinTransaction']>>;
export type SalesReservationPlan = Readonly<{
  order_id: string;
  policy: Policy;
  reservations: readonly {
    id: string;
    line_id: string;
    sku_id: string;
    stock_location_id: string;
    qty_base: string;
    expires_at: string | null;
  }[];
}>;
type ReleaseRow = {
  id: string;
  sku_id: string;
  stock_location_id: string;
  remaining: string;
  quantity_consumed_base: string;
};
export type SalesReservationReleasePlan = Readonly<{ rows: readonly ReleaseRow[] }>;
const mismatch = () =>
  new AppError(
    409,
    'STATE_CONFLICT',
    'Saldo dan reservasi canonical tidak cocok; lakukan rekonsiliasi sebelum melanjutkan.',
  );

@Injectable()
export class SalesStockReservationService {
  private readonly plans = new WeakMap<object, { trx: Trx; company: string; order: string }>();
  private readonly releases = new WeakMap<object, { trx: Trx; company: string; order: string }>();
  constructor(
    @Inject(SalesReservationPolicyService) readonly policies: SalesReservationPolicyService,
  ) {}
  async plan(
    grant: SalesConfirmGrant,
    trx: Trx,
    fulfillment: string,
    lines: readonly Line[],
  ): Promise<SalesReservationPlan | null> {
    const state = readSalesConfirmGrant(grant, trx);
    if (fulfillment === 'PICKUP') return null;
    if (fulfillment !== 'DELIVERY' || !lines.length)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Penyerahan atau rincian reservasi tidak tersedia.',
      );
    const policy = await this.policies.resolveWithinTransaction(grant, trx);
    if (policy.expiry_mode !== 'MANUAL_RELEASE')
      throw new AppError(
        409,
        'DEPENDENCY_UNAVAILABLE',
        'Mode durasi menunggu command pelepasan expiry yang lengkap; tidak mengganti durasi menjadi kosong.',
      );
    const plan = Object.freeze({
      order_id: state.orderId,
      policy,
      reservations: Object.freeze(
        lines.map((l) =>
          Object.freeze({
            id: randomUUID(),
            line_id: l.id,
            sku_id: l.sku_id,
            stock_location_id: l.stock_location_id,
            qty_base: l.qty_base,
            expires_at: null as string | null,
          }),
        ),
      ),
    });
    this.plans.set(plan, { trx, company: state.actor.companyId, order: state.orderId });
    return plan;
  }
  async reserve(grant: SalesConfirmGrant, trx: Trx, plan: SalesReservationPlan) {
    const state = readSalesConfirmGrant(grant, trx),
      bound = this.plans.get(plan);
    if (
      !bound ||
      bound.trx !== trx ||
      bound.company !== state.actor.companyId ||
      bound.order !== state.orderId
    )
      throw new AppError(403, 'FORBIDDEN', 'Rencana reservasi tidak sah pada transaksi ini.');
    const totals = new Map<string, { sku: string; location: string; qty: bigint }>();
    for (const r of plan.reservations) {
      await sql`INSERT INTO stock_reservations(id,company_id,sales_order_id,sales_order_item_id,reservation_policy_id,sku_id,stock_location_id,quantity_reserved_base,expires_at,reservation_txid,created_by) VALUES(${r.id},${state.actor.companyId},${state.orderId},${r.line_id},${plan.policy.id},${r.sku_id},${r.stock_location_id},${r.qty_base}::numeric,${r.expires_at}::timestamptz,txid_current(),${state.actor.userId})`.execute(
        trx,
      );
      const key = r.sku_id + ':' + r.stock_location_id;
      totals.set(key, {
        sku: r.sku_id,
        location: r.stock_location_id,
        qty: (totals.get(key)?.qty ?? 0n) + scaled(r.qty_base, 4),
      });
    }
    for (const [, v] of [...totals].sort(([a], [b]) => a.localeCompare(b))) {
      const rows = (
        await sql`UPDATE stock_balances SET reserved_qty=reserved_qty+${formatted(v.qty, 4)}::numeric,version_no=version_no+1,updated_at=now(),updated_by=${state.actor.userId} WHERE company_id=${state.actor.companyId} AND sku_id=${v.sku} AND stock_location_id=${v.location} AND available_qty>=${formatted(v.qty, 4)}::numeric RETURNING sku_id`.execute(
          trx,
        )
      ).rows;
      if (rows.length !== 1)
        throw new AppError(
          409,
          'INSUFFICIENT_STOCK',
          'Stok tersedia tidak cukup untuk seluruh reservasi delivery.',
        );
    }
  }
  async planRelease(grant: SalesCancelGrant, trx: Trx): Promise<SalesReservationReleasePlan> {
    const state = readSalesCancelGrant(grant, trx),
      rows = (
        await sql<ReleaseRow>`SELECT id,sku_id,stock_location_id,(quantity_reserved_base-quantity_consumed_base)::text remaining,quantity_consumed_base::text FROM stock_reservations WHERE company_id=${state.actor.companyId} AND sales_order_id=${state.orderId} AND status IN('ACTIVE','PARTIAL') ORDER BY sku_id,stock_location_id,id`.execute(
          trx,
        )
      ).rows;
    await acquireSalesStockLocks(trx, state.actor.companyId, rows);
    const keys = [...new Set(rows.map((r) => r.sku_id + ':' + r.stock_location_id))].sort();
    for (const key of keys) {
      const first = rows.find((r) => r.sku_id + ':' + r.stock_location_id === key)!;
      const balance = (
        await sql<{
          qty_balance: string;
          reserved_qty: string;
        }>`SELECT qty_balance::text,reserved_qty::text FROM stock_balances WHERE company_id=${state.actor.companyId} AND sku_id=${first.sku_id} AND stock_location_id=${first.stock_location_id} FOR UPDATE`.execute(
          trx,
        )
      ).rows[0];
      const expected = (
        await sql<{
          on_hand: string;
          reserved: string;
        }>`SELECT (SELECT coalesce(sum(qty_delta_base),0)::numeric(19,4)::text FROM inventory_ledger WHERE company_id=${state.actor.companyId} AND sku_id=${first.sku_id} AND stock_location_id=${first.stock_location_id}) on_hand,(SELECT coalesce(sum(quantity_reserved_base-quantity_consumed_base),0)::numeric(19,4)::text FROM stock_reservations WHERE company_id=${state.actor.companyId} AND sku_id=${first.sku_id} AND stock_location_id=${first.stock_location_id} AND status IN('ACTIVE','PARTIAL')) reserved`.execute(
          trx,
        )
      ).rows[0]!;
      if (
        !balance ||
        balance.qty_balance !== expected.on_hand ||
        balance.reserved_qty !== expected.reserved
      )
        throw mismatch();
    }
    const locked = (
      await sql<ReleaseRow>`SELECT id,sku_id,stock_location_id,(quantity_reserved_base-quantity_consumed_base)::text remaining,quantity_consumed_base::text FROM stock_reservations WHERE company_id=${state.actor.companyId} AND sales_order_id=${state.orderId} AND status IN('ACTIVE','PARTIAL') ORDER BY sku_id,stock_location_id,id FOR UPDATE`.execute(
        trx,
      )
    ).rows;
    if (
      locked.some((r) => r.quantity_consumed_base !== '0.0000') ||
      JSON.stringify(locked) !== JSON.stringify(rows)
    )
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Reservasi berubah atau sudah dipakai fulfillment; pembatalan tahap ini ditahan.',
      );
    const plan = Object.freeze({ rows: Object.freeze(locked.map((r) => Object.freeze(r))) });
    this.releases.set(plan, { trx, company: state.actor.companyId, order: state.orderId });
    return plan;
  }
  async release(grant: SalesCancelGrant, trx: Trx, plan: SalesReservationReleasePlan) {
    const state = readSalesCancelGrant(grant, trx),
      bound = this.releases.get(plan);
    if (
      !bound ||
      bound.trx !== trx ||
      bound.company !== state.actor.companyId ||
      bound.order !== state.orderId
    )
      throw new AppError(403, 'FORBIDDEN', 'Rencana pelepasan reservasi tidak sah.');
    for (const r of plan.rows) {
      await sql`UPDATE stock_reservations SET status='CANCELLED',released_at=${state.asOf}::timestamptz,released_by=${state.actor.userId},version_no=version_no+1,updated_at=now(),updated_by=${state.actor.userId} WHERE company_id=${state.actor.companyId} AND sales_order_id=${state.orderId} AND id=${r.id}`.execute(
        trx,
      );
      const result = (
        await sql`UPDATE stock_balances SET reserved_qty=reserved_qty-${r.remaining}::numeric,version_no=version_no+1,updated_at=now(),updated_by=${state.actor.userId} WHERE company_id=${state.actor.companyId} AND sku_id=${r.sku_id} AND stock_location_id=${r.stock_location_id} AND reserved_qty>=${r.remaining}::numeric RETURNING sku_id`.execute(
          trx,
        )
      ).rows;
      if (result.length !== 1) throw mismatch();
    }
  }
}
