import { z } from 'zod';
import { apiRequest, ApiError } from '../../lib/api';
const uuid = z.string().uuid(),
  text = (max: number) => z.string().min(1).max(max);
export const receiptHeader = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    customer_id: uuid,
    document_no: text(64),
    invoice_document_no: text(64),
    method_code: text(32),
    method_name: text(96),
    received_at: z.string().datetime({ offset: true }),
    status: z.enum(['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED']),
    version_no: z.number().int().positive(),
    total_amount: z
      .string()
      .regex(/^(0|[1-9]\d{0,16})\.\d{2}$/)
      .refine((v) => v !== '0.00'),
    // PAY-LIST-02: transfer/QRIS receipts are listed with the cash ones.
    payment_kind: z.enum(['CASH', 'NONCASH']),
  })
  .strict();
export type ReceiptHeader = z.output<typeof receiptHeader>;
export const emptyFilters = {
  customer_id: '',
  document_no: '',
  invoice_document_no: '',
  method_code: '',
  status: '',
  received_from: '',
  received_to: '',
};
export type ReceiptFilters = typeof emptyFilters;
export function receiptFilters(raw: ReceiptFilters): Record<string, string> | null {
  const q: Record<string, string> = {};
  if (raw.customer_id) {
    const customer = uuid.safeParse(raw.customer_id);
    if (!customer.success) return null;
    q.customer_id = customer.data.toLowerCase();
  }
  for (const [key, max] of [
    ['document_no', 64],
    ['invoice_document_no', 64],
    ['method_code', 32],
  ] as const) {
    const v = raw[key];
    if (v && (v !== v.trim() || v.length > max)) return null;
    if (v) q[key] = v;
  }
  if (raw.status && !receiptHeader.shape.status.safeParse(raw.status).success) return null;
  if (raw.status) q.status = raw.status;
  for (const key of ['received_from', 'received_to'] as const) {
    const v = raw[key];
    if (!v) continue;
    // These controls are explicitly UTC. Never use the device locale/timezone silently.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
    const normalized = v + ':00.000Z';
    if (
      !z.string().datetime().safeParse(normalized).success ||
      new Date(normalized).toISOString() !== normalized
    )
      return null;
    q[key] = normalized;
  }
  if (q.received_from && q.received_to && q.received_from >= q.received_to) return null;
  return q;
}
export async function listCashReceipts(
  boundary: { accessToken: string; companyId: string },
  filters: Record<string, string>,
  cursor: string | null,
) {
  const q = new URLSearchParams({ ...filters, page_size: '25', ...(cursor ? { cursor } : {}) });
  const result = await apiRequest<unknown>(`/api/v1/payment-receipts?${q}`, boundary);
  const data = z.array(receiptHeader).max(25).safeParse(result.data),
    meta = z
      .object({
        next_cursor: z.string().min(1).max(2048).nullable(),
        data_as_of: z.string().datetime({ offset: true }),
        coverage: z.literal('INVOICE_RECEIPT_SLICE'),
        consistency: z.literal('LIVE_KEYSET_READ'),
      })
      .passthrough()
      .safeParse(result.meta);
  if (
    !data.success ||
    !meta.success ||
    new Set(data.data.map((v) => v.id)).size !== data.data.length ||
    (filters.customer_id &&
      data.data.some((v) => v.customer_id.toLowerCase() !== filters.customer_id!.toLowerCase())) ||
    (!data.data.length && meta.data.next_cursor)
  )
    throw new ApiError('INVALID_RESPONSE', 'Receipt list unavailable', result.meta.request_id);
  return { items: data.data, next: meta.data.next_cursor, dataAsOf: meta.data.data_as_of };
}
