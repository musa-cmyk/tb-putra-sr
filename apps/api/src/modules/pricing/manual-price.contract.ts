import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { priceMoney } from './pricing.schemas.js';

// Internal server-owned adapter outputs, NOT a policy-authoring format. Allowances
// must already be normalized by a future approved canonical authority workflow.
// No percentage/nominal precedence or conversion is selected here.
const date = z
  .string()
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
export const manualAuthoritySnapshot = z
  .object({
    configuration_id: z.string().uuid(),
    version_no: z.number().int().positive(),
    company_id: z.string().uuid(),
    branch_id: z.string().uuid().nullable(),
    user_id: z.string().uuid(),
    role_id: z.string().uuid(),
    permission_code: z.string().min(1).max(96),
    effective_from: date,
    effective_to: date.nullable(),
    active: z.literal(true),
    resolution: z.literal('UNAMBIGUOUS'),
    reason_module: z.string().min(1).max(48),
    max_reduction: priceMoney,
    max_increase: priceMoney,
    max_discount_amount: priceMoney,
    discount_policy_id: z.string().uuid(),
    discount_policy_version: z.number().int().positive(),
  })
  .strict();
export type ManualPriceAuthority = z.infer<typeof manualAuthoritySnapshot>;

// Future Sales calculates/allocates discounts. Pricing never trusts client totals,
// invents an allocation/rounding rule, or treats unavailable calculation as zero.
export const manualDiscountSnapshot = z
  .object({
    company_id: z.string().uuid(),
    sales_line_id: z.string().uuid(),
    line_version: z.number().int().positive(),
    quantity: z.string(),
    proposed_price: priceMoney,
    calculation_id: z.string().uuid(),
    calculation_version: z.number().int().positive(),
    line_discount_amount: priceMoney,
    invoice_discount_allocated_amount: priceMoney,
    policy_id: z.string().uuid(),
    policy_version: z.number().int().positive(),
  })
  .strict();
export type ManualPriceDiscount = z.infer<typeof manualDiscountSnapshot>;
export const manualQuantity = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,14})\.\d{4}$/)
  .refine((v) => BigInt(v.replace('.', '')) > 0n, 'Quantity must be positive');
export const moneyCents = (value: string) => BigInt(priceMoney.parse(value).replace('.', ''));

// Compare total net amount with floor * quantity at scale 6. No division of an
// allocated discount by fractional quantity and no invented rounding policy.
export function manualNetAmounts(
  price: string,
  floor: string,
  quantity: string,
  lineDiscount: string,
  invoiceDiscount: string,
) {
  const qty = BigInt(manualQuantity.parse(quantity).replace('.', ''));
  const discount = moneyCents(lineDiscount) + moneyCents(invoiceDiscount);
  const gross = moneyCents(price) * qty;
  const afterLine = gross - moneyCents(lineDiscount) * 10000n;
  const net = afterLine - moneyCents(invoiceDiscount) * 10000n;
  if (afterLine < 0n || net < 0n)
    throw AppError.validation('discount', 'INVALID_DISCOUNT', 'Discount exceeds line value');
  const exact = (amount: bigint) =>
    `${amount / 1000000n}.${(amount % 1000000n).toString().padStart(6, '0')}`;
  return {
    gross_amount: exact(gross),
    after_line_discount_amount: exact(afterLine),
    net_amount: exact(net),
    minimum_amount: exact(moneyCents(floor) * qty),
    below_floor: net < moneyCents(floor) * qty,
    total_discount_cents: discount,
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
export const manualProposalHash = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');
export function freezeManualSnapshot<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeManualSnapshot(item);
    Object.freeze(value);
  }
  return value;
}

// Future registered Sales F0-B adapter calls this after fresh evaluation in its
// existing locked transaction. This is not an approval engine or receipt.
export function assertCurrentManualProposal(expectedHash: string, currentHash: string) {
  if (!/^[a-f0-9]{64}$/.test(expectedHash) || expectedHash !== currentHash)
    throw new AppError(409, 'VERSION_CONFLICT', 'Manual price proposal changed; evaluate again');
}
