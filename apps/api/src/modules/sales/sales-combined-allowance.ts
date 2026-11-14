import {
  compareNominalLineAmount,
  compareNominalPriceReduction,
} from './sales-discount-calculation.js';
import { moneyCents } from '../pricing/manual-price.contract.js';

// SB-06: satu allowance untuk seluruh manfaat potongan pada baris. Kenaikan
// harga tidak mengimbangi diskon dan tidak mendapat izin dari kalkulasi ini.
export function compareCombinedSalesAllowance(
  originalPrice: string,
  proposedPrice: string,
  quantity: string,
  lineDiscount: string,
  invoiceAllocated: string,
  applicableLimits: readonly string[],
) {
  const reduction = compareNominalPriceReduction(
    originalPrice,
    proposedPrice,
    quantity,
    applicableLimits,
  );
  const extra = (moneyCents(lineDiscount) + moneyCents(invoiceAllocated)) * 10000n;
  const priceAmount = BigInt(reduction.amount_exact.replace('.', ''));
  const total = priceAmount + extra;
  const exact = `${total / 1000000n}.${(total % 1000000n).toString().padStart(6, '0')}`;
  return Object.freeze({
    ...compareNominalLineAmount(exact, applicableLimits),
    combination: 'SB06_PRICE_REDUCTION_PLUS_LINE_AND_INVOICE_DISCOUNT' as const,
    price_reduction_exact: reduction.amount_exact,
    line_discount_amount: lineDiscount,
    invoice_discount_allocated_amount: invoiceAllocated,
    price_increase_present: reduction.price_increase_present,
  });
}
