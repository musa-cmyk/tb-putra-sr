import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';

// Profil owner-approved, hanya simulasi DEMO; bukan configuration/default usaha.
export const approvedSalesDemoProfile = Object.freeze({
  approval_reference: 'Sentinel_5bf9c4d51b108191b9a41ae49e7f5923',
  classification: 'DEMO_ONLY' as const,
  tax_mode: 'EXCLUSIVE' as const,
  tax_rate_percent: '10.00',
  tax_rounding: 'HALF_UP_LINE_TWO_DECIMALS' as const,
  payable_rounding: 'HALF_UP_WHOLE_IDR' as const,
});

function centsToMoney(value: bigint, field: string): string {
  if (value < 0n || value > 9999999999999999999n)
    throw AppError.validation(field, 'PRECISION_EXCEEDED', 'Nominal melebihi kapasitas uang.');
  return formatted(value, 2);
}

// Input adalah net sesudah diskon yang sudah exact2 dan ditentukan server kelak.
// Fungsi tidak resolve harga, alokasi diskon, permission, gross rounding atau tax profile usaha.
// Tidak ada endpoint/controller/provider writer yang memanggil fungsi ini.
export function simulateApprovedSalesDemoTotals(netLineAmounts: readonly string[]) {
  const amounts = z.array(priceMoney).min(1).parse(netLineAmounts);
  let totalCents = 0n;
  let taxCents = 0n;
  const lines = amounts.map((net) => {
    const netCents = scaled(net, 2);
    // Tax10% berarti netCents/10; half-up tax cent tanpa floating point.
    const lineTaxCents = (netCents + 5n) / 10n;
    const lineTotalCents = netCents + lineTaxCents;
    totalCents += lineTotalCents;
    taxCents += lineTaxCents;
    return {
      net_before_tax: net,
      tax_amount: centsToMoney(lineTaxCents, 'tax_amount'),
      line_total: centsToMoney(lineTotalCents, 'line_total'),
    };
  });
  const roundedCents = ((totalCents + 50n) / 100n) * 100n;
  return {
    classification: 'DEMO_CALCULATION_ONLY' as const,
    approval_reference: approvedSalesDemoProfile.approval_reference,
    lines,
    tax_total: centsToMoney(taxCents, 'tax_total'),
    unrounded_total: centsToMoney(totalCents, 'total'),
    rounded_payable_example: centsToMoney(roundedCents, 'rounded_total'),
    rounding_difference_example: formatted(roundedCents - totalCents, 2),
    canonical_sales_write_available: false as const,
    unavailable_reason: 'SIGNED_ROUNDING_REPRESENTATION_NOT_LOCKED' as const,
  };
}
