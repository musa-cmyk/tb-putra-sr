import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest } from '../../lib/api';

// LOC-01: thin client for the `stock-locations` master (05-api §5).
export type StockLocationRecord = components['schemas']['StockLocationRecord'];
export type StockLocationReceipt = components['schemas']['StockLocationReceipt'];
export type StockLocationCreateBody = components['schemas']['StockLocationCreateRequest'];
export type StockLocationUpdateBody = components['schemas']['StockLocationUpdateRequest'];
export type WarehouseOption = { id: string; code: string; name: string; active: boolean };
type Context = { accessToken: string; companyId: string };

export const stockLocationPermissions = {
  read: 'admin.stock_location.read',
  create: 'admin.stock_location.create',
  update: 'admin.stock_location.update',
  deactivate: 'admin.stock_location.deactivate',
} as const;

export function createStockLocation(
  context: Context,
  intent: Readonly<{ key: string; body: Readonly<StockLocationCreateBody> }>,
) {
  return apiRequest<StockLocationReceipt>('/api/v1/stock-locations', {
    ...context,
    method: 'POST',
    idempotent: true,
    idempotencyKey: intent.key,
    body: intent.body,
  });
}

export function updateStockLocation(
  context: Context,
  id: string,
  intent: Readonly<{ key: string; version: number; body: Readonly<StockLocationUpdateBody> }>,
) {
  return apiRequest<StockLocationReceipt>(`/api/v1/stock-locations/${encodeURIComponent(id)}`, {
    ...context,
    method: 'PATCH',
    body: { ...intent.body, expected_version: intent.version },
    expectedVersion: intent.version,
    idempotent: true,
    idempotencyKey: intent.key,
  });
}

export function deactivateStockLocation(
  context: Context,
  id: string,
  intent: Readonly<{ key: string; version: number }>,
) {
  return apiRequest<StockLocationReceipt>(
    `/api/v1/stock-locations/${encodeURIComponent(id)}/deactivate`,
    {
      ...context,
      method: 'POST',
      body: { expected_version: intent.version },
      expectedVersion: intent.version,
      idempotent: true,
      idempotencyKey: intent.key,
    },
  );
}
