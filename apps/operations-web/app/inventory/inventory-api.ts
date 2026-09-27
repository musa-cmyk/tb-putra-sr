'use client';

import { createApiClient, type components } from '@tbpsr/api-client';

export type StockBalance = components['schemas']['StockBalanceRead'];
export type InventoryLedgerEntry = components['schemas']['InventoryLedgerRead'];
export type InventoryMovementType = components['schemas']['InventoryMovementType'];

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

export class InventoryApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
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
