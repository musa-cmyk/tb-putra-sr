import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest, ApiError } from '../../../lib/api';
export type SequenceBody = components['schemas']['ReceiptSequenceConfiguration'];
export type Queued = components['schemas']['PaymentConfigurationQueued'];
// SETUP-01 (Owner decision 2026-11-19): numbering for cash sessions, purchase orders and goods
// receipts goes through the same approval as payment receipts.
export const NUMBERED_DOCUMENTS = [
  'PAYMENT_RECEIPT',
  'CASH_SESSION',
  'PURCHASE_ORDER',
  'GOODS_RECEIPT',
  'GOODS_RECEIPT_REVERSAL',
] as const;
export type NumberedDocument = (typeof NUMBERED_DOCUMENTS)[number];
/** Exactly one {SEQ} or {SEQ:n} (n = 1..19); otherwise only {BR} and {PERIOD}. */
export function supportedTemplate(template: string) {
  return (
    (template.match(/\{SEQ(?::(?:[1-9]|1[0-9]))?\}/gu) ?? []).length === 1 &&
    !/\{(?!SEQ(?::(?:[1-9]|1[0-9]))?\}|BR\}|PERIOD\})/u.test(template)
  );
}
export type SequenceDraft = {
  document: NumberedDocument;
  template: string;
  period: string;
  from: string;
  until: string;
  noEnd: boolean;
};
export const emptySequenceDraft: SequenceDraft = {
  document: 'PAYMENT_RECEIPT',
  template: '',
  period: '',
  from: '',
  until: '',
  noEnd: false,
};
export const queuedSchema = z
  .object({
    configuration_id: z.string().uuid(),
    approval_request_id: z.string().uuid(),
    document_no: z.string().min(1).max(96),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
  })
  .strict();
function utc(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const iso = value + ':00.000Z';
  return z.string().datetime().safeParse(iso).success && new Date(iso).toISOString() === iso
    ? iso
    : null;
}
export function sequenceDraftBody(
  draft: SequenceDraft,
  branchId: string,
): Readonly<SequenceBody> | null {
  const branch = z.string().uuid().safeParse(branchId),
    from = utc(draft.from),
    until = draft.noEnd ? null : utc(draft.until),
    period = z.enum(['NONE', 'YYYY', 'YYYYMM']).safeParse(draft.period);
  if (
    !branch.success ||
    !from ||
    !period.success ||
    (!draft.noEnd && !until) ||
    (until !== null && until <= from) ||
    !draft.template ||
    draft.template.length > 64 ||
    // eslint-disable-next-line no-control-regex -- deliberately rejects control characters
    /[\u0000-\u001f\u007f]/u.test(draft.template) ||
    !supportedTemplate(draft.template) ||
    (period.data !== 'NONE' && !draft.template.includes('{PERIOD}'))
  )
    return null;
  return Object.freeze({
    branch_id: branch.data.toLowerCase(),
    // A receipt keeps the original request shape (no document_type).
    ...(draft.document === 'PAYMENT_RECEIPT' ? {} : { document_type: draft.document }),
    prefix_template: draft.template,
    period_pattern: period.data,
    effective_from: from,
    effective_to: until,
  });
}
export function proposeReceiptNumbering(
  boundary: { accessToken: string; companyId: string },
  intent: { key: string; body: Readonly<SequenceBody> },
) {
  return apiRequest<unknown>('/api/v1/document-sequences/creation-requests', {
    ...boundary,
    method: 'POST',
    idempotent: true,
    idempotencyKey: intent.key,
    body: intent.body,
  });
}
export function uncertainProposal(error: unknown) {
  return (
    !(error instanceof ApiError) ||
    error.code === 'AUTH_SESSION_CHANGED' ||
    !error.status ||
    ![400, 401, 403, 404, 409, 422].includes(error.status)
  );
}
