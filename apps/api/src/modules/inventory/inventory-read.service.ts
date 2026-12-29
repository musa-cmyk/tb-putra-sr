import { Inject, Injectable } from '@nestjs/common';
import type { Database } from '@tbpsr/database';
import { sql, type RawBuilder } from 'kysely';
import type { ActorContext } from '../../common/contracts.js';
import { AppError } from '../../common/contracts.js';
import { DATABASE } from '../../infrastructure/tokens.js';
import { AccessPolicyService } from '../identity-access/access-policy.service.js';

export interface Page<T> {
  items: T[];
  next: string | null;
  dataAsOf: string;
}

export interface MinimumFilters {
  pageSize: number;
  cursor?: string;
  q?: string;
  status?: 'BELOW' | 'SET' | 'UNSET';
}

export interface MinimumRow {
  sku_id: string;
  sku: string;
  product_id: string;
  product_name: string;
  category_name: string;
  base_unit_code: string;
  min_stock: string;
  on_hand: string;
  sku_version_no: number;
}

export interface BalanceFilters {
  pageSize: number;
  cursor?: string;
  q?: string;
  branchId?: string;
  warehouseId?: string;
  locationId?: string;
  skuId?: string;
  includeZero?: boolean;
  anomalyOnly?: boolean;
}

export interface LedgerFilters {
  pageSize: number;
  cursor?: string;
  q?: string;
  warehouseId?: string;
  locationId?: string;
  skuId?: string;
  movementType?: string;
  referenceType?: string;
  referenceId?: string;
  correlationId?: string;
  occurredFrom?: string;
  occurredTo?: string;
}

export interface ReconciliationFilters {
  pageSize: number;
  cursor?: string;
  sourceType?: 'TRANSFER' | 'ADJUSTMENT' | 'OPNAME';
  sourceId?: string;
  reconciliationStatus?: 'PENDING' | 'RECONCILED' | 'MISMATCH';
}

interface WarehouseScope {
  warehouseIds: string[];
  systemLocationsAllowed: boolean;
}

export interface ReservationFilters extends BalanceFilters {
  status?: 'ACTIVE' | 'PARTIAL' | 'CONSUMED' | 'RELEASED' | 'CANCELLED' | 'EXPIRED';
  transferId?: string;
}

export interface ReservationRow {
  id: string;
  sku_id: string;
  sku: string;
  base_unit_code: string;
  stock_location_id: string;
  location_code: string;
  warehouse_id: string;
  stock_transfer_id: string | null;
  stock_transfer_item_id: string | null;
  sales_order_id: string | null;
  sales_order_item_id: string | null;
  source_type: 'STOCK_TRANSFER' | 'SALES_ORDER';
  source_id: string;
  source_line_id: string;
  expires_at: Date | null;
  document_no: string;
  quantity_reserved_base: string;
  quantity_consumed_base: string;
  quantity_remaining_base: string;
  status: string;
  version_no: number;
  created_at: Date;
  updated_at: Date;
}

export interface BalanceRow {
  company_id: string;
  sku_id: string;
  sku: string;
  product_id: string;
  product_code: string;
  product_name: string;
  base_unit_id: string;
  base_unit_code: string;
  base_unit_name: string;
  stock_location_id: string;
  location_code: string;
  location_name: string;
  location_type: string;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  on_hand: string;
  reserved: string;
  available: string;
  negative_stock_anomaly: boolean;
  version_no: number;
  last_ledger_id: string | null;
  updated_at: Date;
}

export interface LedgerRow {
  id: string;
  inventory_posting_id: string;
  sequence_no: number;
  occurred_at: Date;
  posted_at: Date;
  correlation_id: string;
  sku_id: string;
  sku: string;
  product_code: string;
  product_name: string;
  stock_location_id: string;
  location_code: string;
  location_name: string;
  location_type: string;
  branch_id: string | null;
  warehouse_id: string | null;
  movement_type: string;
  qty_delta_base: string;
  balance_after_base: string;
  reason_code_id: string | null;
  posting_type: string;
  reference_type: string;
  reference_id: string;
  reference_line_id: string | null;
  reversal_of_id: string | null;
}

export interface SummaryRow {
  sku_id: string;
  sku: string;
  product_id: string;
  product_code: string;
  product_name: string;
  base_unit_id: string;
  base_unit_code: string;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  location_type: string;
  on_hand: string;
  reserved: string;
  available: string;
  in_transit: string;
  negative_stock_anomaly: boolean;
  open_discrepancy_count: number;
}

export interface ReconciliationRow {
  source_type: 'TRANSFER' | 'ADJUSTMENT' | 'OPNAME';
  source_id: string;
  document_no: string;
  workflow_status: string;
  source_warehouse_id: string;
  destination_warehouse_id: string | null;
  posting_ids: string[];
  posting_count: number;
  ledger_count: number;
  document_quantity: string;
  ledger_quantity: string;
  unresolved_discrepancy_count: number;
  reconciliation_status: 'PENDING' | 'RECONCILED' | 'MISMATCH';
  updated_at: Date;
}

