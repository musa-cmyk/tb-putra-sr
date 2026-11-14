import { sql, type RawBuilder } from 'kysely';

// All receipt pairs are included through their canonical event reference, including
// accepted + damaged + rejected pairs beyond the first receipt-item ledger pointer.
// Per-SKU grouping prevents cancellation between unrelated SKUs. Company and
// transfer lineage prevent consumption of another transfer's virtual custody.
// A correlated reference is supplied only by trusted source, never by a client fragment.
export function transferTransitQuery(companyId: string, transferId: string | RawBuilder<unknown>) {
  return sql<{ sku_id: string; remaining: string }>`SELECT ledger.sku_id,
    sum(ledger.qty_delta_base) AS remaining
    FROM inventory_ledger ledger
    JOIN stock_locations location ON location.company_id=ledger.company_id AND location.id=ledger.stock_location_id
    WHERE ledger.company_id=${companyId} AND location.location_type='IN_TRANSIT' AND (
      (ledger.reference_type='TRANSFER_DISPATCH' AND EXISTS (SELECT 1 FROM transfer_dispatches event WHERE event.company_id=ledger.company_id AND event.id=ledger.reference_id AND event.stock_transfer_id=${transferId}))
      OR (ledger.reference_type='TRANSFER_RECEIPT' AND EXISTS (SELECT 1 FROM transfer_receipts event WHERE event.company_id=ledger.company_id AND event.id=ledger.reference_id AND event.stock_transfer_id=${transferId}))
      OR (ledger.reference_type='TRANSFER_DISCREPANCY' AND EXISTS (SELECT 1 FROM transfer_discrepancies discrepancy WHERE discrepancy.company_id=ledger.company_id AND discrepancy.id=ledger.reference_id AND discrepancy.stock_transfer_id=${transferId}))
    ) GROUP BY ledger.sku_id`;
}
