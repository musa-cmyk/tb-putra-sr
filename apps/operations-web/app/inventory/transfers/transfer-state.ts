import type { StockTransfer, StockTransferStatus } from '../inventory-api';

const zeroPattern = /^0(?:\.0+)?$/;

export type ReservationState = 'none' | 'active' | 'partial' | 'consumed' | 'inactive';

export function isZeroQuantity(value: string) {
  return zeroPattern.test(value);
}

export function reservationState(status: StockTransferStatus): ReservationState {
  if (status === 'DRAFT' || status === 'REQUESTED') return 'none';
  if (status === 'APPROVED' || status === 'PICKING') return 'active';
  if (status === 'SHIPPED') return 'partial';
  if (status === 'CANCELLED') return 'inactive';
  return 'consumed';
}

export function hasPhysicalDispatch(transfer: StockTransfer) {
  return transfer.lines.some((line) => !isZeroQuantity(line.shipped_qty_base));
}

export function hasUnresolvedDiscrepancy(statuses: Array<{ status: string }>) {
  return statuses.some((item) => item.status !== 'RESOLVED');
}
