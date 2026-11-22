import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest, ApiError } from '../../../lib/api';
export { customerLookupScope as globalMasterScope } from '../../receipts/receipt-customer-api';
const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const methodSchema = z.object({
  id: uuid,
  company_id: uuid,
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(96),
  method_type: z.enum([
    'CASH',
    'BANK_TRANSFER',
    'QRIS',
    'CARD',
    'GIRO',
    'DEPOSIT',
    'RECEIVABLE',
    'POINTS',
    'OTHER',
  ]),
  active: z.literal(true),
  version_no: z.number().int().positive(),
  requires_reference: z.boolean(),
  creates_deposit: z.boolean(),
  creates_receivable: z.boolean(),
});
const counterSchema = z.object({
  id: uuid,
  branch_id: uuid,
  default_warehouse_id: uuid,
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(96),
  active: z.literal(true),
  version_no: z.number().int().positive(),
});
export type CashMethod = Omit<z.output<typeof methodSchema>, 'company_id'>;
export type CashCounter = z.output<typeof counterSchema>;
export type CashContextBody = components['schemas']['CashContextConfiguration'];
export type CashContextQueued = components['schemas']['PaymentConfigurationQueued'];
export const cashQueuedSchema = z
  .object({
    configuration_id: uuid,
    approval_request_id: uuid,
    document_no: z.string().min(1).max(96),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
  })
  .strict();
export type Boundary = { accessToken: string; companyId: string };
function queryInput(search: string, cursor: string | null) {
  const value = search.trim();
  if (value.length > 160 || (cursor !== null && (!cursor || cursor.length > 2048)))
    throw new ApiError('VALIDATION_FAILED', 'Invalid metadata search');
  return new URLSearchParams({
    page_size: '25',
    search: value,
    active: 'true',
    ...(cursor ? { cursor } : {}),
  });
}
function metadataNext(meta: unknown, count: number, cursor: string | null) {
  const parsed = z.object({ next_cursor: z.string().min(1).max(2048).nullable() }).safeParse(meta);
  if (
    !parsed.success ||
    (parsed.data.next_cursor !== null && (!count || parsed.data.next_cursor === cursor))
  )
    throw new ApiError('INVALID_RESPONSE', 'Invalid metadata cursor');
  return parsed.data.next_cursor;
}
// PAY-NC-01a (NC-01): cash, bank transfer and static QRIS are enabled per counter; credit is not.
export const COUNTER_METHOD_TYPES = ['CASH', 'BANK_TRANSFER', 'QRIS'] as const;
export const eligibleMethod = (v: CashMethod) =>
  (COUNTER_METHOD_TYPES as readonly string[]).includes(v.method_type) &&
  !v.creates_deposit &&
  !v.creates_receivable;
export async function listCashMethods(b: Boundary, search: string, cursor: string | null) {
  const q = queryInput(search, cursor);
  const response = await apiRequest<unknown>(`/api/v1/payment-methods?${q}`, b),
    rows = z.array(methodSchema).max(25).safeParse(response.data);
  if (
    !rows.success ||
    rows.data.some((v) => v.company_id !== b.companyId.toLowerCase()) ||
    new Set(rows.data.map((v) => v.id)).size !== rows.data.length
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical CASH metadata unavailable',
      response.meta.request_id,
    );
  return {
    items: rows.data
      .map(({ company_id: _company, ...v }) => v)
      .filter((v) => (COUNTER_METHOD_TYPES as readonly string[]).includes(v.method_type)),
    next: metadataNext(response.meta, rows.data.length, cursor),
  };
}
export async function listCashCounters(
  b: Boundary,
  branch: string,
  search: string,
  cursor: string | null,
) {
  const q = queryInput(search, cursor);
  q.set('branch_id', uuid.parse(branch));
  const response = await apiRequest<unknown>(`/api/v1/counters?${q}`, b),
    rows = z.array(counterSchema).max(25).safeParse(response.data);
  if (
    !rows.success ||
    rows.data.some((v) => v.branch_id !== branch.toLowerCase()) ||
    new Set(rows.data.map((v) => v.id)).size !== rows.data.length
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical counter metadata unavailable',
      response.meta.request_id,
    );
  return { items: rows.data, next: metadataNext(response.meta, rows.data.length, cursor) };
}
export async function readCashMethod(b: Boundary, id: string) {
  const method = uuid.parse(id),
    response = await apiRequest<unknown>(`/api/v1/payment-methods/${method}`, b),
    row = methodSchema.safeParse(response.data);
  if (!row.success || row.data.id !== method || row.data.company_id !== b.companyId.toLowerCase())
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical CASH version unavailable',
      response.meta.request_id,
    );
  const { company_id: _company, ...v } = row.data;
  return v;
}
export async function readCashCounter(b: Boundary, branch: string, id: string) {
  const counter = uuid.parse(id),
    response = await apiRequest<unknown>(`/api/v1/counters/${counter}`, b),
    row = counterSchema.safeParse(response.data);
  if (!row.success || row.data.id !== counter || row.data.branch_id !== branch.toLowerCase())
    throw new ApiError(
      'INVALID_RESPONSE',
      'Canonical counter unavailable',
      response.meta.request_id,
    );
  return row.data;
}
export const emptyCashWindow = { from: '', until: '', noEnd: false };
export function cashWindowBody(
  w: typeof emptyCashWindow,
  method: CashMethod,
  counter: CashCounter,
): Readonly<CashContextBody> | null {
  const utc = (v: string) => {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
      const value = v + ':00.000Z';
      return z.string().datetime().safeParse(value).success &&
        new Date(value).toISOString() === value
        ? value
        : null;
    },
    from = utc(w.from),
    until = w.noEnd ? null : utc(w.until);
  if (
    !eligibleMethod(method) ||
    !Number.isSafeInteger(method.version_no) ||
    method.version_no < 1 ||
    !uuid.safeParse(counter.id).success ||
    !from ||
    (!w.noEnd && !until) ||
    (until !== null && until <= from)
  )
    return null;
  return Object.freeze({
    counter_id: counter.id,
    expected_method_version: method.version_no,
    effective_from: from,
    effective_to: until,
  });
}
export function proposeCashContext(
  b: Boundary,
  c: { key: string; methodId: string; body: Readonly<CashContextBody> },
) {
  const id = uuid.parse(c.methodId);
  return apiRequest<unknown>(`/api/v1/payment-methods/${id}/contexts/creation-requests`, {
    ...b,
    method: 'POST',
    idempotent: true,
    idempotencyKey: c.key,
    body: c.body,
  });
}
export function uncertainCashProposal(error: unknown) {
  return (
    !(error instanceof ApiError) ||
    error.code === 'AUTH_SESSION_CHANGED' ||
    !error.status ||
    ![400, 401, 403, 404, 409, 422].includes(error.status)
  );
}
