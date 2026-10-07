'use client';

import type { components } from '@tbpsr/api-client';
import { ApiError, apiRequest } from '../lib/api';

export type StockBalance = components['schemas']['StockBalanceRead'];
export type InventoryLedgerEntry = components['schemas']['InventoryLedgerRead'];
export type InventoryMovementType = components['schemas']['InventoryMovementType'];
export type StockAdjustment = components['schemas']['StockAdjustment'];
export type StockAdjustmentStatus = components['schemas']['StockAdjustmentStatus'];
export type StockAdjustmentCreateRequest = components['schemas']['StockAdjustmentCreateRequest'];
export type StockAdjustmentUpdateRequest = components['schemas']['StockAdjustmentUpdateRequest'];
export type StockOpname = components['schemas']['StockOpname'];
export type StockOpnameStatus = components['schemas']['StockOpnameStatus'];
export type StockOpnameCreateRequest = components['schemas']['StockOpnameCreateRequest'];
export type StockOpnameCountRequest = components['schemas']['StockOpnameCountRequest'];
export type StockTransferStatus = components['schemas']['StockTransferStatus'];
export type StockTransferCreateRequest = components['schemas']['StockTransferCreateRequest'];
export type StockTransferUpdateRequest = components['schemas']['StockTransferUpdateRequest'];
export type StockTransferDispatchRequest = components['schemas']['StockTransferDispatchRequest'];
export type StockTransferReceiptRequest = components['schemas']['StockTransferReceiptRequest'];
export type TransferDiscrepancyCreateRequest =
  components['schemas']['TransferDiscrepancyCreateRequest'];
export type StockTransferLine = components['schemas']['StockTransferLine'];
export type StockTransfer = components['schemas']['StockTransfer'];
export type TransferDiscrepancy = components['schemas']['TransferDiscrepancy'];
export type InventoryReconciliation = components['schemas']['InventoryReconciliationRead'];
export type InventorySummary = components['schemas']['InventorySummaryRead'];
export type StockReservation = components['schemas']['StockReservationRead'];
export type ResolutionCode = components['schemas']['TransferDiscrepancyResolutionCode'];

export interface InventoryContext {
  accessToken: string;
  companyId: string;
}

export interface StockBalanceFilters {
  pageSize?: number;
  cursor?: string;
  search?: string;
  branchId?: string;
  warehouseId?: string;
  locationId?: string;
  skuId?: string;
  includeZero?: boolean;
  anomalyOnly?: boolean;
}

export interface StockBalancePage {
  items: StockBalance[];
  nextCursor: string | null;
  dataAsOf: string;
  freshnessStatus: 'CURRENT' | 'STALE';
}

export interface InventoryLedgerFilters {
  pageSize?: number;
  cursor?: string;
  search?: string;
  warehouseId?: string;
  locationId?: string;
  skuId?: string;
  movementType?: InventoryMovementType;
  referenceType?: string;
  occurredFrom?: string;
  occurredTo?: string;
}

export interface InventoryLedgerPage {
  items: InventoryLedgerEntry[];
  nextCursor: string | null;
  dataAsOf: string;
  freshnessStatus: 'CURRENT' | 'STALE';
}

export interface StockAdjustmentFilters {
  pageSize?: number;
  cursor?: string;
  status?: StockAdjustmentStatus;
  warehouseId?: string;
}

export interface StockAdjustmentPage {
  items: StockAdjustment[];
  nextCursor: string | null;
}

export interface StockOpnameFilters {
  pageSize?: number;
  cursor?: string;
  status?: StockOpnameStatus;
  warehouseId?: string;
}

export interface StockOpnamePage {
  items: StockOpname[];
  nextCursor: string | null;
}

export interface StockTransferFilters {
  pageSize?: number;
  cursor?: string;
  status?: StockTransferStatus;
}

export interface StockTransferPage {
  items: StockTransfer[];
  nextCursor: string | null;
}

export class InventoryApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly requestId?: string,
    readonly fieldErrors: Array<{ field: string; code?: string; message: string }> = [],
  ) {
    super(message);
  }
}

