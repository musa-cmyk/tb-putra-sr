import { Injectable } from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '@tbpsr/database';
import { AppError } from '../../common/contracts.js';
import { MAX_PAIRS, type Capture, type RunScope } from './reconciliation.schemas.js';

@Injectable()
export class InventoryReconciliationReader {
  async capture(
    trx: Transaction<DatabaseSchema>,
    companyId: string,
    branchId: string,
    scope: RunScope,
  ): Promise<Capture> {
    // Called only by the service's repeatable-read completion transaction after
    // fresh authority/target checks. No paging of a live HTTP source is involved.
    const cte = sql`WITH locations AS (
      SELECT id FROM stock_locations WHERE company_id=${companyId}::uuid
        AND warehouse_id=${scope.warehouse_id}::uuid AND branch_id=${branchId}::uuid
        ${scope.location_id ? sql`AND id=${scope.location_id}::uuid` : sql``}
    ), ledger AS (
      SELECT l.sku_id,l.stock_location_id,count(*)::int ledger_entries,
        sum(l.qty_delta_base)::numeric(19,4)::text ledger_on_hand
      FROM inventory_ledger l JOIN locations loc ON loc.id=l.stock_location_id
      WHERE l.company_id=${companyId}::uuid ${scope.sku_id ? sql`AND l.sku_id=${scope.sku_id}::uuid` : sql``}
      GROUP BY l.sku_id,l.stock_location_id
    ), cache AS (
      SELECT b.sku_id,b.stock_location_id,b.qty_balance::text cache_on_hand
      FROM stock_balances b JOIN locations loc ON loc.id=b.stock_location_id
      WHERE b.company_id=${companyId}::uuid ${scope.sku_id ? sql`AND b.sku_id=${scope.sku_id}::uuid` : sql``}
    ), keys AS (
      SELECT sku_id,stock_location_id FROM ledger UNION SELECT sku_id,stock_location_id FROM cache
    )`;
    const rows = (
      await sql<Capture['rows'][number]>`${cte}
      SELECT keys.sku_id,keys.stock_location_id,sku.base_unit_id,
        COALESCE(ledger.ledger_entries,0) ledger_entries,ledger.ledger_on_hand,cache.cache_on_hand
      FROM keys LEFT JOIN ledger USING(sku_id,stock_location_id)
      LEFT JOIN cache USING(sku_id,stock_location_id)
      LEFT JOIN product_skus sku ON sku.company_id=${companyId}::uuid AND sku.id=keys.sku_id
      ORDER BY keys.sku_id,keys.stock_location_id LIMIT ${MAX_PAIRS + 1}`.execute(trx)
    ).rows;
    if (rows.length > MAX_PAIRS)
      throw new AppError(409, 'RESULT_LIMIT_EXCEEDED', 'Persempit filter rekonsiliasi');
    const control = (
      await sql<Capture['control']>`${cte}
      SELECT (SELECT count(*)::int FROM keys) pair_count,
        (SELECT COALESCE(sum(ledger_entries),0)::int FROM ledger) ledger_entries,
        (SELECT count(*)::int FROM cache) cache_rows`.execute(trx)
    ).rows[0];
    const time = (
      await sql<{ captured_at: Date }>`SELECT transaction_timestamp() captured_at`.execute(trx)
    ).rows[0];
    if (!control || !time)
      throw new AppError(409, 'SOURCE_INCOMPLETE', 'Kontrol capture belum tersedia');
    return {
      company_id: companyId,
      branch_id: branchId,
      warehouse_id: scope.warehouse_id,
      captured_at: time.captured_at.toISOString(),
      rows,
      control,
    };
  }
}
