import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { PurchasingKernel, json, type PurchasingRecord } from './purchasing-kernel.service.js';

const tables = {
  suppliers: 'suppliers',
  orders: 'purchase_orders',
  receipts: 'goods_receipts',
  invoices: 'supplier_invoices',
} as const;
const permissions = {
  suppliers: 'master.supplier.read',
  orders: 'purchase.order.read',
  receipts: 'purchase.receipt.read',
  invoices: 'payable.invoice.read',
} as const;
export const purchasingListSchema = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().uuid().optional(),
    warehouse_id: z.string().uuid().optional(),
    branch_id: z.string().uuid().optional(),
    status: z.string().max(32).optional(),
    search: z.string().max(160).optional(),
    receiving_queue: z.literal('true').optional(),
  })
  .strict();
@Injectable()
export class PurchasingReadService {
  constructor(private readonly kernel: PurchasingKernel) {}
  async options(actor: ActorContext, warehouseId: string): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      const warehouse = await this.kernel.warehouse(trx, actor, warehouseId);
      await this.kernel.authorize(
        trx,
        actor,
        'purchase.receipt.read',
        warehouse.branch_id,
        warehouseId,
      );
      const locations =
        await sql<PurchasingRecord>`SELECT id,code,name,location_type,sellable,warehouse_id FROM stock_locations WHERE company_id=${actor.companyId}
      AND active AND deleted_at IS NULL AND ((location_type='WAREHOUSE' AND warehouse_id=${warehouseId}) OR
        (location_type IN ('QUARANTINE','DAMAGED') AND NOT sellable AND (warehouse_id IS NULL OR warehouse_id=${warehouseId}) AND (branch_id IS NULL OR branch_id=${warehouse.branch_id}))) ORDER BY code,id`.execute(
          trx,
        );
      const reasons =
        await sql<PurchasingRecord>`SELECT id,code,name,requires_note,requires_attachment FROM reason_codes WHERE company_id=${actor.companyId}
      AND upper(module)='PURCHASING' AND active AND deleted_at IS NULL ORDER BY code,id`.execute(
          trx,
        );
      return json({ locations: locations.rows, reasons: reasons.rows }) as PurchasingRecord;
    });
  }
  async list(
    actor: ActorContext,
    kind: keyof typeof tables,
    input: z.infer<typeof purchasingListSchema>,
  ): Promise<PurchasingRecord> {
    return this.kernel.db.transaction().execute(async (trx) => {
      await this.kernel.authorize(trx, actor, permissions[kind]);
      if (input.receiving_queue && kind !== 'orders')
        throw AppError.validation(
          'receiving_queue',
          'INVALID_RESOURCE',
          'Receiving queue applies to purchase orders',
        );
      if (kind === 'suppliers' && !(await this.kernel.access.hasCompanyScope(actor, trx)))
        throw new AppError(403, 'SCOPE_FORBIDDEN', 'Supplier Master requires company scope');
      const scopes = await this.kernel.access.scopes(actor, trx);
      // Scope is evaluated before pagination: pages never leak hidden records or IDs.
      const allow = scopes.filter((s) => s.effect === 'ALLOW'),
        deny = scopes.filter((s) => s.effect === 'DENY');
      const scopeMatch = (s: (typeof scopes)[number]) =>
        s.scope_type === 'COMPANY'
          ? sql`${s.scope_id}::uuid=${actor.companyId}::uuid`
          : s.scope_type === 'BRANCH' && kind !== 'suppliers'
            ? sql`branch_id=${s.scope_id}::uuid`
            : s.scope_type === 'WAREHOUSE' && ['orders', 'receipts'].includes(kind)
              ? sql`warehouse_id=${s.scope_id}::uuid`
              : sql`false`;
      const linkedMatch = (s: (typeof scopes)[number]) =>
        s.scope_type === 'COMPANY'
          ? sql`${s.scope_id}::uuid=${actor.companyId}::uuid`
          : s.scope_type === 'BRANCH'
            ? sql`r.branch_id=${s.scope_id}::uuid`
            : s.scope_type === 'WAREHOUSE'
              ? sql`r.warehouse_id=${s.scope_id}::uuid`
              : sql`false`;
      const linkedContext = sql`(${allow.length ? sql.join(allow.map(linkedMatch), sql` OR `) : sql`false`}) AND NOT (${deny.length ? sql.join(deny.map(linkedMatch), sql` OR `) : sql`false`})`;
      const predicate =
        kind === 'suppliers'
          ? sql`true`
          : kind === 'invoices'
            ? sql`NOT EXISTS(SELECT 1 FROM supplier_invoice_items i JOIN goods_receipt_items l ON l.company_id=i.company_id AND l.id=i.goods_receipt_item_id JOIN goods_receipts r ON r.company_id=l.company_id AND r.id=l.goods_receipt_id WHERE i.company_id=supplier_invoices.company_id AND i.supplier_invoice_id=supplier_invoices.id AND (r.branch_id<>supplier_invoices.branch_id OR NOT (${linkedContext}))) AND EXISTS(SELECT 1 FROM supplier_invoice_items i WHERE i.company_id=supplier_invoices.company_id AND i.supplier_invoice_id=supplier_invoices.id)`
            : sql`(${allow.length ? sql.join(allow.map(scopeMatch), sql` OR `) : sql`false`}) AND NOT (${deny.length ? sql.join(deny.map(scopeMatch), sql` OR `) : sql`false`})`;
      const columns =
        kind === 'suppliers'
          ? sql`id,supplier_no,name,active,version_no,default_payment_term_days`
          : kind === 'invoices'
            ? sql`id,supplier_invoice_no,status,match_status,original_amount,branch_id,version_no`
            : sql`id,document_no,status,warehouse_id,supplier_id,version_no`;
      const result =
        await sql<PurchasingRecord>`SELECT ${columns} FROM ${sql.table(tables[kind])} WHERE company_id=${actor.companyId} AND ${predicate}
      ${input.cursor ? sql`AND id>${input.cursor}::uuid` : sql``} ${input.warehouse_id && ['orders', 'receipts'].includes(kind) ? sql`AND warehouse_id=${input.warehouse_id}` : sql``}
      ${input.warehouse_id && kind === 'invoices' ? sql`AND EXISTS(SELECT 1 FROM supplier_invoice_items filter_item JOIN goods_receipt_items filter_line ON filter_line.company_id=filter_item.company_id AND filter_line.id=filter_item.goods_receipt_item_id JOIN goods_receipts filter_receipt ON filter_receipt.company_id=filter_line.company_id AND filter_receipt.id=filter_line.goods_receipt_id WHERE filter_item.company_id=supplier_invoices.company_id AND filter_item.supplier_invoice_id=supplier_invoices.id AND filter_receipt.warehouse_id=${input.warehouse_id})` : sql``}
      ${input.branch_id && kind !== 'suppliers' ? sql`AND branch_id=${input.branch_id}` : sql``} ${input.status && kind !== 'suppliers' ? sql`AND status=${input.status}` : sql``}
      ${input.receiving_queue ? sql`AND status IN ('APPROVED','PARTIAL_RECEIVED')` : sql``}
      ${input.search ? sql`AND ${sql.ref(kind === 'suppliers' ? 'name' : kind === 'invoices' ? 'supplier_invoice_no' : 'document_no')} ILIKE ${`%${input.search}%`}` : sql``}
      ORDER BY id LIMIT ${input.page_size + 1}`.execute(trx);
      const rows = result.rows.slice(0, input.page_size);
      return json({
        items: rows,
        next_cursor: result.rows.length > input.page_size ? rows.at(-1)!.id : null,
      }) as PurchasingRecord;
    });
  }
}
