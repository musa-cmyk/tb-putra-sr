import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { scaled, formatted } from '../purchasing/purchasing-quantity.js';
import { reconcilePaymentLineTotals } from './payment-line-totals.js';

const uuid = z
  .string()
  .uuid()
  .transform((v) => v.toLowerCase());
const amount = z
  .string()
  .regex(/^(0|[1-9]\d{0,16})\.\d{2}$/)
  .refine((v) => v !== '0.00');
const allocation = z
  .object({
    id: uuid,
    company_id: uuid,
    payment_line_id: uuid,
    sales_invoice_id: uuid.nullable(),
    customer_deposit_ledger_id: uuid.nullable(),
    amount,
  })
  .strict()
  .refine((v) => (v.sales_invoice_id === null) !== (v.customer_deposit_ledger_id === null));
const snapshot = z
  .object({
    company_id: uuid,
    receipt_id: uuid,
    total_amount: amount,
    lines: z
      .array(
        z
          .object({
            id: uuid,
            company_id: uuid,
            payment_receipt_id: uuid,
            line_no: z.number().int().positive(),
            amount,
          })
          .strict(),
      )
      .min(1)
      .max(10_000),
    allocations: z.array(allocation).max(10_000),
  })
  .strict();

// Exact distribution only, not invoice outstanding/customer authority/deposit authorization.
export function reconcilePaymentAllocationTotals(input: unknown) {
  const parsed = snapshot.safeParse(input);
  if (!parsed.success)
    throw AppError.validation(
      'allocations',
      'INVALID_ALLOCATIONS',
      'Complete canonical allocation rows are required',
    );
  const { allocations, ...receipt } = parsed.data;
  reconcilePaymentLineTotals(receipt);
  const byLine = new Map(
    receipt.lines.map((line) => [line.id, { amount: scaled(line.amount, 2), allocated: 0n }]),
  );
  const ids = new Set<string>();
  for (const item of allocations) {
    const line = byLine.get(item.payment_line_id);
    if (item.company_id !== receipt.company_id || !line || ids.has(item.id))
      throw AppError.validation(
        'allocations',
        'ALLOCATION_BINDING',
        'Allocation must belong uniquely to this receipt company and line',
      );
    ids.add(item.id);
    line.allocated += scaled(item.amount, 2);
    if (line.allocated > line.amount)
      throw AppError.validation(
        'allocations',
        'LINE_OVERALLOCATED',
        'Allocation exceeds its payment line',
      );
  }
  let allocated = 0n;
  const lines = [...byLine]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, line]) => {
      allocated += line.allocated;
      return Object.freeze({
        payment_line_id: id,
        allocated_amount: formatted(line.allocated, 2),
        unallocated_amount: formatted(line.amount - line.allocated, 2),
      });
    });
  return Object.freeze({
    total_amount: receipt.total_amount,
    allocated_amount: formatted(allocated, 2),
    unallocated_amount: formatted(scaled(receipt.total_amount, 2) - allocated, 2),
    lines: Object.freeze(lines),
    validation_scope: 'ALLOCATION_AMOUNTS_AND_LINE_IDENTITY' as const,
    target_customer_verification: 'UNAVAILABLE' as const,
    posting_eligible: false as const,
  });
}
