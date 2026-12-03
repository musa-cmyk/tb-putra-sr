import type { DatabaseSchema } from '@tbpsr/database';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import { AppError } from '../../common/contracts.js';
import type { InventoryPostingCommand } from './inventory-posting.service.js';

interface TransferOrganizations {
  company_id: string;
  source_branch_id: string;
  source_warehouse_id: string;
  destination_branch_id: string;
  destination_warehouse_id: string;
}

// Called with the locked canonical transfer and every posting line, before any
// reservation/ledger/event write. Never accept organization bindings from a body.
// Re-entering the posting engine is safe only because all its balance keys are
// already held before either warehouse barrier (including virtual-only posts).
export async function lockTransferPostingOrganizations(
  trx: Transaction<DatabaseSchema>,
  companyId: string,
  transfer: TransferOrganizations,
  commands: readonly InventoryPostingCommand[],
): Promise<void> {
  if (transfer.company_id !== companyId)
    throw new AppError(404, 'RESOURCE_NOT_FOUND', 'Transfer not found');
  const balanceKeys = [
    ...new Set(
      commands.map(
        (line) => `inventory-balance:${companyId}:${line.stock_location_id}:${line.sku_id}`,
      ),
    ),
  ].sort();
  for (const key of balanceKeys)
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`.execute(trx);

  const warehouses = [
    ...new Set([transfer.source_warehouse_id, transfer.destination_warehouse_id]),
  ].sort();
  for (const warehouse of warehouses)
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`inventory-warehouse:${companyId}:${warehouse}`},0))`.execute(
      trx,
    );
  const parents = await sql<{ id: string }>`SELECT warehouse.id FROM warehouses warehouse
    JOIN branches branch ON branch.company_id=warehouse.company_id AND branch.id=warehouse.branch_id
    WHERE warehouse.company_id=${companyId}
      AND ((warehouse.id=${transfer.source_warehouse_id} AND warehouse.branch_id=${transfer.source_branch_id})
        OR (warehouse.id=${transfer.destination_warehouse_id} AND warehouse.branch_id=${transfer.destination_branch_id}))
      AND warehouse.active=true AND warehouse.deleted_at IS NULL AND branch.active=true AND branch.deleted_at IS NULL
    ORDER BY warehouse.id FOR SHARE OF warehouse,branch`.execute(trx);
  if (
    parents.rows.length !== warehouses.length ||
    warehouses.some((id) => !parents.rows.some((row) => row.id === id))
  )
    throw new AppError(
      409,
      'STATE_CONFLICT',
      'Active transfer warehouse references are unavailable',
    );

  const checked = new Set<string>();
  for (const line of [...commands].sort((a, b) =>
    a.stock_location_id.localeCompare(b.stock_location_id),
  )) {
    const checkKey = `${line.posting_type}:${line.movement_type}:${line.stock_location_id}`;
    if (checked.has(checkKey)) continue;
    checked.add(checkKey);
    const transit = sql`location.location_type='IN_TRANSIT' AND location.warehouse_id IS NULL AND location.branch_id IS NULL`;
    // Canonical quarantine may be company-level or tied to the destination branch.
    const quarantine = sql`location.location_type='QUARANTINE' AND location.warehouse_id IS NULL
      AND (location.branch_id IS NULL OR location.branch_id=${transfer.destination_branch_id})`;
    const source = sql`location.location_type='WAREHOUSE' AND location.warehouse_id=${transfer.source_warehouse_id} AND location.branch_id=${transfer.source_branch_id}`;
    const destination = sql`location.location_type='WAREHOUSE' AND location.warehouse_id=${transfer.destination_warehouse_id} AND location.branch_id=${transfer.destination_branch_id}`;
    let role: RawBuilder<unknown> | null = null;
    // DLV-07: a delivery dispatch leaves the source warehouse for the company IN_TRANSIT location.
    if (line.posting_type === 'TRANSFER_DISPATCH' || line.posting_type === 'DELIVERY_DISPATCH')
      role =
        line.movement_type === 'TRANSFER_OUT'
          ? source
          : line.movement_type === 'TRANSFER_IN'
            ? transit
            : null;
    // DLV-10: undelivered goods come back from IN_TRANSIT to the source warehouse.
    else if (line.posting_type === 'DELIVERY_RETURN')
      role =
        line.movement_type === 'TRANSFER_OUT'
          ? transit
          : line.movement_type === 'TRANSFER_IN'
            ? source
            : null;
    else if (line.posting_type === 'TRANSFER_RECEIPT')
      role =
        line.movement_type === 'TRANSFER_OUT'
          ? transit
          : line.movement_type === 'TRANSFER_IN'
            ? sql`((${destination}) OR (${quarantine}))`
            : null;
    else if (line.posting_type === 'TRANSFER_DISCREPANCY')
      role =
        line.movement_type === 'TRANSFER_OUT'
          ? transit
          : line.movement_type === 'TRANSFER_IN'
            ? quarantine
            : null;
    if (!role)
      throw new AppError(409, 'STATE_CONFLICT', 'Transfer posting location role is invalid');
    const locations = await sql<{ id: string }>`SELECT location.id FROM stock_locations location
      WHERE location.company_id=${companyId} AND location.id=${line.stock_location_id}
        AND location.active=true AND location.deleted_at IS NULL AND (${role})
      FOR SHARE OF location`.execute(trx);
    if (locations.rows.length !== 1 || locations.rows[0]!.id !== line.stock_location_id)
      throw new AppError(
        409,
        'STATE_CONFLICT',
        'Active transfer location references are unavailable',
      );
  }
}
