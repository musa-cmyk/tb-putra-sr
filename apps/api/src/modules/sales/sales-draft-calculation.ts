import { AppError } from '../../common/contracts.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';
import {
  approvedSalesDemoProfile,
  simulateApprovedSalesDemoTotals,
} from './sales-demo-calculation.js';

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
