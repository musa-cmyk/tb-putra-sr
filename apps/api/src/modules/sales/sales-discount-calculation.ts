import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { priceMoney } from '../pricing/pricing.schemas.js';
import {
  freezeManualSnapshot,
  manualProposalHash,
  manualQuantity,
  moneyCents,
} from '../pricing/manual-price.contract.js';
import { formatted, scaled } from '../purchasing/purchasing-quantity.js';

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const lineSchema = z
  .object({
    line_id: uuid,
    line_no: z.number().int().min(1).max(2147483647),
    qty: manualQuantity,
    selling_price: priceMoney,
    line_discount_amount: priceMoney,
  })
  .strict();
const inputSchema = z
  .object({
    company_id: uuid,
    order_id: uuid,
    expected_order_version: z.number().int().min(1).max(2147483647),
    lines: z.array(lineSchema).min(1),
    invoice_discount_amount: priceMoney,
  })
  .strict();
export type SalesDiscountCalculationInput = z.infer<typeof inputSchema>;

// SB-05 / BR-03.05: fakta milik server, bukan DTO publik atau izin memberi diskon.
// Gross HALF_UP 2 desimal sesuai WR-02; tidak memilih pajak atau harga master.
export function calculateSalesDiscounts(raw: unknown) {
  const input = inputSchema.parse(raw);
  if (
    new Set(input.lines.map((line) => line.line_id)).size !== input.lines.length ||
    new Set(input.lines.map((line) => line.line_no)).size !== input.lines.length
  )
    throw AppError.validation('lines', 'DUPLICATE_LINE', 'Identitas dan nomor baris harus unik.');
  const invoice = moneyCents(input.invoice_discount_amount);
  const lines = input.lines
    .toSorted((a, b) => a.line_no - b.line_no)
    .map((line) => {
      const gross = (scaled(line.qty, 4) * moneyCents(line.selling_price) + 5000n) / 10000n;
      formatted(gross, 2); // validasi kapasitas numeric(19,2) sebelum diskon
      const discount = moneyCents(line.line_discount_amount);
      if (discount > gross)
        throw AppError.validation(
          'line_discount_amount',
          'INVALID_DISCOUNT',
          'Diskon baris melebihi gross.',
        );
      return { ...line, gross, discount, basis: gross - discount, allocated: 0n, remainder: 0n };
    });
  const subtotal = lines.reduce((sum, line) => sum + line.gross, 0n);
  formatted(subtotal, 2);
  const basis = lines.reduce((sum, line) => sum + line.basis, 0n);
  if (invoice > basis)
    throw AppError.validation(
      'invoice_discount_amount',
      'INVALID_DISCOUNT',
      'Diskon nota melebihi nilai setelah diskon baris.',
    );
  if (basis > 0n)
    for (const line of lines) {
      const numerator = invoice * line.basis;
      line.allocated = numerator / basis;
      line.remainder = numerator % basis;
    }
  let remaining = invoice - lines.reduce((sum, line) => sum + line.allocated, 0n);
  const priority = lines.toSorted((a, b) =>
    a.remainder === b.remainder ? a.line_no - b.line_no : a.remainder > b.remainder ? -1 : 1,
  );
  for (const line of priority) {
    if (remaining === 0n) break;
    line.allocated += 1n;
    remaining -= 1n;
  }
  if (remaining !== 0n || lines.some((line) => line.allocated > line.basis))
    throw new AppError(409, 'STATE_CONFLICT', 'Alokasi diskon tidak dapat direkonsiliasi.');
  const lineDiscount = lines.reduce((sum, line) => sum + line.discount, 0n);
  const calculation = {
    schema_version: 1,
    algorithm: 'SB05_PROPORTIONAL_LARGEST_REMAINDER_LINE_NO_V1' as const,
    company_id: input.company_id,
    order_id: input.order_id,
    observed_order_version: input.expected_order_version,
    version_binding: 'ORDER_VERSION' as const,
    subtotal: formatted(subtotal, 2),
    line_discount_total: formatted(lineDiscount, 2),
    invoice_discount_total: formatted(invoice, 2),
    discount_total: formatted(lineDiscount + invoice, 2),
    net_before_tax: formatted(basis - invoice, 2),
    lines: lines.map((line) => ({
      line_id: line.line_id,
      line_no: line.line_no,
      qty: line.qty,
      selling_price: line.selling_price,
      gross_amount: formatted(line.gross, 2),
      line_discount_amount: formatted(line.discount, 2),
      after_line_discount_amount: formatted(line.basis, 2),
      invoice_discount_allocated_amount: formatted(line.allocated, 2),
      net_before_tax: formatted(line.basis - line.allocated, 2),
    })),
    usable_for_sale: false as const,
    final_authorized_price: null,
  };
  return freezeManualSnapshot({
    ...calculation,
    calculation_fingerprint: manualProposalHash(calculation),
  });
}

const exactAmount = z.string().regex(/^(?:0|[1-9]\d{0,16})\.\d{6}$/);
// SB-03: pemanggil provider canonical kelak memasok SEMUA limit yang memang
// berlaku. Helper ini tidak memilih scope/role, menerbitkan grant atau menyimpan policy.
export function compareNominalLineAmount(amount: string, applicableLimits: readonly string[]) {
  const exact = BigInt(exactAmount.parse(amount).replace('.', ''));
  const limits = applicableLimits.map((limit) => moneyCents(limit));
  const effective = limits.length ? limits.reduce((a, b) => (a < b ? a : b)) : 0n;
  return Object.freeze({
    basis: 'IDR_PER_LINE' as const,
    amount_exact: amount,
    effective_limit: formatted(effective, 2),
    within_limit: exact <= effective * 10000n,
    configuration_count: limits.length,
    usable_for_sale: false as const,
  });
}

// Potongan dari perubahan harga dibandingkan sebagai nilai SELURUH baris;
// pecahan terkecil tidak dibulatkan turun sehingga limit nol tetap menolak potongan.
export function compareNominalPriceReduction(
  originalPrice: string,
  proposedPrice: string,
  quantity: string,
  applicableLimits: readonly string[],
) {
  const original = moneyCents(originalPrice),
    proposed = moneyCents(proposedPrice);
  const qty = scaled(manualQuantity.parse(quantity), 4);
  formatted((original * qty + 5000n) / 10000n, 2);
  formatted((proposed * qty + 5000n) / 10000n, 2);
  const reduction = original > proposed ? (original - proposed) * qty : 0n;
  const amount = `${reduction / 1000000n}.${(reduction % 1000000n).toString().padStart(6, '0')}`;
  return Object.freeze({
    ...compareNominalLineAmount(amount, applicableLimits),
    price_increase_present: proposed > original,
  });
}
