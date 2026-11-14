import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { scaled, formatted } from '../purchasing/purchasing-quantity.js';
export const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
export const money = z.string().regex(/^(0|[1-9]\d{0,16})\.\d{2}$/);
export const positiveMoney = money.refine((v) => v !== '0.00');
export const cashPaymentPostSchema = z
  .object({
    expected_version: z.number().int().positive().max(2147483647),
    cash_tenders: z
      .array(
        z
          .object({
            payment_line_id: uuid,
            tendered_amount: positiveMoney,
            change_amount: money,
          })
          .strict(),
      )
      .min(1)
      .max(100),
    allocations: z
      .array(
        z
          .object({
            payment_line_id: uuid,
            sales_invoice_id: uuid,
            amount: positiveMoney,
          })
          .strict(),
      )
      .min(1)
      .max(1000),
  })
  .strict();
export const postedCashReceiptSchema = z
  .object({
    id: uuid,
    branch_id: uuid,
    customer_id: uuid,
    posting_id: uuid,
    status: z.literal('POSTED'),
    version_no: z.number().int().positive(),
    total_amount: positiveMoney,
    unallocated_amount: z.literal('0.00'),
  })
  .strict();
export type PostedCashReceipt = z.infer<typeof postedCashReceiptSchema>;
export function cashAmount(tender: string, change: string, expected: string) {
  positiveMoney.parse(tender);
  money.parse(change);
  positiveMoney.parse(expected);
  if (scaled(tender, 2) - scaled(change, 2) !== scaled(expected, 2))
    throw AppError.validation(
      'cash_tenders',
      'TENDER_CHANGE_MISMATCH',
      'Tender minus change must equal the cash line',
    );
  return Object.freeze({ tendered_amount: tender, change_amount: change, amount: expected });
}
export function boundedMoney(value: bigint): string {
  const result = formatted(value, 2);
  money.parse(result);
  return result;
}