@Injectable()
export class InventoryReadService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: AccessPolicyService,
  ) {}

  async reservations(
    actor: ActorContext,
    filters: ReservationFilters,
  ): Promise<Page<ReservationRow>> {
    await this.requirePermission(actor, 'inventory.reservation.read');
    const scope = await this.warehouseScope(actor);
    const conditions: RawBuilder<boolean>[] = [this.locationScope('location', scope)];
    if (filters.branchId) conditions.push(sql<boolean>`location.branch_id=${filters.branchId}`);
    if (filters.warehouseId)
      conditions.push(sql<boolean>`location.warehouse_id=${filters.warehouseId}`);
    if (filters.locationId)
      conditions.push(sql<boolean>`reservation.stock_location_id=${filters.locationId}`);
    if (filters.skuId) conditions.push(sql<boolean>`reservation.sku_id=${filters.skuId}`);
    if (filters.transferId)
      conditions.push(sql<boolean>`reservation.stock_transfer_id=${filters.transferId}`);
    if (filters.status) conditions.push(sql<boolean>`reservation.status=${filters.status}`);
    if (filters.q) {
      const search = `%${filters.q.trim()}%`;
      conditions.push(
        sql<boolean>`(sku.sku ILIKE ${search} OR transfer.document_no ILIKE ${search} OR sale.document_no ILIKE ${search})`,
      );
    }
    if (filters.cursor) {
      const cursor = this.decodeCursor<{ at: string; id: string }>(filters.cursor, ['at', 'id']);
      conditions.push(
        sql<boolean>`(reservation.updated_at,reservation.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`,
      );
    }
    const result = await sql<ReservationRow>`SELECT reservation.id,reservation.sku_id,sku.sku,
      unit.code AS base_unit_code,reservation.stock_location_id,location.code AS location_code,
      location.warehouse_id,reservation.stock_transfer_id,reservation.stock_transfer_item_id,
      reservation.sales_order_id,reservation.sales_order_item_id,reservation.source_type,reservation.source_id,reservation.source_line_id,reservation.expires_at,
      coalesce(transfer.document_no,sale.document_no) document_no,
      reservation.quantity_reserved_base::text,reservation.quantity_consumed_base::text,
      (CASE WHEN reservation.status IN ('ACTIVE','PARTIAL') THEN reservation.quantity_reserved_base-reservation.quantity_consumed_base ELSE 0 END)::numeric(19,4)::text AS quantity_remaining_base,
      reservation.status,reservation.version_no,reservation.created_at,reservation.updated_at
      FROM stock_reservations reservation
      JOIN product_skus sku ON sku.company_id=reservation.company_id AND sku.id=reservation.sku_id
      JOIN units unit ON unit.company_id=sku.company_id AND unit.id=sku.base_unit_id
      JOIN stock_locations location ON location.company_id=reservation.company_id AND location.id=reservation.stock_location_id
      LEFT JOIN stock_transfers transfer ON transfer.company_id=reservation.company_id AND transfer.id=reservation.stock_transfer_id
      LEFT JOIN sales_orders sale ON sale.company_id=reservation.company_id AND sale.id=reservation.sales_order_id
      WHERE reservation.company_id=${actor.companyId} AND ${sql.join(conditions, sql` AND `)}
      ORDER BY reservation.updated_at DESC,reservation.id DESC LIMIT ${filters.pageSize + 1}`.execute(
      this.db,
    );
    const rows = result.rows.slice(0, filters.pageSize);
    const last = rows.at(-1);
    return {
      items: rows,
      next:
        result.rows.length > filters.pageSize && last
          ? this.encodeCursor({ at: last.updated_at.toISOString(), id: last.id })
          : null,
      dataAsOf: await this.databaseTime(),
    };
  }

  async balances(actor: ActorContext, filters: BalanceFilters): Promise<Page<BalanceRow>> {
    await this.requirePermission(actor, 'inventory.balance.read');
    const scope = await this.warehouseScope(actor);
    const cursor = filters.cursor
      ? this.decodeCursor<{ at: string; sku: string; location: string }>(filters.cursor, [
          'at',
          'sku',
          'location',
        ])
      : null;
    const conditions: RawBuilder<boolean>[] = [this.locationScope('location', scope)];
    if (filters.q) {
      const q = `%${filters.q.trim()}%`;
      conditions.push(
        sql<boolean>`(sku.sku ILIKE ${q} OR product.code ILIKE ${q} OR product.name ILIKE ${q})`,
      );
    }
    if (filters.branchId) conditions.push(sql<boolean>`location.branch_id=${filters.branchId}`);
    if (filters.warehouseId)
      conditions.push(sql<boolean>`location.warehouse_id=${filters.warehouseId}`);
    if (filters.locationId)
      conditions.push(sql<boolean>`balance.stock_location_id=${filters.locationId}`);
    if (filters.skuId) conditions.push(sql<boolean>`balance.sku_id=${filters.skuId}`);
    if (!filters.includeZero)
      conditions.push(sql<boolean>`(balance.qty_balance<>0 OR balance.reserved_qty<>0)`);
    if (filters.anomalyOnly)
      conditions.push(sql<boolean>`(balance.qty_balance<0 OR balance.available_qty<0)`);
    if (cursor)
      conditions.push(
        sql<boolean>`(balance.updated_at,balance.sku_id,balance.stock_location_id)<(${cursor.at}::timestamptz,${cursor.sku}::uuid,${cursor.location}::uuid)`,
      );

    const result = await sql<BalanceRow>`SELECT balance.company_id,balance.sku_id,sku.sku,
      product.id AS product_id,product.code AS product_code,product.name AS product_name,
      unit.id AS base_unit_id,unit.code AS base_unit_code,unit.name AS base_unit_name,
      location.id AS stock_location_id,location.code AS location_code,location.name AS location_name,
      location.location_type,location.branch_id,branch.code AS branch_code,branch.name AS branch_name,
      location.warehouse_id,warehouse.code AS warehouse_code,warehouse.name AS warehouse_name,
      balance.qty_balance::text AS on_hand,balance.reserved_qty::text AS reserved,
      balance.available_qty::text AS available,
      (balance.qty_balance<0 OR balance.available_qty<0) AS negative_stock_anomaly,
      balance.version_no,balance.last_ledger_id,balance.updated_at
      FROM stock_balances balance
      JOIN product_skus sku ON sku.company_id=balance.company_id AND sku.id=balance.sku_id
        AND sku.active=true AND sku.deleted_at IS NULL
      JOIN products product ON product.company_id=sku.company_id AND product.id=sku.product_id
        AND product.active=true AND product.deleted_at IS NULL
      JOIN units unit ON unit.company_id=sku.company_id AND unit.id=sku.base_unit_id
        AND unit.active=true AND unit.deleted_at IS NULL
      JOIN stock_locations location ON location.company_id=balance.company_id
        AND location.id=balance.stock_location_id AND location.active=true AND location.deleted_at IS NULL
      LEFT JOIN branches branch ON branch.company_id=location.company_id AND branch.id=location.branch_id
      LEFT JOIN warehouses warehouse ON warehouse.company_id=location.company_id AND warehouse.id=location.warehouse_id
      WHERE balance.company_id=${actor.companyId} AND ${sql.join(conditions, sql` AND `)}
      ORDER BY balance.updated_at DESC,balance.sku_id DESC,balance.stock_location_id DESC
      LIMIT ${filters.pageSize + 1}`.execute(this.db);
    const rows = result.rows.slice(0, filters.pageSize);
    return {
      items: rows,
      next:
        result.rows.length > filters.pageSize && rows.at(-1)
          ? this.encodeCursor({
              at: rows.at(-1)!.updated_at.toISOString(),
              sku: rows.at(-1)!.sku_id,
              location: rows.at(-1)!.stock_location_id,
            })
          : null,
      dataAsOf: await this.databaseTime(),
    };
  }

  /**
   * DASH-01 (Owner dashboard): active SKUs with a minimum stock (min_stock_default > 0) whose
   * on-hand quantity across the warehouses the actor may see is below that minimum. Read only.
   */
  async lowStock(actor: ActorContext, limit = 20) {
    await this.requirePermission(actor, 'inventory.balance.read');
    const scope = await this.warehouseScope(actor);
    const rows = (
      await sql<{
        sku_id: string;
        sku: string;
        product_name: string;
        base_unit_code: string;
        min_stock: string;
        on_hand: string;
        total: number;
      }>`WITH visible AS (${this.visibleStock(actor, scope)}),
        low AS (
          SELECT sku.id sku_id,sku.sku,product.name product_name,unit.code base_unit_code,
            sku.min_stock_default min_stock,coalesce(visible.qty,0) on_hand
          FROM product_skus sku
          JOIN products product ON product.company_id=sku.company_id AND product.id=sku.product_id
            AND product.active=true AND product.deleted_at IS NULL
          JOIN units unit ON unit.company_id=sku.company_id AND unit.id=sku.base_unit_id
          LEFT JOIN visible ON visible.sku_id=sku.id
          WHERE sku.company_id=${actor.companyId} AND sku.active=true AND sku.deleted_at IS NULL
            AND sku.min_stock_default>0 AND coalesce(visible.qty,0)<sku.min_stock_default)
        SELECT sku_id,sku,product_name,base_unit_code,min_stock::text,on_hand::text,
          (count(*) OVER ())::int total
        FROM low ORDER BY on_hand/min_stock,sku LIMIT ${limit}`.execute(this.db)
    ).rows;
    return {
      total: rows[0]?.total ?? 0,
      items: rows.map(({ total: _total, ...row }) => row),
      dataAsOf: await this.databaseTime(),
    };
  }

  /** STOK-MIN-01: every active SKU with its minimum and the stock the actor may see. Read only. */
  async minimums(actor: ActorContext, filters: MinimumFilters): Promise<Page<MinimumRow>> {
    await this.requirePermission(actor, 'inventory.balance.read');
    const scope = await this.warehouseScope(actor);
    // Rows below their minimum come first, then by name.
    const enough = sql<boolean>`(coalesce(visible.qty,0)>=sku.min_stock_default)`;
    const conditions: RawBuilder<boolean>[] = [];
    if (filters.q) {
      const q = `%${filters.q.trim()}%`;
      conditions.push(
        sql<boolean>`(sku.sku ILIKE ${q} OR product.code ILIKE ${q} OR product.name ILIKE ${q})`,
      );
    }
    if (filters.status === 'UNSET') conditions.push(sql<boolean>`sku.min_stock_default=0`);
    else if (filters.status) conditions.push(sql<boolean>`sku.min_stock_default>0`);
    if (filters.status === 'BELOW') conditions.push(sql<boolean>`NOT ${enough}`);
    if (filters.cursor) {
      const cursor = this.decodeCursor<{ enough: string; name: string; id: string }>(
        filters.cursor,
        ['enough', 'name', 'id'],
      );
      conditions.push(
        sql<boolean>`(${enough},product.name,sku.id)>(${cursor.enough}::boolean,${cursor.name},${cursor.id}::uuid)`,
      );
    }
    const found = (
      await sql<
        MinimumRow & { enough: boolean }
      >`WITH visible AS (${this.visibleStock(actor, scope)})
        SELECT sku.id sku_id,sku.sku,product.id product_id,product.name product_name,
          category.name category_name,unit.code base_unit_code,sku.min_stock_default::text min_stock,
          coalesce(visible.qty,0)::text on_hand,sku.version_no sku_version_no,
          ${enough} enough
        FROM product_skus sku
        JOIN products product ON product.company_id=sku.company_id AND product.id=sku.product_id
          AND product.active=true AND product.deleted_at IS NULL
        JOIN categories category ON category.company_id=product.company_id AND category.id=product.category_id
        JOIN units unit ON unit.company_id=sku.company_id AND unit.id=sku.base_unit_id
        LEFT JOIN visible ON visible.sku_id=sku.id
        WHERE sku.company_id=${actor.companyId} AND sku.active=true AND sku.deleted_at IS NULL
          ${conditions.length ? sql`AND ${sql.join(conditions, sql` AND `)}` : sql``}
        ORDER BY enough,product.name,sku.id LIMIT ${filters.pageSize + 1}`.execute(this.db)
    ).rows;
    const items = found.slice(0, filters.pageSize);
    const last = items.at(-1);
    return {
      items: items.map(({ enough: _enough, ...row }) => row),
      next:
        found.length > filters.pageSize && last
          ? this.encodeCursor({
              enough: String(last.enough),
              name: last.product_name,
              id: last.sku_id,
            })
          : null,
      dataAsOf: await this.databaseTime(),
    };
  }

  async ledger(actor: ActorContext, filters: LedgerFilters): Promise<Page<LedgerRow>> {
    await this.requirePermission(actor, 'inventory.ledger.read');
    const scope = await this.warehouseScope(actor);
    const cursor = filters.cursor
      ? this.decodeCursor<{ at: string; id: string }>(filters.cursor, ['at', 'id'])
      : null;
    const conditions: RawBuilder<boolean>[] = [];
    if (filters.q) {
      const q = `%${filters.q.trim()}%`;
      conditions.push(
        sql<boolean>`(entry.sku ILIKE ${q} OR entry.product_code ILIKE ${q} OR entry.product_name ILIKE ${q})`,
      );
    }
    if (filters.warehouseId)
      conditions.push(sql<boolean>`entry.warehouse_id=${filters.warehouseId}`);
    if (filters.locationId)
      conditions.push(sql<boolean>`entry.stock_location_id=${filters.locationId}`);
    if (filters.skuId) conditions.push(sql<boolean>`entry.sku_id=${filters.skuId}`);
    if (filters.movementType)
      conditions.push(sql<boolean>`entry.movement_type=${filters.movementType}`);
    if (filters.referenceType)
      conditions.push(sql<boolean>`entry.reference_type=${filters.referenceType}`);
    if (filters.referenceId)
      conditions.push(sql<boolean>`entry.reference_id=${filters.referenceId}`);
    if (filters.correlationId)
      conditions.push(sql<boolean>`entry.correlation_id=${filters.correlationId}`);
    if (filters.occurredFrom)
      conditions.push(sql<boolean>`entry.occurred_at>=${filters.occurredFrom}::timestamptz`);
    if (filters.occurredTo)
      conditions.push(sql<boolean>`entry.occurred_at<=${filters.occurredTo}::timestamptz`);
    if (cursor)
      conditions.push(
        sql<boolean>`(entry.occurred_at,entry.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`,
      );
    const filtered = conditions.length ? sql`AND ${sql.join(conditions, sql` AND `)}` : sql``;

    const result = await sql<LedgerRow>`WITH entry AS (
      SELECT ledger.id,ledger.inventory_posting_id,ledger.sequence_no,ledger.occurred_at,
        ledger.posted_at,ledger.correlation_id,ledger.sku_id,sku.sku,product.code AS product_code,
        product.name AS product_name,ledger.stock_location_id,location.code AS location_code,
        location.name AS location_name,location.location_type,location.branch_id,location.warehouse_id,
        ledger.movement_type,ledger.qty_delta_base::text,
        sum(ledger.qty_delta_base) OVER(PARTITION BY ledger.company_id,ledger.sku_id,ledger.stock_location_id
          ORDER BY ledger.occurred_at,ledger.id ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::text AS balance_after_base,
        ledger.reason_code_id,posting.posting_type,ledger.reference_type,ledger.reference_id,
        ledger.reference_line_id,posting.reversal_of_id
      FROM inventory_ledger ledger
      JOIN inventory_postings posting ON posting.company_id=ledger.company_id AND posting.id=ledger.inventory_posting_id
      JOIN product_skus sku ON sku.company_id=ledger.company_id AND sku.id=ledger.sku_id
      JOIN products product ON product.company_id=sku.company_id AND product.id=sku.product_id
      JOIN stock_locations location ON location.company_id=ledger.company_id AND location.id=ledger.stock_location_id
      WHERE ledger.company_id=${actor.companyId} AND ${this.locationScope('location', scope)}
    ) SELECT * FROM entry WHERE true ${filtered}
      ORDER BY occurred_at DESC,id DESC LIMIT ${filters.pageSize + 1}`.execute(this.db);
    const rows = result.rows.slice(0, filters.pageSize);
    return {
      items: rows,
      next:
        result.rows.length > filters.pageSize && rows.at(-1)
          ? this.encodeCursor({ at: rows.at(-1)!.occurred_at.toISOString(), id: rows.at(-1)!.id })
          : null,
      dataAsOf: await this.databaseTime(),
    };
  }

  async summary(actor: ActorContext, filters: BalanceFilters): Promise<Page<SummaryRow>> {
    await this.requirePermission(actor, 'inventory.balance.read');
    const scope = await this.warehouseScope(actor);
    const cursor = filters.cursor
      ? this.decodeCursor<{ sku: string; dimension: string }>(filters.cursor, ['sku', 'dimension'])
      : null;
    const conditions: RawBuilder<boolean>[] = [this.locationScope('location', scope)];
    if (filters.q) {
      const q = `%${filters.q.trim()}%`;
      conditions.push(
        sql<boolean>`(sku.sku ILIKE ${q} OR product.code ILIKE ${q} OR product.name ILIKE ${q})`,
      );
    }
    if (filters.warehouseId)
      conditions.push(sql<boolean>`location.warehouse_id=${filters.warehouseId}`);
    if (filters.skuId) conditions.push(sql<boolean>`balance.sku_id=${filters.skuId}`);
    if (!filters.includeZero)
      conditions.push(sql<boolean>`(balance.qty_balance<>0 OR balance.reserved_qty<>0)`);
    const having: RawBuilder<boolean>[] = [];
    if (filters.anomalyOnly)
      having.push(sql<boolean>`bool_or(balance.qty_balance<0 OR balance.available_qty<0)`);
    if (cursor)
      having.push(
        sql<boolean>`(balance.sku_id::text,COALESCE(location.warehouse_id::text,location.location_type))>(${cursor.sku},${cursor.dimension})`,
      );
    const havingFilter = having.length ? sql`HAVING ${sql.join(having, sql` AND `)}` : sql``;
    const result = await sql<SummaryRow>`WITH discrepancies AS (
      SELECT item.sku_id,count(*) FILTER(WHERE discrepancy.status<>'RESOLVED')::int AS open_count
      FROM transfer_discrepancies discrepancy
      JOIN stock_transfer_items item ON item.company_id=discrepancy.company_id AND item.id=discrepancy.stock_transfer_item_id
      JOIN stock_transfers transfer ON transfer.company_id=discrepancy.company_id AND transfer.id=discrepancy.stock_transfer_id
      WHERE discrepancy.company_id=${actor.companyId}
        AND (${this.transferScope(scope)}) GROUP BY item.sku_id
    ) SELECT balance.sku_id,sku.sku,product.id AS product_id,product.code AS product_code,
      product.name AS product_name,unit.id AS base_unit_id,unit.code AS base_unit_code,
      location.warehouse_id,warehouse.code AS warehouse_code,warehouse.name AS warehouse_name,
      CASE WHEN location.warehouse_id IS NULL THEN location.location_type ELSE 'WAREHOUSE' END AS location_type,
      sum(balance.qty_balance)::text AS on_hand,sum(balance.reserved_qty)::text AS reserved,
      sum(balance.available_qty)::text AS available,
      sum(CASE WHEN location.location_type='IN_TRANSIT' THEN balance.qty_balance ELSE 0 END)::text AS in_transit,
      bool_or(balance.qty_balance<0 OR balance.available_qty<0) AS negative_stock_anomaly,
      COALESCE(max(discrepancies.open_count),0)::int AS open_discrepancy_count
      FROM stock_balances balance
      JOIN product_skus sku ON sku.company_id=balance.company_id AND sku.id=balance.sku_id
        AND sku.active=true AND sku.deleted_at IS NULL
      JOIN products product ON product.company_id=sku.company_id AND product.id=sku.product_id
        AND product.active=true AND product.deleted_at IS NULL
      JOIN units unit ON unit.company_id=sku.company_id AND unit.id=sku.base_unit_id
      JOIN stock_locations location ON location.company_id=balance.company_id AND location.id=balance.stock_location_id
      LEFT JOIN warehouses warehouse ON warehouse.company_id=location.company_id AND warehouse.id=location.warehouse_id
      LEFT JOIN discrepancies ON discrepancies.sku_id=balance.sku_id
      WHERE balance.company_id=${actor.companyId} AND ${sql.join(conditions, sql` AND `)}
      GROUP BY balance.sku_id,sku.sku,product.id,product.code,product.name,unit.id,unit.code,
        location.warehouse_id,warehouse.code,warehouse.name,location.location_type ${havingFilter}
      ORDER BY balance.sku_id,COALESCE(location.warehouse_id::text,location.location_type)
      LIMIT ${filters.pageSize + 1}`.execute(this.db);
    const rows = result.rows.slice(0, filters.pageSize);
    return {
      items: rows,
      next:
        result.rows.length > filters.pageSize && rows.at(-1)
          ? this.encodeCursor({
              sku: rows.at(-1)!.sku_id,
              dimension: rows.at(-1)!.warehouse_id ?? rows.at(-1)!.location_type,
            })
          : null,
      dataAsOf: await this.databaseTime(),
    };
  }

  async reconciliation(
    actor: ActorContext,
    filters: ReconciliationFilters,
  ): Promise<Page<ReconciliationRow>> {
    await this.requirePermission(actor, 'inventory.ledger.read');
    const scope = await this.warehouseScope(actor);
    const cursor = filters.cursor
      ? this.decodeCursor<{ at: string; type: string; id: string }>(filters.cursor, [
          'at',
          'type',
          'id',
        ])
      : null;
    const conditions: RawBuilder<boolean>[] = [];
    if (filters.sourceType)
      conditions.push(sql<boolean>`evidence.source_type=${filters.sourceType}`);
    if (filters.sourceId) conditions.push(sql<boolean>`evidence.source_id=${filters.sourceId}`);
    if (filters.reconciliationStatus)
      conditions.push(sql<boolean>`evidence.reconciliation_status=${filters.reconciliationStatus}`);
    if (cursor)
      conditions.push(
        sql<boolean>`(evidence.updated_at,evidence.source_type,evidence.source_id)<(${cursor.at}::timestamptz,${cursor.type},${cursor.id}::uuid)`,
      );
    const filtered = conditions.length ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

    const result = await sql<ReconciliationRow>`WITH transfer_item_totals AS (
      SELECT company_id,stock_transfer_id,sum(requested_qty_base)::numeric(19,4) AS document_quantity
      FROM stock_transfer_items WHERE company_id=${actor.companyId}
      GROUP BY company_id,stock_transfer_id
    ), transfer_posting_ids AS (
      SELECT company_id,stock_transfer_id,inventory_posting_id FROM transfer_dispatches
      WHERE company_id=${actor.companyId}
      UNION
      SELECT company_id,stock_transfer_id,inventory_posting_id FROM transfer_receipts
      WHERE company_id=${actor.companyId} AND inventory_posting_id IS NOT NULL
    ), transfer_movement_totals AS (
      SELECT posting.stock_transfer_id,count(DISTINCT posting.inventory_posting_id)::int AS posting_count,
        array_agg(DISTINCT posting.inventory_posting_id ORDER BY posting.inventory_posting_id) AS posting_ids,
        count(ledger.id)::int AS ledger_count,COALESCE(sum(ledger.qty_delta_base),0)::numeric(19,4) AS ledger_quantity
      FROM transfer_posting_ids posting
      LEFT JOIN inventory_ledger ledger ON ledger.company_id=posting.company_id
        AND ledger.inventory_posting_id=posting.inventory_posting_id
      GROUP BY posting.stock_transfer_id
    ), transfer_discrepancy_totals AS (
      SELECT stock_transfer_id,count(*) FILTER(WHERE status<>'RESOLVED')::int AS unresolved_count
      FROM transfer_discrepancies WHERE company_id=${actor.companyId} GROUP BY stock_transfer_id
    ), evidence AS (
      SELECT 'ADJUSTMENT'::text AS source_type,adjustment.id AS source_id,adjustment.document_no,
        adjustment.status AS workflow_status,adjustment.warehouse_id AS source_warehouse_id,
        NULL::uuid AS destination_warehouse_id,
        COALESCE(array_agg(DISTINCT item.inventory_posting_id) FILTER(WHERE item.inventory_posting_id IS NOT NULL),'{}'::uuid[]) AS posting_ids,
        count(DISTINCT item.inventory_posting_id)::int AS posting_count,
        count(item.inventory_ledger_id)::int AS ledger_count,
        COALESCE(sum(item.qty_delta_base),0)::text AS document_quantity,
        COALESCE(sum(ledger.qty_delta_base),0)::text AS ledger_quantity,0::int AS unresolved_discrepancy_count,
        CASE WHEN adjustment.status<>'POSTED' THEN 'PENDING'
          WHEN count(item.id)=count(item.inventory_ledger_id)
            AND COALESCE(sum(item.qty_delta_base),0)=COALESCE(sum(ledger.qty_delta_base),0)
          THEN 'RECONCILED' ELSE 'MISMATCH' END::text AS reconciliation_status,
        adjustment.updated_at
      FROM stock_adjustments adjustment
      JOIN stock_adjustment_items item ON item.company_id=adjustment.company_id AND item.stock_adjustment_id=adjustment.id
      LEFT JOIN inventory_ledger ledger ON ledger.company_id=item.company_id AND ledger.id=item.inventory_ledger_id
      WHERE adjustment.company_id=${actor.companyId}
        AND adjustment.warehouse_id IN (${this.warehouseList(scope.warehouseIds)})
      GROUP BY adjustment.id
      UNION ALL
      SELECT 'OPNAME',opname.id,opname.document_no,opname.status,opname.warehouse_id,NULL::uuid,
        CASE WHEN opname.inventory_posting_id IS NULL THEN '{}'::uuid[] ELSE ARRAY[opname.inventory_posting_id] END,
        count(DISTINCT opname.inventory_posting_id)::int,count(item.inventory_ledger_id)::int,
        COALESCE(sum(item.variance_qty_base),0)::text,COALESCE(sum(ledger.qty_delta_base),0)::text,0::int,
        CASE WHEN opname.status<>'POSTED' THEN 'PENDING'
          WHEN opname.inventory_posting_id IS NOT NULL AND count(item.id)=count(item.inventory_ledger_id)
            AND COALESCE(sum(item.variance_qty_base),0)=COALESCE(sum(ledger.qty_delta_base),0)
          THEN 'RECONCILED' ELSE 'MISMATCH' END,opname.updated_at
      FROM stock_opnames opname
      JOIN stock_opname_items item ON item.company_id=opname.company_id AND item.stock_opname_id=opname.id
      LEFT JOIN inventory_ledger ledger ON ledger.company_id=item.company_id AND ledger.id=item.inventory_ledger_id
      WHERE opname.company_id=${actor.companyId}
        AND opname.warehouse_id IN (${this.warehouseList(scope.warehouseIds)})
      GROUP BY opname.id
      UNION ALL
      SELECT 'TRANSFER',transfer.id,transfer.document_no,transfer.status,transfer.source_warehouse_id,
        transfer.destination_warehouse_id,COALESCE(movement.posting_ids,'{}'::uuid[]),COALESCE(movement.posting_count,0),
        COALESCE(movement.ledger_count,0),item.document_quantity::text,
        COALESCE(movement.ledger_quantity,0)::text,COALESCE(discrepancy.unresolved_count,0),
        CASE WHEN transfer.status<>'COMPLETED' THEN 'PENDING'
          WHEN COALESCE(discrepancy.unresolved_count,0)=0
            AND COALESCE(movement.posting_count,0)>0 AND COALESCE(movement.ledger_count,0)>0
            AND COALESCE(movement.ledger_quantity,0)=0 THEN 'RECONCILED' ELSE 'MISMATCH' END,
        transfer.updated_at
      FROM stock_transfers transfer
      JOIN transfer_item_totals item ON item.company_id=transfer.company_id AND item.stock_transfer_id=transfer.id
      LEFT JOIN transfer_movement_totals movement ON movement.stock_transfer_id=transfer.id
      LEFT JOIN transfer_discrepancy_totals discrepancy ON discrepancy.stock_transfer_id=transfer.id
      WHERE transfer.company_id=${actor.companyId} AND (${this.transferScope(scope)})
    ) SELECT * FROM evidence ${filtered}
      ORDER BY updated_at DESC,source_type DESC,source_id DESC LIMIT ${filters.pageSize + 1}`.execute(
      this.db,
    );
    const rows = result.rows.slice(0, filters.pageSize);
    return {
      items: rows,
      next:
        result.rows.length > filters.pageSize && rows.at(-1)
          ? this.encodeCursor({
              at: rows.at(-1)!.updated_at.toISOString(),
              type: rows.at(-1)!.source_type,
              id: rows.at(-1)!.source_id,
            })
          : null,
      dataAsOf: await this.databaseTime(),
    };
  }

  private async requirePermission(actor: ActorContext, permission: string): Promise<void> {
    if (!(await this.access.hasPermission(actor, permission)))
      throw new AppError(403, 'FORBIDDEN', 'Operation is not permitted');
  }

  private async warehouseScope(actor: ActorContext): Promise<WarehouseScope> {
    const scopes = await this.access.scopes(actor);
    const warehouses = await sql<{
      id: string;
      branch_id: string;
    }>`SELECT id,branch_id FROM warehouses
      WHERE company_id=${actor.companyId} AND active=true AND deleted_at IS NULL`.execute(this.db);
    const warehouseIds = warehouses.rows
      .filter((row) => this.access.isContextAllowed(scopes, actor.companyId, row.branch_id, row.id))
      .map((row) => row.id);
    const companyAllowed = this.access.isContextAllowed(scopes, actor.companyId);
    const narrowerDeny = scopes.some(
      (scope) => scope.effect === 'DENY' && scope.scope_type !== 'COMPANY',
    );
    return { warehouseIds, systemLocationsAllowed: companyAllowed && !narrowerDeny };
  }

  /** On-hand quantity per SKU in the locations the actor may see. */
  private visibleStock(actor: ActorContext, scope: WarehouseScope): RawBuilder<unknown> {
    return sql`SELECT balance.sku_id,sum(balance.qty_balance) qty FROM stock_balances balance
      JOIN stock_locations location ON location.company_id=balance.company_id
        AND location.id=balance.stock_location_id AND location.active=true AND location.deleted_at IS NULL
      WHERE balance.company_id=${actor.companyId} AND ${this.locationScope('location', scope)}
      GROUP BY balance.sku_id`;
  }

  private locationScope(alias: 'location', scope: WarehouseScope): RawBuilder<boolean> {
    const warehouses = this.warehouseList(scope.warehouseIds);
    return scope.systemLocationsAllowed
      ? sql<boolean>`(${sql.ref(`${alias}.warehouse_id`)} IN (${warehouses}) OR ${sql.ref(`${alias}.warehouse_id`)} IS NULL)`
      : sql<boolean>`${sql.ref(`${alias}.warehouse_id`)} IN (${warehouses})`;
  }

  private transferScope(scope: WarehouseScope): RawBuilder<boolean> {
    const warehouses = this.warehouseList(scope.warehouseIds);
    return sql<boolean>`(transfer.source_warehouse_id IN (${warehouses}) OR transfer.destination_warehouse_id IN (${warehouses}))`;
  }

  private warehouseList(ids: string[]): RawBuilder<unknown> {
    return ids.length ? sql.join(ids.map((id) => sql`${id}::uuid`)) : sql`NULL::uuid`;
  }

  private databaseTime(): Promise<string> {
    return sql<{ now: Date }>`SELECT now() AS now`
      .execute(this.db)
      .then((result) => result.rows[0]!.now.toISOString());
  }

  private encodeCursor(value: object): string {
    return Buffer.from(JSON.stringify(value)).toString('base64url');
  }

  private decodeCursor<T extends object>(value: string, keys: string[]): T {
    try {
      const decoded = JSON.parse(Buffer.from(value, 'base64url').toString()) as T;
      if (!decoded || typeof decoded !== 'object') throw new Error('invalid cursor');
      const record = decoded as Record<string, unknown>;
      if (keys.some((key) => typeof record[key] !== 'string' || record[key] === ''))
        throw new Error('invalid cursor');
      if (typeof record.at === 'string' && Number.isNaN(Date.parse(record.at)))
        throw new Error('invalid cursor');
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
      for (const key of ['id', 'sku', 'location'])
        if (typeof record[key] === 'string' && !uuid.test(record[key]))
          throw new Error('invalid cursor');
      return decoded;
    } catch {
      throw AppError.validation('cursor', 'INVALID_CURSOR', 'Cursor is invalid');
    }
  }
}
