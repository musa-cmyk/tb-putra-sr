'use client';

import { createApiClient, type components } from '@tbpsr/api-client';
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
export type InventoryReconciliation = components['schemas']['InventoryReconciliationRead'];

export interface StockTransferLine {
  id: string;
  company_id: string;
  stock_transfer_id: string;
  line_no: number;
  sku_id: string;
  sku_unit_id: string;
  source_stock_location_id: string;
  destination_stock_location_id: string;
  quantity: string;
  requested_qty_base: string;
  shipped_qty_base: string;
  received_qty_base: string;
  accounted_qty_base: string;
  remaining_to_ship_qty_base: string;
  remaining_in_transit_qty_base: string;
}

export interface StockTransfer {
  id: string;
  company_id: string;
  document_no: string;
  source_branch_id: string;
  source_warehouse_id: string;
  destination_branch_id: string;
  destination_warehouse_id: string;
  reason_code_id: string;
  notes: string | null;
  status: StockTransferStatus;
  approval_status?: components['schemas']['ApprovalRequestStatus'] | null;
  effective_workflow_status: StockTransferStatus | 'RETURNED';
  approval_request_id: string | null;
  version_no: number;
  created_at: string;
  updated_at: string;
  lines: StockTransferLine[];
}

export interface TransferDiscrepancy {
  id: string;
  stock_transfer_id: string;
  stock_transfer_item_id: string;
  transfer_receipt_item_id?: string | null;
  category: TransferDiscrepancyCreateRequest['category'];
  quantity_base: string;
  reason_code_id: string;
  notes?: string | null;
  status: 'OPEN' | 'PENDING_APPROVAL' | 'RESOLVED';
  approval_request_id?: string | null;
  version_no: number;
  created_at?: string;
  resolved_at?: string | null;
  resolved_by?: string | null;
}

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
      throw new InventoryApiError(error.code, error.message, error.requestId);
    }
    throw error;
  }
}

const client = createApiClient(
  typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
  (...arguments_) => globalThis.fetch(...arguments_),
);

function unwrap<T>(result: { data?: T; error?: unknown }): T {
  if (result.data !== undefined) return result.data;
  const error = result.error as
    { error?: { code?: string; message?: string }; meta?: { request_id?: string } } | undefined;
  throw new InventoryApiError(
    error?.error?.code ?? 'REQUEST_FAILED',
    error?.error?.message ?? 'Request failed',
    error?.meta?.request_id,
  );
}

export async function listStockBalances(
  context: InventoryContext,
  filters: StockBalanceFilters = {},
): Promise<StockBalancePage> {
  const result = await client.GET('/api/v1/stock-balances', {
    headers: { Authorization: `Bearer ${context.accessToken}` },
    params: {
      header: { 'X-Company-Id': context.companyId },
      query: {
        page_size: filters.pageSize ?? 25,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
        ...(filters.search ? { q: filters.search } : {}),
        ...(filters.branchId ? { branch_id: filters.branchId } : {}),
        ...(filters.warehouseId ? { warehouse_id: filters.warehouseId } : {}),
        ...(filters.locationId ? { location_id: filters.locationId } : {}),
        ...(filters.skuId ? { sku_id: filters.skuId } : {}),
      },
    },
  });
  const envelope = unwrap<components['schemas']['StockBalanceListEnvelope']>(result);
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
  const result = await client.GET('/api/v1/inventory-ledger', {
    headers: { Authorization: `Bearer ${context.accessToken}` },
    params: {
      header: { 'X-Company-Id': context.companyId },
      query: {
        page_size: filters.pageSize ?? 25,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
        ...(filters.search ? { q: filters.search } : {}),
        ...(filters.warehouseId ? { warehouse_id: filters.warehouseId } : {}),
        ...(filters.locationId ? { location_id: filters.locationId } : {}),
        ...(filters.skuId ? { sku_id: filters.skuId } : {}),
        ...(filters.movementType ? { movement_type: filters.movementType } : {}),
        ...(filters.referenceType ? { reference_type: filters.referenceType } : {}),
        ...(filters.occurredFrom ? { occurred_at_gte: filters.occurredFrom } : {}),
        ...(filters.occurredTo ? { occurred_at_lte: filters.occurredTo } : {}),
      },
    },
  });
  const envelope = unwrap<components['schemas']['InventoryLedgerListEnvelope']>(result);
  return {
    items: envelope.data,
    nextCursor: envelope.meta.next_cursor ?? null,
    dataAsOf: envelope.meta.data_as_of ?? envelope.meta.server_time,
    freshnessStatus: envelope.meta.freshness_status ?? 'CURRENT',
  };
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
