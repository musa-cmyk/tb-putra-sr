import { AppError } from '../../common/contracts.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import {
  approvedSalesDemoProfile,
  simulateApprovedSalesDemoTotals,
} from './sales-demo-calculation.js';
import type { SalesRuntimeMode } from './sales-draft-runtime.js';

export const salesDraftDecision = 'Sentinel_5c4b152fb7488191b472f030e2cf12ff';
export const salesDraftPaymentStatus = 'NOT_STARTED' as const;

// Kalkulasi server untuk profil DEMO yang disetujui, bukan default pajak usaha.
// Harga harus sudah diselesaikan dan diotorisasi oleh adapter canonical writer.
export function calculateSalesDemoDraft(input: readonly { qty: string; selling_price: string }[]) {
  const gross = input.map((line) => {
    const qty = scaled(line.qty, 4);
    if (qty <= 0n) throw AppError.validation('qty', 'INVALID_SIGN', 'Jumlah barang harus positif.');
    const price = scaled(priceMoney.parse(line.selling_price), 2);
    // qty scale4 × price scale2 = exact scale6; HALF_UP ke sen.
    return formatted((qty * price + 5000n) / 10000n, 2);
  });
  const calculation = simulateApprovedSalesDemoTotals(gross);
  const subtotal = formatted(
    gross.reduce((sum, value) => sum + scaled(value, 2), 0n),
    2,
  );
  return {
    subtotal,
    discount_total: '0.00',
    tax_total: calculation.tax_total,
    fee_total: '0.00',
    grand_total: calculation.rounded_payable_example,
    rounding_adjustment: calculation.rounding_difference_example,
    payment_status: salesDraftPaymentStatus,
    lines: calculation.lines.map((line) => ({
      gross_amount: line.net_before_tax,
      discount_amount: '0.00',
      tax_amount: line.tax_amount,
      line_total: line.line_total,
    })),
    profile: { ...approvedSalesDemoProfile, writer_decision: salesDraftDecision },
  };
}

// SIP-01/02 (Owner 2026-11-14): business profile has no tax and rounds the payable total to the
// nearest Rp100 HALF_UP (…49 down, …50 up); the signed difference goes to rounding_adjustment.
export const salesLiveProfile = Object.freeze({
  classification: 'BUSINESS' as const,
  calculation_profile: 'NO_TAX_ROUND_100' as const,
  tax_mode: 'NONE' as const,
  tax_rate_percent: '0.00',
  payable_rounding: 'HALF_UP_100_IDR' as const,
  owner_decision: 'SIP-01/SIP-02 2026-11-14',
});
export function calculateSalesLiveDraft(
  input: readonly { qty: string; selling_price: string }[],
  activation: { id: string; version_no: number },
) {
  if (!input.length) throw AppError.validation('items', 'MIN_ITEMS', 'Minimal satu barang.');
  const gross = input.map((line) => {
    const qty = scaled(line.qty, 4);
    if (qty <= 0n) throw AppError.validation('qty', 'INVALID_SIGN', 'Jumlah barang harus positif.');
    const price = scaled(priceMoney.parse(line.selling_price), 2);
    return (qty * price + 5000n) / 10000n;
  });
  const subtotal = gross.reduce((sum, value) => sum + value, 0n);
  // Cents → nearest 10,000 cents (Rp100), HALF_UP on a non-negative amount.
  const grand = ((subtotal + 5000n) / 10000n) * 10000n;
  return {
    subtotal: formatted(subtotal, 2),
    discount_total: '0.00',
    tax_total: '0.00',
    fee_total: '0.00',
    grand_total: formatted(grand, 2),
    rounding_adjustment: formatted(grand - subtotal, 2),
    payment_status: salesDraftPaymentStatus,
    lines: gross.map((value) => ({
      gross_amount: formatted(value, 2),
      discount_amount: '0.00',
      tax_amount: '0.00',
      line_total: formatted(value, 2),
    })),
    profile: {
      ...salesLiveProfile,
      activation_id: activation.id,
      activation_version_no: activation.version_no,
    },
  };
}
export type SalesDraftTotals =
  ReturnType<typeof calculateSalesDemoDraft> | ReturnType<typeof calculateSalesLiveDraft>;
export function calculateSalesDraft(
  input: readonly { qty: string; selling_price: string }[],
  mode: SalesRuntimeMode,
): SalesDraftTotals {
  return mode.kind === 'LIVE'
    ? calculateSalesLiveDraft(input, mode.activation)
    : calculateSalesDemoDraft(input);
}
