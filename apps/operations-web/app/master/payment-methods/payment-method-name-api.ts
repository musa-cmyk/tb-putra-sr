import { z } from 'zod';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { apiRequest, ApiError } from '../../lib/api';
export type NameCorrection = components['schemas']['PaymentMethodNameCorrection'] & {
  expected_version: number;
};
export const nameCorrectionQueuedSchema = z
  .object({
    method_id: z.string().uuid(),
    subject_version_no: z.number().int().positive(),
    approval_request_id: z.string().uuid(),
    document_no: z.string().min(1).max(96),
    status: z.literal('PENDING'),
    version_no: z.literal(1),
  })
  .strict();
export type NameCorrectionQueued = components['schemas']['PaymentMethodNameQueued'];
export async function proposePaymentMethodName(
  b: { accessToken: string; companyId: string },
  id: string,
  key: string,
  input: NameCorrection,
  supersedes: string | null,
) {
  const target = z.string().uuid().parse(id).toLowerCase(),
    body = correctionSchema.parse(input),
    parent = z.string().uuid().nullable().parse(supersedes);
  z.string().uuid().parse(key);
  const response = await apiRequest<unknown>(
    `/api/v1/payment-methods/${target}/name-correction-requests`,
    {
      ...b,
      method: 'POST',
      body: { ...body, supersedes_approval_request_id: parent },
      idempotencyKey: key,
      expectedVersion: body.expected_version,
    },
  );
  const result = nameCorrectionQueuedSchema.safeParse(response.data);
  if (
    !result.success ||
    result.data.method_id.toLowerCase() !== target ||
    result.data.subject_version_no !== body.expected_version
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Name correction proposal receipt unavailable',
      response.meta.request_id,
    );
  return result.data;
}
export const correctionSchema = z
  .object({
    name: z
      .string()
      .transform((v) => v.normalize('NFC').trim().replace(/\s+/gu, ' '))
      .pipe(z.string().min(1).max(96)),
    comment: z.string().trim().min(1).max(2000),
    meaning_unchanged: z.literal(true),
    expected_version: z.number().int().positive().max(2147483646),
  })
  .strict();
export async function correctPaymentMethodName(
  b: { accessToken: string; companyId: string },
  id: string,
  key: string,
  input: NameCorrection,
) {
  const target = z.string().uuid().parse(id).toLowerCase(),
    body = correctionSchema.parse(input);
  z.string().uuid().parse(key);
  const response = await apiRequest<unknown>(`/api/v1/payment-methods/${target}`, {
    ...b,
    method: 'PATCH',
    body,
    idempotencyKey: key,
    expectedVersion: body.expected_version,
  });
  const result = z
    .object({
      id: z.string().uuid(),
      name: z.string().min(1).max(96),
      version_no: z.number().int().positive(),
    })
    .strict()
    .safeParse(response.data);
  if (
    !result.success ||
    result.data.id.toLowerCase() !== target ||
    result.data.name !== body.name ||
    result.data.version_no !== body.expected_version + 1
  )
    throw new ApiError(
      'INVALID_RESPONSE',
      'Name correction receipt unavailable',
      response.meta.request_id,
    );
  return result.data;
}
