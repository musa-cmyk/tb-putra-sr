import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest, ApiError } from '../../lib/api';
import { openingAmount, cashOpeningScope } from '../../cash/sessions/cash-session-api';
export { cashOpeningScope as paymentScope };
export type CashDraftBody = components['schemas']['CashDraftCreateRequest'];
export type CashDraftReceipt = components['schemas']['CashDraftReceipt'];
export type PostBody = components['schemas']['CashPaymentPostRequest'];
export type Intent<T> = Readonly<{ key: string; body: Readonly<T> }>;
const uuid = z.string().uuid(),
  money = z.string().regex(/^(0|[1-9]\d{0,16})\.\d{2}$/),
  positive = money.refine((v) => v !== '0.00');
const allocation = z
  .object({ payment_line_id: uuid, sales_invoice_id: uuid, amount: positive })
  .strict();
export const detailSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    customer_id: uuid,
    document_no: z.string().min(1).max(64),
    status: z.enum(['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED']),
    version_no: z.number().int().positive(),
    total_amount: positive,
    invoice: z
      .object({
        id: uuid,
        document_no: z.string().min(1).max(64),
        version_no: z.number().int().positive(),
      })
      .strict(),
    method: z
      .object({
        id: uuid,
        code: z.string().min(1).max(32),
        name: z.string().min(1).max(96),
        type: z.literal('CASH'),
      })
      .strict(),
    draft_post_intent: z
      .object({
        expected_version: z.number().int().positive(),
        cash_tenders: z
          .array(
            z
              .object({ payment_line_id: uuid, tendered_amount: positive, change_amount: money })
              .strict(),
          )
          .length(1),
        allocations: z.array(allocation).length(1),
      })
      .strict(),
    reference_no: z.string().max(160).nullable(),
    verification_status: z.literal('CASH_DIRECT_POST_SLICE'),
    allocations: z.array(allocation).max(1),
    posting: z
      .object({ id: uuid, tendered_amount: positive, change_amount: money })
      .strict()
      .nullable(),
    permitted_actions: z.array(z.literal('post')).max(1),
    coverage: z.literal('CASH_INVOICE_DRAFT_SLICE'),
  })
  .strict();
const cents = (v: string) => BigInt(v.replace('.', ''));
export function tenderInput(amountRaw: string, tenderRaw: string) {
  const amount = openingAmount(amountRaw),
    tender = openingAmount(tenderRaw);
  if (!amount || !tender || amount === '0.00' || tender === '0.00' || cents(tender) < cents(amount))
    return null;
  const c = cents(tender) - cents(amount);
  return {
    amount,
    tendered_amount: tender,
    change_amount: `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`,
  };
}
export function validateDetail(value: unknown, id?: string): CashDraftReceipt | null {
  const p = detailSchema.safeParse(value);
  if (!p.success) return null;
  const d = p.data,
    t = d.draft_post_intent.cash_tenders[0]!,
    a = d.draft_post_intent.allocations[0]!;
  if (
    (id && d.id.toLowerCase() !== id.toLowerCase()) ||
    a.sales_invoice_id !== d.invoice.id ||
    a.amount !== d.total_amount ||
    t.payment_line_id !== a.payment_line_id ||
    cents(t.tendered_amount) - cents(t.change_amount) !== cents(d.total_amount)
  )
    return null;
  if (['DRAFT', 'PENDING_VERIFICATION'].includes(d.status)) {
    if (
      d.allocations.length ||
      d.posting ||
      (d.permitted_actions.length && d.version_no !== d.draft_post_intent.expected_version)
    )
      return null;
  } else if (['POSTED', 'REVERSED'].includes(d.status)) {
    if (
      d.permitted_actions.length ||
      !d.posting ||
      d.allocations.length !== 1 ||
      d.allocations[0]!.sales_invoice_id !== a.sales_invoice_id ||
      d.allocations[0]!.payment_line_id !== a.payment_line_id ||
      d.allocations[0]!.amount !== a.amount ||
      d.posting.tendered_amount !== t.tendered_amount ||
      d.posting.change_amount !== t.change_amount
    )
      return null;
  } else return null;
  return d;
}
export type Boundary = { accessToken: string; companyId: string };
export function createCashDraft(context: Boundary, intent: Intent<CashDraftBody>) {
  return apiRequest<unknown>('/api/v1/payment-receipts', {
    ...context,
    method: 'POST',
    idempotent: true,
    idempotencyKey: intent.key,
    body: intent.body,
  });
}
export async function readCashDraft(context: Boundary, id: string) {
  if (!uuid.safeParse(id).success) throw new ApiError('INVALID_RESPONSE', 'Invalid receipt ID');
  const result = await apiRequest<unknown>(`/api/v1/payment-receipts/${id}`, context),
    data = validateDetail(result.data, id);
  if (!data)
    throw new ApiError('INVALID_RESPONSE', 'Invalid receipt response', result.meta.request_id);
  return { ...result, data };
}
export function postCashDraft(context: Boundary, id: string, intent: Intent<PostBody>) {
  return apiRequest<unknown>(`/api/v1/payment-receipts/${id}/post`, {
    ...context,
    method: 'POST',
    idempotent: true,
    idempotencyKey: intent.key,
    body: intent.body,
  });
}
export function validPost(value: unknown, d: CashDraftReceipt) {
  const p = z
    .object({
      id: uuid,
      branch_id: uuid,
      customer_id: uuid,
      posting_id: uuid,
      status: z.literal('POSTED'),
      version_no: z.number().int().positive(),
      total_amount: positive,
      unallocated_amount: z.literal('0.00'),
    })
    .strict()
    .safeParse(value);
  return (
    p.success &&
    p.data.id === d.id &&
    p.data.branch_id === d.branch_id &&
    p.data.customer_id === d.customer_id &&
    p.data.total_amount === d.total_amount
  );
}
export function uncertain(error: unknown) {
  return (
    !(error instanceof ApiError) ||
    error.code === 'AUTH_SESSION_CHANGED' ||
    !error.status ||
    ![400, 401, 403, 404, 422].includes(error.status)
  );
}
