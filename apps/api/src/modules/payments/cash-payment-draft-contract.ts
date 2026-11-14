import { z } from 'zod';
import { cashPaymentPostSchema, money, positiveMoney, uuid } from './cash-payment-contract.js';
const code = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => v.trim() === v && v.trim().length > 0);
export const cashDraftCreateSchema = z
  .object({
    invoice_document_no: code,
    payment_method_code: z
      .string()
      .min(1)
      .max(32)
      .refine((v) => v.trim() === v && v.trim().length > 0),
    amount: positiveMoney,
    tendered_amount: positiveMoney,
    change_amount: money,
    reference_no: z.string().min(1).max(160).nullable(),
  })
  .strict();
export const cashDraftReceiptSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    counter_id: uuid,
    customer_id: uuid,
    document_no: code,
    status: z.enum(['DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'POSTED', 'FAILED', 'REVERSED']),
    version_no: z.number().int().positive(),
    total_amount: positiveMoney,
    invoice: z
      .object({ id: uuid, document_no: code, version_no: z.number().int().positive() })
      .strict(),
    method: z
      .object({ id: uuid, code, name: z.string().min(1).max(96), type: z.literal('CASH') })
      .strict(),
    draft_post_intent: cashPaymentPostSchema,
    reference_no: z.string().max(160).nullable(),
    verification_status: z.literal('CASH_DIRECT_POST_SLICE'),
    allocations: z
      .array(
        z.object({ sales_invoice_id: uuid, payment_line_id: uuid, amount: positiveMoney }).strict(),
      )
      .max(1),
    posting: z
      .object({ id: uuid, tendered_amount: positiveMoney, change_amount: money })
      .strict()
      .nullable(),
    permitted_actions: z.array(z.literal('post')).max(1),
    coverage: z.literal('CASH_INVOICE_DRAFT_SLICE'),
  })
  .strict();
export type CashDraftReceipt = z.infer<typeof cashDraftReceiptSchema>;
