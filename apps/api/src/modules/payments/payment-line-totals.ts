import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';

const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const positiveMoney = z
  .string()
  .regex(/^(0|[1-9]\d{0,16})\.\d{2}$/)
  .refine((v) => v !== '0.00');
const snapshot = z
  .object({
    company_id: uuid,
    receipt_id: uuid,
    total_amount: positiveMoney,
    // Technical validation bound; never truncate or accept a partial receipt.
    lines: z
      .array(
        z
          .object({
            id: uuid,
            company_id: uuid,
            payment_receipt_id: uuid,
            line_no: z.number().int().positive(),
            amount: positiveMoney,
          })
          .strict(),
      )
      .min(1)
      .max(10_000),
  })
  .strict();

// Amount/identity consistency only. Inputs are not authorization or proof of settled funds.
export function reconcilePaymentLineTotals(input: unknown) {
  const parsed = snapshot.safeParse(input);
  if (!parsed.success)
    throw AppError.validation(
      'lines',
      'INVALID_PAYMENT_LINES',
      'Complete positive exact payment lines are required',
    );
  const value = parsed.data;
  const ids = new Set<string>(),
    lineNumbers = new Set<number>();
  let total = 0n;
  for (const line of value.lines) {
    if (
      line.company_id !== value.company_id ||
      line.payment_receipt_id !== value.receipt_id ||
      ids.has(line.id) ||
      lineNumbers.has(line.line_no)
    )
      throw AppError.validation(
        'lines',
        'PAYMENT_LINE_BINDING',
        'Payment lines must belong uniquely to this company and receipt',
      );
    ids.add(line.id);
    lineNumbers.add(line.line_no);
    total += scaled(line.amount, 2);
  }
  const exact = formatted(total, 2);
  if (exact !== value.total_amount)
    throw AppError.validation(
      'total_amount',
      'LINE_TOTAL_MISMATCH',
      'Payment lines must sum exactly to receipt total',
    );
  return Object.freeze({
    total_amount: exact,
    line_count: value.lines.length,
    validation_scope: 'LINE_TOTAL_AND_IDENTITY' as const,
    posting_eligible: false as const,
  });
}