async function adjustmentRequest<T>(
  path: string,
  context: InventoryContext,
  options: Parameters<typeof apiRequest<T>>[1] = {},
) {
  try {
    return await apiRequest<T>(path, {
      ...options,
      accessToken: context.accessToken,
      companyId: context.companyId,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      throw new InventoryApiError(error.code, error.message, error.requestId, error.fieldErrors);
    }
    throw error;
  }
}

function balanceQuery(filters: StockBalanceFilters) {
  const query = new URLSearchParams({ page_size: String(filters.pageSize ?? 25) });
  for (const [name, value] of Object.entries({
    cursor: filters.cursor,
    q: filters.search,
    branch_id: filters.branchId,
    warehouse_id: filters.warehouseId,
    location_id: filters.locationId,
    sku_id: filters.skuId,
  })) {
    if (value) query.set(name, value);
  }
  if (filters.includeZero !== undefined) query.set('include_zero', String(filters.includeZero));
  if (filters.anomalyOnly !== undefined) query.set('anomaly_only', String(filters.anomalyOnly));
  return query;
}

export async function listStockBalances(
  context: InventoryContext,
  filters: StockBalanceFilters = {},
): Promise<StockBalancePage> {
  const envelope = await adjustmentRequest<StockBalance[]>(
    `/api/v1/stock-balances?${balanceQuery(filters)}`,
    context,
  );
  return {
    items: envelope.data,
    nextCursor: envelope.meta.next_cursor ?? null,
    dataAsOf: envelope.meta.data_as_of ?? envelope.meta.server_time,
    freshnessStatus: envelope.meta.freshness_status ?? 'CURRENT',
  };
}

export async function listInventoryLedger(
  context: InventoryContext,
  filters: InventoryLedgerFilters = {},
): Promise<InventoryLedgerPage> {
  const query = balanceQuery(filters);
  for (const [name, value] of Object.entries({
    movement_type: filters.movementType,
    reference_type: filters.referenceType,
    occurred_at_gte: filters.occurredFrom,
    occurred_at_lte: filters.occurredTo,
  })) {
    if (value) query.set(name, value);
  }
  const envelope = await adjustmentRequest<InventoryLedgerEntry[]>(
    `/api/v1/inventory-ledger?${query}`,
    context,
  );
  return {
    items: envelope.data,
    nextCursor: envelope.meta.next_cursor ?? null,
    dataAsOf: envelope.meta.data_as_of ?? envelope.meta.server_time,
    freshnessStatus: envelope.meta.freshness_status ?? 'CURRENT',
  };
}

export async function listInventorySummary(
  context: InventoryContext,
  filters: StockBalanceFilters = {},
) {
  const query = balanceQuery(filters);
  // Summary dimensions are warehouse/SKU, never silently send unsupported branch/location filters.
  query.delete('branch_id');
  query.delete('location_id');
  const envelope = await adjustmentRequest<InventorySummary[]>(
    `/api/v1/inventory-summary?${query}`,
    context,
  );
  return {
    items: envelope.data,
    nextCursor: envelope.meta.next_cursor ?? null,
    dataAsOf: envelope.meta.data_as_of ?? envelope.meta.server_time,
    freshnessStatus: envelope.meta.freshness_status ?? 'CURRENT',
  };
}

export async function listStockReservations(
  context: InventoryContext,
  filters: StockBalanceFilters & { status?: StockReservation['status']; transferId?: string } = {},
) {
  const query = balanceQuery(filters);
  query.delete('include_zero');
  query.delete('anomaly_only');
  if (filters.status) query.set('status', filters.status);
  if (filters.transferId) query.set('transfer_id', filters.transferId);
  const envelope = await adjustmentRequest<StockReservation[]>(
    `/api/v1/stock-reservations?${query}`,
    context,
  );
  return {
    items: envelope.data,
    nextCursor: envelope.meta.next_cursor ?? null,
    dataAsOf: envelope.meta.data_as_of ?? envelope.meta.server_time,
    freshnessStatus: envelope.meta.freshness_status ?? 'CURRENT',
  };
}

export async function listInventoryReconciliation(context: InventoryContext, cursor?: string) {
  const query = new URLSearchParams({ page_size: '25', ...(cursor ? { cursor } : {}) });
  const envelope = await adjustmentRequest<InventoryReconciliation[]>(
    `/api/v1/inventory-reconciliation?${query}`,
    context,
  );
  return {
    items: envelope.data,
    nextCursor: envelope.meta.next_cursor ?? null,
    dataAsOf: envelope.meta.data_as_of ?? envelope.meta.server_time,
    freshnessStatus: envelope.meta.freshness_status ?? 'CURRENT',
  };
}

export async function requestTransferDiscrepancyResolution(
  context: InventoryContext,
  transferId: string,
  discrepancy: TransferDiscrepancy,
  resolutionCode: ResolutionCode,
) {
  return (
    await adjustmentRequest<TransferDiscrepancy>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}/discrepancies/${encodeURIComponent(discrepancy.id)}/resolution-requests`,
      context,
      {
        method: 'POST',
        body: { expected_version: discrepancy.version_no, resolution_code: resolutionCode },
        expectedVersion: discrepancy.version_no,
        idempotent: true,
      },
    )
  ).data;
}

export async function listStockAdjustments(
  context: InventoryContext,
  filters: StockAdjustmentFilters = {},
): Promise<StockAdjustmentPage> {
  const query = new URLSearchParams({ page_size: String(filters.pageSize ?? 25) });
  if (filters.cursor) query.set('cursor', filters.cursor);
  if (filters.status) query.set('status', filters.status);
  if (filters.warehouseId) query.set('warehouse_id', filters.warehouseId);
  const envelope = await adjustmentRequest<StockAdjustment[]>(
    `/api/v1/stock-adjustments?${query.toString()}`,
    context,
  );
  return { items: envelope.data, nextCursor: envelope.meta.next_cursor ?? null };
}

export async function getStockAdjustment(context: InventoryContext, adjustmentId: string) {
  return (
    await adjustmentRequest<StockAdjustment>(
      `/api/v1/stock-adjustments/${encodeURIComponent(adjustmentId)}`,
      context,
    )
  ).data;
}

export async function createStockAdjustment(
  context: InventoryContext,
  body: StockAdjustmentCreateRequest,
) {
  return (
    await adjustmentRequest<StockAdjustment>('/api/v1/stock-adjustments', context, {
      method: 'POST',
      body,
      idempotent: true,
    })
  ).data;
}

export async function updateStockAdjustment(
  context: InventoryContext,
  adjustmentId: string,
  version: number,
  body: Omit<StockAdjustmentUpdateRequest, 'expected_version'>,
) {
  return (
    await adjustmentRequest<StockAdjustment>(
      `/api/v1/stock-adjustments/${encodeURIComponent(adjustmentId)}`,
      context,
      {
        method: 'PATCH',
        body: { ...body, expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

async function runStockAdjustmentCommand(
  context: InventoryContext,
  adjustmentId: string,
  command: 'submit' | 'cancel' | 'post',
  version: number,
) {
  return (
    await adjustmentRequest<StockAdjustment>(
      `/api/v1/stock-adjustments/${encodeURIComponent(adjustmentId)}/${command}`,
      context,
      {
        method: 'POST',
        body: { expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

export function submitStockAdjustment(
  context: InventoryContext,
  adjustmentId: string,
  version: number,
) {
  return runStockAdjustmentCommand(context, adjustmentId, 'submit', version);
}

export function cancelStockAdjustment(
  context: InventoryContext,
  adjustmentId: string,
  version: number,
) {
  return runStockAdjustmentCommand(context, adjustmentId, 'cancel', version);
}

export function postStockAdjustment(
  context: InventoryContext,
  adjustmentId: string,
  version: number,
) {
  return runStockAdjustmentCommand(context, adjustmentId, 'post', version);
}

export async function listStockOpnames(
  context: InventoryContext,
  filters: StockOpnameFilters = {},
): Promise<StockOpnamePage> {
  const query = new URLSearchParams({ page_size: String(filters.pageSize ?? 25) });
  if (filters.cursor) query.set('cursor', filters.cursor);
  if (filters.status) query.set('status', filters.status);
  if (filters.warehouseId) query.set('warehouse_id', filters.warehouseId);
  const envelope = await adjustmentRequest<StockOpname[]>(
    `/api/v1/stock-opnames?${query.toString()}`,
    context,
  );
  return { items: envelope.data, nextCursor: envelope.meta.next_cursor ?? null };
}

export async function getStockOpname(context: InventoryContext, opnameId: string) {
  return (
    await adjustmentRequest<StockOpname>(
      `/api/v1/stock-opnames/${encodeURIComponent(opnameId)}`,
      context,
    )
  ).data;
}

export async function createStockOpname(context: InventoryContext, body: StockOpnameCreateRequest) {
  return (
    await adjustmentRequest<StockOpname>('/api/v1/stock-opnames', context, {
      method: 'POST',
      body,
      idempotent: true,
    })
  ).data;
}

export async function updateStockOpnameCounts(
  context: InventoryContext,
  opnameId: string,
  version: number,
  body: Omit<StockOpnameCountRequest, 'expected_version'>,
) {
  return (
    await adjustmentRequest<StockOpname>(
      `/api/v1/stock-opnames/${encodeURIComponent(opnameId)}/counts`,
      context,
      {
        method: 'PUT',
        body: { ...body, expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

async function runStockOpnameCommand(
  context: InventoryContext,
  opnameId: string,
  command: 'review' | 'cancel' | 'post',
  version: number,
) {
  return (
    await adjustmentRequest<StockOpname>(
      `/api/v1/stock-opnames/${encodeURIComponent(opnameId)}/${command}`,
      context,
      {
        method: 'POST',
        body: { expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

export function submitStockOpnameForReview(
  context: InventoryContext,
  opnameId: string,
  version: number,
) {
  return runStockOpnameCommand(context, opnameId, 'review', version);
}

export function cancelStockOpname(context: InventoryContext, opnameId: string, version: number) {
  return runStockOpnameCommand(context, opnameId, 'cancel', version);
}

export function postStockOpname(context: InventoryContext, opnameId: string, version: number) {
  return runStockOpnameCommand(context, opnameId, 'post', version);
}

export async function listStockTransfers(
  context: InventoryContext,
  filters: StockTransferFilters = {},
): Promise<StockTransferPage> {
  const query = new URLSearchParams({ page_size: String(filters.pageSize ?? 25) });
  if (filters.cursor) query.set('cursor', filters.cursor);
  if (filters.status) query.set('status', filters.status);
  const envelope = await adjustmentRequest<StockTransfer[]>(
    `/api/v1/stock-transfers?${query.toString()}`,
    context,
  );
  return { items: envelope.data, nextCursor: envelope.meta.next_cursor ?? null };
}

export async function getStockTransfer(context: InventoryContext, transferId: string) {
  return (
    await adjustmentRequest<StockTransfer>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}`,
      context,
    )
  ).data;
}

