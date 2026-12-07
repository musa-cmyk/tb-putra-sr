import { Inject, Injectable } from '@nestjs/common';
import { sql, type Transaction, type RawBuilder } from 'kysely';
import { z } from 'zod';
import type { Database, DatabaseSchema } from '@tbpsr/database';
import { AppError, type ActorContext } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../identity-access/access-policy.service.js';
import { SalesDraftRuntime } from './sales-draft-runtime.js';

export const salesStatuses = [
  'DRAFT',
  'RETURNED',
  'PENDING_APPROVAL',
  'CONFIRMED',
  'APPROVED',
  'POSTED',
  'LOCKED',
  'CANCELLED',
  'VOID',
] as const;
export const salesListQuery = z
  .object({
    page_size: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().uuid().optional(),
    branch_id: z.string().uuid().optional(),
    customer_id: z.string().uuid().optional(),
    status: z.enum(salesStatuses).optional(),
    search: z.string().trim().max(160).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((value) => !value.from || !value.to || new Date(value.from) <= new Date(value.to), {
    path: ['to'],
    message: 'Tanggal akhir harus sesudah tanggal awal',
  });
export interface SalesSummary {
  id: string;
  document_no: string;
  status: (typeof salesStatuses)[number];
  branch_id: string;
  branch_name: string;
  counter_id: string | null;
  customer_id: string | null;
  customer_name: string | null;
  fulfillment_type: 'PICKUP' | 'DELIVERY';
  settlement_intent: 'CASH' | 'CREDIT' | null;
  order_at: Date;
  currency_code: string;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  fee_total: string;
  rounding_adjustment: string;
  grand_total: string;
  version_no: number;
  created_by: string;
}
export interface SalesLine {
  id: string;
  line_no: number;
  sku_id: string;
  sku: string;
  product_name: string;
  stock_location_id: string;
  location_name: string;
  unit_id: string;
  unit_code: string;
  qty: string;
  conversion_to_base: string;
  qty_base: string;
  list_price: string;
  selling_price: string;
  discount_amount: string;
  tax_amount: string;
  line_total: string;
}
export interface SalesFilterOption {
  id: string;
  name: string;
}
type Trx = Transaction<DatabaseSchema>;
type SQL<T = unknown> = RawBuilder<T>;
const columns = sql`o.id,o.document_no,o.status,o.branch_id,b.name branch_name,o.counter_id,o.customer_id,c.name customer_name,
  o.fulfillment_type,o.settlement_intent,o.order_at,o.currency_code,o.subtotal::text,o.discount_total::text,o.tax_total::text,o.fee_total::text,o.delivery_zone_id,o.delivery_zone_fee::text,
  o.rounding_adjustment::text,o.grand_total::text,o.version_no,o.created_by`;
@Injectable()
export class SalesReadService {
  constructor(
    @Inject(DATABASE) readonly db: Database,
    @Inject(AccessPolicyService) readonly access: AccessPolicyService,
    @Inject(SalesDraftRuntime) readonly runtime: SalesDraftRuntime = new SalesDraftRuntime(),
  ) {}
  private async authorize(trx: Trx, actor: ActorContext) {
    if (!(await this.access.hasPermission(actor, 'sales.order.read', trx)))
      throw new AppError(403, 'FORBIDDEN', 'Izin baca penjualan diperlukan');
    return this.access.scopes(actor, trx);
  }
  private visible(scopes: EffectiveScope[], company: string): SQL<boolean> {
    const match = (scope: EffectiveScope, warehouse?: SQL) =>
      scope.scope_type === 'COMPANY'
        ? sql`${scope.scope_id}::uuid=${company}::uuid`
        : scope.scope_type === 'BRANCH'
          ? sql`o.branch_id=${scope.scope_id}::uuid`
          : scope.scope_type === 'COUNTER'
            ? sql`o.counter_id=${scope.scope_id}::uuid`
            : warehouse
              ? sql`${warehouse}=${scope.scope_id}::uuid`
              : sql`false`;
    const allowed = scopes.filter((s) => s.effect === 'ALLOW'),
      denied = scopes.filter((s) => s.effect === 'DENY');
    const expression = (effect: EffectiveScope[], warehouse?: SQL) =>
      effect.length
        ? sql`(${sql.join(
            effect.map((s) => match(s, warehouse)),
            sql` OR `,
          )})`
        : sql`false`;
    // Seluruh baris harus terlihat. Tidak mengembalikan total/ID dari dokumen yang sebagian tersembunyi.
    return sql<boolean>`NOT ${expression(denied)} AND (
      ${expression(allowed)} OR EXISTS(SELECT 1 FROM sales_order_items access_line
        JOIN stock_locations access_location ON access_location.company_id=access_line.company_id AND access_location.id=access_line.stock_location_id
        WHERE access_line.company_id=o.company_id AND access_line.sales_order_id=o.id AND ${expression(allowed, sql`access_location.warehouse_id`)})
    ) AND NOT EXISTS(SELECT 1 FROM sales_order_items hidden_line
      JOIN stock_locations hidden_location ON hidden_location.company_id=hidden_line.company_id AND hidden_location.id=hidden_line.stock_location_id
      WHERE hidden_line.company_id=o.company_id AND hidden_line.sales_order_id=o.id AND (
        NOT ${expression(allowed, sql`hidden_location.warehouse_id`)} OR ${expression(denied, sql`hidden_location.warehouse_id`)}
      ))`;
  }
  private view(row: SalesSummary, creationAvailable = false) {
    return {
      ...row,
      order_at: row.order_at.toISOString(),
      financial_integration: 'UNAVAILABLE' as const,
      creation_available: creationAvailable,
    };
  }
  async list(actor: ActorContext, raw: unknown) {
    const query = salesListQuery.parse(raw);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        const scopes = await this.authorize(trx, actor);
        const mode = await this.runtime.modeOrNull(trx, actor.companyId);
        const creationAvailable =
          mode !== null && (await this.access.hasPermission(actor, 'sales.order.create', trx));
        const literal = query.search?.replace(/[\\%_]/g, '\\$&');
        const search = literal
          ? sql`AND (o.document_no ILIKE ${'%' + literal + '%'} ESCAPE '\' OR c.name ILIKE ${'%' + literal + '%'} ESCAPE '\' OR b.name ILIKE ${'%' + literal + '%'} ESCAPE '\')`
          : sql``;
        const visible = this.visible(scopes, actor.companyId);
        const result = await sql<SalesSummary>`SELECT ${columns} FROM sales_orders o
        JOIN branches b ON b.company_id=o.company_id AND b.id=o.branch_id
        LEFT JOIN customers c ON c.company_id=o.company_id AND c.id=o.customer_id
        WHERE o.company_id=${actor.companyId} AND ${visible}
        ${query.cursor ? sql`AND o.id>${query.cursor}::uuid` : sql``}
        ${query.branch_id ? sql`AND o.branch_id=${query.branch_id}::uuid` : sql``}
        ${query.customer_id ? sql`AND o.customer_id=${query.customer_id}::uuid` : sql``}
        ${query.status ? sql`AND o.status=${query.status}` : sql``}
        ${query.from ? sql`AND o.order_at>=${query.from}::timestamptz` : sql``}
        ${query.to ? sql`AND o.order_at<=${query.to}::timestamptz` : sql``}
        ${search}
        ORDER BY o.id LIMIT ${query.page_size + 1}`.execute(trx);
        // Pilihan berasal dari dokumen terlihat; search membatasi pilihan,
        // sementara filter/pagination lain tidak menghapus pilihan aktif.
        const branches = (
          await sql<SalesFilterOption>`SELECT DISTINCT b.id,b.name FROM sales_orders o
          JOIN branches b ON b.company_id=o.company_id AND b.id=o.branch_id
          LEFT JOIN customers c ON c.company_id=o.company_id AND c.id=o.customer_id
          WHERE o.company_id=${actor.companyId} AND ${visible} ${search}
          ORDER BY b.name,b.id LIMIT 101`.execute(trx)
        ).rows;
        const customers = (
          await sql<SalesFilterOption>`SELECT DISTINCT c.id,c.name FROM sales_orders o
          JOIN branches b ON b.company_id=o.company_id AND b.id=o.branch_id
          JOIN customers c ON c.company_id=o.company_id AND c.id=o.customer_id
          WHERE o.company_id=${actor.companyId} AND ${visible} ${search}
          ORDER BY c.name,c.id LIMIT 101`.execute(trx)
        ).rows;
        const rows = result.rows.slice(0, query.page_size);
        return {
          items: rows.map((row) => this.view(row, creationAvailable)),
          next_cursor: result.rows.length > query.page_size ? rows.at(-1)!.id : null,
          filter_options: {
            branches: branches.slice(0, 100),
            customers: customers.slice(0, 100),
            branches_truncated: branches.length > 100,
            customers_truncated: customers.length > 100,
          },
        };
      });
  }
  async detail(actor: ActorContext, rawId: string) {
    const id = z.string().uuid().parse(rawId);
    return this.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (trx) => {
        await sql`SET TRANSACTION READ ONLY`.execute(trx);
        const scopes = await this.authorize(trx, actor);
        const row = (
          await sql<SalesSummary>`SELECT ${columns} FROM sales_orders o
        JOIN branches b ON b.company_id=o.company_id AND b.id=o.branch_id LEFT JOIN customers c ON c.company_id=o.company_id AND c.id=o.customer_id
        WHERE o.company_id=${actor.companyId} AND o.id=${id}::uuid AND ${this.visible(scopes, actor.companyId)}`.execute(
            trx,
          )
        ).rows[0];
        if (!row) throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Dokumen penjualan tidak tersedia');
        const items = (
          await sql<SalesLine>`SELECT l.id,l.line_no,l.sku_id,s.sku,p.name product_name,l.stock_location_id,sl.name location_name,
        l.unit_id,u.code unit_code,l.qty::text,l.conversion_to_base::text,l.qty_base::text,l.list_price::text,l.selling_price::text,
        l.discount_amount::text,l.tax_amount::text,l.line_total::text FROM sales_order_items l
        JOIN product_skus s ON s.company_id=l.company_id AND s.id=l.sku_id JOIN products p ON p.company_id=s.company_id AND p.id=s.product_id
        JOIN stock_locations sl ON sl.company_id=l.company_id AND sl.id=l.stock_location_id JOIN units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=${actor.companyId} AND l.sales_order_id=${id}::uuid ORDER BY l.line_no`.execute(
            trx,
          )
        ).rows;
        const adjustments = (
          await sql<{
            id: string;
            line_no: number;
            adjustment_type: string;
            code: string;
            amount: string;
          }>`SELECT id,line_no,adjustment_type,code,amount::text FROM sales_order_adjustments WHERE company_id=${actor.companyId} AND sales_order_id=${id}::uuid ORDER BY line_no`.execute(
            trx,
          )
        ).rows;
        const mode = await this.runtime.modeOrNull(trx, actor.companyId);
        const editable =
          mode !== null &&
          ['DRAFT', 'RETURNED'].includes(row.status) &&
          (await this.access.hasPermission(actor, 'sales.order.update', trx)) &&
          (
            await sql`SELECT id FROM audit_logs WHERE company_id=${actor.companyId} AND entity_id=${id}::uuid AND action='sales.order.created' AND after_json->>'draft_profile'=${mode.profile}`.execute(
              trx,
            )
          ).rows.length > 0;
        let approval: {
          attempt_id: string;
          request_id: string;
          status: string;
          request_version_no: number;
          pending_version: number;
        } | null = null;
        // Manual-price approval (file evidence) remains DEMO-only.
        if (mode?.kind === 'DEMO') {
          approval =
            (
              await sql<{
                attempt_id: string;
                request_id: string;
                status: string;
                request_version_no: number;
                pending_version: number;
              }>`SELECT a.id attempt_id,r.id request_id,r.status,r.version_no request_version_no,a.pending_version FROM sales_order_approval_attempts a JOIN sales_order_approval_bindings b ON b.company_id=a.company_id AND b.attempt_id=a.id JOIN approval_requests r ON r.company_id=b.company_id AND r.id=b.approval_request_id WHERE a.company_id=${actor.companyId} AND a.sales_order_id=${id}::uuid ORDER BY a.pending_version DESC LIMIT 1`.execute(
                trx,
              )
            ).rows[0] ?? null;
        }
        return {
          ...this.view(row),
          items,
          adjustments,
          approval,
          approval_integration:
            mode?.kind === 'DEMO' ? ('LOCAL_DEMO' as const) : ('UNAVAILABLE' as const),
          allowed_commands: editable ? ['sales.order.update'] : [],
        };
      });
  }
}
