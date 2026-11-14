import { Injectable } from '@nestjs/common';
import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import type { OrganizationKind } from './organization-read.service.js';
import { deactivationAction, deactivationSubject } from './organization-deactivation.js';
import { transferTransitQuery } from '../inventory/stock-transfer-evidence.js';

const knownSchema = z
  .object({
    hierarchy: z.boolean(),
    configuration: z.boolean(),
    approvals: z.boolean(),
    sessions: z.boolean(),
    documents: z.boolean(),
    stock: z.boolean(),
    stock_unknown: z.boolean(),
    document_unknown: z.boolean(),
    virtual_unknown: z.boolean(),
  })
  .strict();
export function deactivationUnknown(): AppError {
  return new AppError(
    503,
    'DEPENDENCY_UNAVAILABLE',
    'Organization obligations are not fully verified',
    false,
    [
      {
        field: 'dependencies',
        code: 'DEACTIVATION_UNKNOWN',
        message: 'Canonical obligation sources are incomplete',
      },
    ],
  );
}
@Injectable()
export class OrganizationDependenciesService {
  async lockInventory(
    trx: Transaction<DatabaseSchema>,
    company: string,
    kind: OrganizationKind,
    id: string,
  ): Promise<void> {
    if (kind === 'counter') return; // Counters do not own inventory locations.
    const rows =
      kind === 'warehouse'
        ? [{ id }]
        : (
            await sql<{ id: string }>`SELECT id FROM warehouses
      WHERE company_id=${company} AND branch_id=${id}::uuid ORDER BY id`.execute(trx)
          ).rows;
    const parsed = z
      .array(
        z
          .object({
            id: z
              .string()
              .uuid()
              .transform((v) => v.toLowerCase()),
          })
          .strict(),
      )
      .safeParse(rows);
    if (!parsed.success) throw deactivationUnknown();
    for (const warehouse of [...new Set(parsed.data.map((r) => r.id))].sort())
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`inventory-warehouse:${company}:${warehouse}`},0))`.execute(
        trx,
      );
  }
  async assertClear(
    trx: Transaction<DatabaseSchema>,
    company: string,
    kind: OrganizationKind,
    id: string,
  ): Promise<void> {
    try {
      // Fixed canonical identifiers, tenant parameters, no amounts/customer rows leave this reader.
      const location =
        kind === 'branch' ? sql`l.branch_id=${id}::uuid` : sql`l.warehouse_id=${id}::uuid`;
      const whereDoc = (alias: string, warehouseColumn = 'warehouse_id') =>
        kind === 'branch'
          ? sql`${sql.ref(alias + '.branch_id')}=${id}::uuid`
          : kind === 'warehouse'
            ? sql`${sql.ref(alias + '.' + warehouseColumn)}=${id}::uuid`
            : sql`false`;
      const scopeType = kind.toUpperCase();
      const row = (
        await sql`WITH locations AS (
          SELECT l.id FROM stock_locations l WHERE l.company_id=${company} AND ${kind === 'counter' ? sql`false` : location}
        ), virtual_locations AS (
          SELECT id,location_type FROM stock_locations WHERE company_id=${company}
            AND warehouse_id IS NULL AND location_type<>'WAREHOUSE'
        ), virtual_ledger AS (
          SELECT e.sku_id,e.stock_location_id,sum(e.qty_delta_base) AS qty FROM inventory_ledger e
          JOIN virtual_locations l ON l.id=e.stock_location_id WHERE e.company_id=${company}
          GROUP BY e.sku_id,e.stock_location_id
        ), virtual_balances AS (
          SELECT b.* FROM stock_balances b JOIN virtual_locations l ON l.id=b.stock_location_id WHERE b.company_id=${company}
        ), ledger AS (
          SELECT e.sku_id,e.stock_location_id,sum(e.qty_delta_base) AS qty FROM inventory_ledger e
          JOIN locations l ON l.id=e.stock_location_id WHERE e.company_id=${company} GROUP BY e.sku_id,e.stock_location_id
        ), balances AS (
          SELECT b.* FROM stock_balances b JOIN locations l ON l.id=b.stock_location_id WHERE b.company_id=${company}
        ) SELECT
        (EXISTS(SELECT 1 FROM warehouses w WHERE w.company_id=${company} AND ${kind === 'branch' ? sql`w.branch_id=${id}::uuid` : sql`false`} AND w.active AND w.deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM counters c WHERE c.company_id=${company} AND ${kind === 'branch' ? sql`c.branch_id=${id}::uuid` : kind === 'warehouse' ? sql`c.default_warehouse_id=${id}::uuid` : sql`false`} AND c.active AND c.deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM stock_locations l WHERE l.company_id=${company} AND ${kind === 'counter' ? sql`false` : location} AND l.active AND l.deleted_at IS NULL)
         OR EXISTS(SELECT 1 FROM employees e WHERE e.company_id=${company} AND ${kind === 'branch' ? sql`e.branch_id=${id}::uuid` : sql`false`} AND e.active AND e.deleted_at IS NULL)) AS hierarchy,
        (EXISTS(SELECT 1 FROM approval_policies p WHERE p.company_id=${company} AND p.scope_type=${scopeType} AND p.scope_id=${id}::uuid
          AND p.active AND p.deleted_at IS NULL AND (p.effective_to IS NULL OR p.effective_to>now()))
         OR EXISTS(SELECT 1 FROM user_scopes us WHERE us.company_id=${company} AND us.scope_type=${scopeType} AND us.scope_id=${id}::uuid
          AND (EXISTS(SELECT 1 FROM users u WHERE u.company_id=us.company_id AND u.id=us.user_id AND u.active AND u.deleted_at IS NULL)
            OR EXISTS(SELECT 1 FROM roles r WHERE r.company_id=us.company_id AND r.id=us.role_id AND r.active AND r.deleted_at IS NULL)))) AS configuration,
        EXISTS(SELECT 1 FROM approval_requests a WHERE a.company_id=${company} AND a.scope_type=${scopeType} AND a.scope_id=${id}::uuid
          AND a.status IN ('PENDING','IN_REVIEW') AND (a.expires_at IS NULL OR a.expires_at>now())
          AND NOT(a.subject_type=${deactivationSubject(kind)} AND a.subject_id=${id}::uuid AND a.action_code=${deactivationAction(kind)})) AS approvals,
        EXISTS(SELECT 1 FROM user_sessions s WHERE s.company_id=${company} AND s.status='ACTIVE' AND s.revoked_at IS NULL
          AND s.idle_expires_at>now() AND s.absolute_expires_at>now()
          AND ${sql.ref('s.selected_' + kind + '_id')}=${id}::uuid) AS sessions,
        (EXISTS(SELECT 1 FROM cash_sessions cash WHERE cash.company_id=${company}
          AND ${kind === 'branch' ? sql`cash.branch_id=${id}::uuid` : kind === 'counter' ? sql`cash.counter_id=${id}::uuid` : sql`false`}
          AND cash.status<>'CLOSED')
         OR EXISTS(SELECT 1 FROM sales_orders s WHERE s.company_id=${company} AND ${kind === 'counter' ? sql`s.counter_id=${id}::uuid` : kind === 'branch' ? sql`s.branch_id=${id}::uuid` : sql`EXISTS(SELECT 1 FROM sales_order_items i JOIN stock_locations l ON l.company_id=i.company_id AND l.id=i.stock_location_id WHERE i.company_id=s.company_id AND i.sales_order_id=s.id AND l.warehouse_id=${id}::uuid)`}
          AND s.status NOT IN ('POSTED','CANCELLED','VOID'))
         OR EXISTS(SELECT 1 FROM purchase_orders p WHERE p.company_id=${company} AND ${whereDoc('p')} AND p.status NOT IN ('CLOSED','CANCELLED'))
         OR EXISTS(SELECT 1 FROM goods_receipts g WHERE g.company_id=${company} AND ${whereDoc('g')} AND g.status NOT IN ('POSTED','CANCELLED'))
         OR EXISTS(SELECT 1 FROM supplier_invoices i WHERE i.company_id=${company} AND i.status='DRAFT'
           AND ${
             kind === 'branch'
               ? sql`i.branch_id=${id}::uuid`
               : kind === 'warehouse'
                 ? sql`EXISTS(SELECT 1 FROM supplier_invoice_items li
             JOIN goods_receipt_items gi ON gi.company_id=li.company_id AND gi.id=li.goods_receipt_item_id
             JOIN goods_receipts gr ON gr.company_id=gi.company_id AND gr.id=gi.goods_receipt_id
             WHERE li.company_id=i.company_id AND li.supplier_invoice_id=i.id AND gr.warehouse_id=${id}::uuid)`
                 : sql`false`
           })
         OR EXISTS(SELECT 1 FROM delivery_orders d WHERE d.company_id=${company} AND ${whereDoc('d', 'source_warehouse_id')} AND d.status NOT IN ('CLOSED','CANCELLED'))
         OR EXISTS(SELECT 1 FROM stock_transfers t WHERE t.company_id=${company} AND ${kind === 'branch' ? sql`(t.source_branch_id=${id}::uuid OR t.destination_branch_id=${id}::uuid)` : kind === 'warehouse' ? sql`(t.source_warehouse_id=${id}::uuid OR t.destination_warehouse_id=${id}::uuid)` : sql`false`} AND t.status NOT IN ('COMPLETED','CANCELLED'))
         OR EXISTS(SELECT 1 FROM stock_adjustments a WHERE a.company_id=${company} AND ${whereDoc('a')} AND a.status NOT IN ('POSTED','REJECTED','CANCELLED'))
         OR EXISTS(SELECT 1 FROM stock_opnames o WHERE o.company_id=${company} AND ${whereDoc('o')} AND o.status NOT IN ('POSTED','CANCELLED'))) AS documents,
        (EXISTS(SELECT 1 FROM ledger WHERE qty<>0) OR EXISTS(SELECT 1 FROM balances WHERE qty_balance<>0 OR reserved_qty<>0)
         OR EXISTS(SELECT 1 FROM stock_reservations r JOIN locations l ON l.id=r.stock_location_id WHERE r.company_id=${company} AND r.status IN ('ACTIVE','PARTIAL'))
         OR EXISTS(SELECT 1 FROM stock_transfers transfer
           CROSS JOIN LATERAL (${transferTransitQuery(company, sql.ref('transfer.id'))}) custody
           WHERE transfer.company_id=${company} AND ${kind === 'branch' ? sql`(transfer.source_branch_id=${id}::uuid OR transfer.destination_branch_id=${id}::uuid)` : kind === 'warehouse' ? sql`(transfer.source_warehouse_id=${id}::uuid OR transfer.destination_warehouse_id=${id}::uuid)` : sql`false`}
             AND custody.remaining<>0)) AS stock,
        EXISTS(SELECT 1 FROM ledger e FULL JOIN balances b ON b.sku_id=e.sku_id AND b.stock_location_id=e.stock_location_id
          WHERE (e.sku_id IS NOT NULL AND b.sku_id IS NULL) OR (b.sku_id IS NOT NULL AND e.sku_id IS NULL AND (b.qty_balance<>0 OR b.last_ledger_id IS NOT NULL))
            OR (e.sku_id IS NOT NULL AND b.sku_id IS NOT NULL AND e.qty<>b.qty_balance)) AS stock_unknown,
        EXISTS(SELECT 1 FROM supplier_invoices i WHERE i.company_id=${company} AND i.status='DRAFT'
          AND ${kind === 'warehouse' ? sql`i.branch_id IN (SELECT branch_id FROM warehouses WHERE company_id=${company} AND id=${id}::uuid)` : sql`false`}
          AND (NOT EXISTS(SELECT 1 FROM supplier_invoice_items li WHERE li.company_id=i.company_id AND li.supplier_invoice_id=i.id)
            OR EXISTS(SELECT 1 FROM supplier_invoice_items li
              LEFT JOIN goods_receipt_items gi ON gi.company_id=li.company_id AND gi.id=li.goods_receipt_item_id
              LEFT JOIN goods_receipts gr ON gr.company_id=gi.company_id AND gr.id=gi.goods_receipt_id
              WHERE li.company_id=i.company_id AND li.supplier_invoice_id=i.id
                AND (gi.id IS NULL OR gr.id IS NULL OR gr.branch_id<>i.branch_id)))) AS document_unknown,
        (${
          kind === 'counter'
            ? sql`false`
            : sql`
          EXISTS(SELECT 1 FROM inventory_ledger ledger JOIN virtual_locations location ON location.id=ledger.stock_location_id
            WHERE ledger.company_id=${company} AND (location.location_type<>'IN_TRANSIT' OR NOT (
              (ledger.reference_type='TRANSFER_DISPATCH' AND EXISTS(SELECT 1 FROM transfer_dispatches event
                JOIN stock_transfers origin ON origin.company_id=event.company_id AND origin.id=event.stock_transfer_id
                WHERE event.company_id=ledger.company_id AND event.id=ledger.reference_id))
              OR (ledger.reference_type='TRANSFER_RECEIPT' AND EXISTS(SELECT 1 FROM transfer_receipts event
                JOIN stock_transfers origin ON origin.company_id=event.company_id AND origin.id=event.stock_transfer_id
                WHERE event.company_id=ledger.company_id AND event.id=ledger.reference_id))
              OR (ledger.reference_type='TRANSFER_DISCREPANCY' AND EXISTS(SELECT 1 FROM transfer_discrepancies event
                JOIN stock_transfers origin ON origin.company_id=event.company_id AND origin.id=event.stock_transfer_id
                WHERE event.company_id=ledger.company_id AND event.id=ledger.reference_id)))))
          OR EXISTS(SELECT 1 FROM virtual_ledger e FULL JOIN virtual_balances b ON b.sku_id=e.sku_id AND b.stock_location_id=e.stock_location_id
            WHERE (e.sku_id IS NOT NULL AND b.sku_id IS NULL) OR (b.sku_id IS NOT NULL AND e.sku_id IS NULL AND (b.qty_balance<>0 OR b.last_ledger_id IS NOT NULL))
              OR (e.sku_id IS NOT NULL AND b.sku_id IS NOT NULL AND e.qty<>b.qty_balance) OR e.qty<0)
          OR EXISTS(SELECT 1 FROM stock_reservations r JOIN virtual_locations l ON l.id=r.stock_location_id
            WHERE r.company_id=${company} AND r.status IN ('ACTIVE','PARTIAL'))
        `
        }) AS virtual_unknown`.execute(trx)
      ).rows[0];
      const parsed = knownSchema.safeParse(row);
      if (
        !parsed.success ||
        parsed.data.stock_unknown ||
        parsed.data.document_unknown ||
        parsed.data.virtual_unknown
      )
        throw deactivationUnknown();
      if (Object.entries(parsed.data).some(([key, value]) => !key.endsWith('_unknown') && value))
        throw new AppError(
          409,
          'STATE_CONFLICT',
          'Active organization dependencies must be resolved',
          false,
          [
            {
              field: 'dependencies',
              code: 'ACTIVE_DEPENDENCIES',
              message: 'Resolve active dependencies before deactivation',
            },
          ],
        );
      // D: has no complete canonical cash/payment/receivable/payable/deposit/return/device
      // coverage or locking protocol for this organization boundary. Empty known checks
      // are NOT proof of zero obligations. No runtime flag/client COMPLETE marker can clear this.
      throw deactivationUnknown();
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        ['42P01', '42703'].includes(String(error.code))
      )
        throw deactivationUnknown();
      throw error;
    }
  }
}