export async function createStockTransfer(
  context: InventoryContext,
  body: StockTransferCreateRequest,
) {
  return (
    await adjustmentRequest<StockTransfer>('/api/v1/stock-transfers', context, {
      method: 'POST',
      body,
      idempotent: true,
    })
  ).data;
}

export async function updateStockTransfer(
  context: InventoryContext,
  transferId: string,
  version: number,
  body: Omit<StockTransferUpdateRequest, 'expected_version'>,
) {
  return (
    await adjustmentRequest<StockTransfer>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}`,
      context,
      {
        method: 'PATCH',
        body: { ...body, expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

async function runStockTransferCommand(
  context: InventoryContext,
  transferId: string,
  command: 'request' | 'cancel' | 'complete',
  version: number,
) {
  return (
    await adjustmentRequest<StockTransfer>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}/${command}`,
      context,
      {
        method: 'POST',
        body: { expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

export function requestStockTransfer(
  context: InventoryContext,
  transferId: string,
  version: number,
) {
  return runStockTransferCommand(context, transferId, 'request', version);
}

export function cancelStockTransfer(
  context: InventoryContext,
  transferId: string,
  version: number,
) {
  return runStockTransferCommand(context, transferId, 'cancel', version);
}

export function completeStockTransfer(
  context: InventoryContext,
  transferId: string,
  version: number,
) {
  return runStockTransferCommand(context, transferId, 'complete', version);
}

export async function dispatchStockTransfer(
  context: InventoryContext,
  transferId: string,
  version: number,
  body: Omit<StockTransferDispatchRequest, 'expected_version'>,
) {
  return (
    await adjustmentRequest<StockTransfer>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}/dispatch`,
      context,
      {
        method: 'POST',
        body: { ...body, expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

export async function receiveStockTransfer(
  context: InventoryContext,
  transferId: string,
  version: number,
  body: Omit<StockTransferReceiptRequest, 'expected_version'>,
) {
  return (
    await adjustmentRequest<StockTransfer>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}/receipts`,
      context,
      {
        method: 'POST',
        body: { ...body, expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

export async function listStockTransferDiscrepancies(
  context: InventoryContext,
  transferId: string,
) {
  return (
    await adjustmentRequest<TransferDiscrepancy[]>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}/discrepancies`,
      context,
    )
  ).data;
}

export async function createStockTransferDiscrepancy(
  context: InventoryContext,
  transferId: string,
  version: number,
  body: Omit<TransferDiscrepancyCreateRequest, 'expected_version'>,
) {
  return (
    await adjustmentRequest<TransferDiscrepancy>(
      `/api/v1/stock-transfers/${encodeURIComponent(transferId)}/discrepancies`,
      context,
      {
        method: 'POST',
        body: { ...body, expected_version: version },
        expectedVersion: version,
        idempotent: true,
      },
    )
  ).data;
}

export async function getTransferReconciliation(context: InventoryContext, transferId: string) {
  const query = new URLSearchParams({
    page_size: '1',
    source_type: 'TRANSFER',
    source_id: transferId,
  });
  return (
    (
      await adjustmentRequest<InventoryReconciliation[]>(
        `/api/v1/inventory-reconciliation?${query.toString()}`,
        context,
      )
    ).data[0] ?? null
  );
}
