import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest, ApiError } from '../../lib/api';
export { customerLookupScope as globalMasterScope } from '../../payments/receipts/receipt-customer-api';
export type PaymentMethod = components['schemas']['PaymentMethodRecord'];
export const methodKinds = [
  'CASH',
  'BANK_TRANSFER',
  'QRIS',
  'CARD',
  'GIRO',
  'DEPOSIT',
  'RECEIVABLE',
  'POINTS',
  'OTHER',
] as const satisfies readonly PaymentMethod['method_type'][];
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const paymentMethodSchema: z.ZodType<PaymentMethod> = z
  .object({
    id: uuid,
    company_id: uuid,
    code: z.string().min(1).max(32),
    name: z.string().min(1).max(96),
    method_type: z.enum(methodKinds),
    requires_reference: z.boolean(),
    creates_receivable: z.boolean(),
    creates_deposit: z.boolean(),
    settlement_account_code: z.string().max(64).nullable(),
    active: z.boolean(),
    version_no: z.number().int().positive(),
  })
  .strict();
export const emptyMethodFilters = { search: '', active: '', method_type: '' };
export type MethodFilters = typeof emptyMethodFilters;
export function methodFilters(d: MethodFilters): Record<string, string> | null {
  const search = d.search.trim();
  if (
    search.length > 160 ||
    (d.active && !['true', 'false'].includes(d.active)) ||
    (d.method_type && !z.enum(methodKinds).safeParse(d.method_type).success)
  )
    return null;
  return {
    ...(search ? { search } : {}),
    ...(d.active ? { active: d.active } : {}),
    ...(d.method_type ? { method_type: d.method_type } : {}),
  };
}
const readMeta = z.object({
  data_as_of: z.string().datetime({ offset: true }),
  freshness_status: z.enum(['CURRENT', 'STALE']),
});
type Boundary = { accessToken: string; companyId: string };
export const validMethodId = (value: string) => uuid.safeParse(value).success;
export async function listPaymentMethods(
  b: Boundary,
  filters: Record<string, string>,
  cursor: string | null,
) {
  if (cursor !== null && (!cursor || cursor.length > 2048))
    throw new ApiError('VALIDATION_FAILED', 'Invalid master cursor');
  const query = new URLSearchParams({ ...filters, page_size: '25', ...(cursor ? { cursor } : {}) });
  const response = await apiRequest<unknown>(`/api/v1/payment-methods?${query}`, b),
    rows = z.array(paymentMethodSchema).max(25).safeParse(response.data),
    meta = readMeta
      .extend({ next_cursor: z.string().min(1).max(2048).nullable() })
      .safeParse(response.meta);
  if (
    !rows.success ||
    !meta.success ||
    rows.data.some(
      (v) =>
        v.company_id !== b.companyId.toLowerCase() ||
        (filters.active !== undefined && v.active !== (filters.active === 'true')) ||
        (filters.method_type !== undefined && v.method_type !== filters.method_type),
    ) ||
    new Set(rows.data.map((v) => v.id)).size !== rows.data.length ||
    (meta.data.next_cursor !== null && (!rows.data.length || meta.data.next_cursor === cursor))
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical payment method page unavailable',
      response.meta.request_id,
    );
  return {
    items: rows.data,
    next: meta.data.next_cursor,
    dataAsOf: meta.data.data_as_of,
    freshness: meta.data.freshness_status,
  };
}
export async function readPaymentMethod(b: Boundary, id: string) {
  const target = uuid.safeParse(id);
  if (!target.success) throw new ApiError('VALIDATION_FAILED', 'Invalid master link');
  const response = await apiRequest<unknown>(`/api/v1/payment-methods/${target.data}`, b),
    row = paymentMethodSchema.safeParse(response.data),
    meta = readMeta.safeParse(response.meta);
  if (
    !row.success ||
    !meta.success ||
    row.data.company_id !== b.companyId.toLowerCase() ||
    row.data.id !== target.data
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical payment method detail unavailable',
      response.meta.request_id,
    );
  return { item: row.data, dataAsOf: meta.data.data_as_of, freshness: meta.data.freshness_status };
}
