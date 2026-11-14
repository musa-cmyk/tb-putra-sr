import { describe, expect, it } from 'vitest';
import {
  calculateSalesDiscounts,
  compareNominalLineAmount,
  compareNominalPriceReduction,
} from '../../src/modules/sales/sales-discount-calculation.js';

const company = '10000000-0000-4000-8000-000000000001',
  order = '20000000-0000-4000-8000-000000000001';
const line = (no: number, price = '1.00', discount = '0.00', qty = '1.0000') => ({
  line_id: `30000000-0000-4000-8000-${String(no).padStart(12, '0')}`,
  line_no: no,
  qty,
  selling_price: price,
  line_discount_amount: discount,
});
const calculate = (lines = [line(1)], invoice = '0.00', version = 1) =>
  calculateSalesDiscounts({
    company_id: company,
    order_id: order,
    expected_order_version: version,
    lines,
    invoice_discount_amount: invoice,
  });
describe('SB-01/03/05 BR-03.04/05: diskon exact dan limit nominal per baris', () => {
  it('diskon baris lebih dahulu; alokasi berasal dari nilai sesudah diskon', () => {
    const r = calculate([line(1, '100.00', '50.00'), line(2, '100.00')], '30.00');
    expect(r).toMatchObject({
      subtotal: '200.00',
      line_discount_total: '50.00',
      invoice_discount_total: '30.00',
      discount_total: '80.00',
      net_before_tax: '120.00',
      version_binding: 'ORDER_VERSION',
      usable_for_sale: false,
    });
    expect(r.lines.map((l) => l.invoice_discount_allocated_amount)).toEqual(['10.00', '20.00']);
  });
  it('sisa terbesar mendapat sen lebih dahulu, bukan urutan input', () => {
    const r = calculate([line(1, '1.00'), line(2, '2.00'), line(3, '3.00')], '0.02');
    expect(r.lines.map((l) => l.invoice_discount_allocated_amount)).toEqual([
      '0.00',
      '0.01',
      '0.01',
    ]);
    expect(r.net_before_tax).toBe('5.98');
  });
  it('pecahan seri mengikuti nomor baris, hasil/fingerprint tidak bergantung urutan array', () => {
    const a = calculate([line(9), line(2), line(5)], '0.01'),
      b = calculate([line(5), line(9), line(2)], '0.01');
    expect(a).toEqual(b);
    expect(a.lines.map((l) => [l.line_no, l.invoice_discount_allocated_amount])).toEqual([
      [2, '0.01'],
      [5, '0.00'],
      [9, '0.00'],
    ]);
  });
  it('sisa beberapa sen dibagi satu per baris, jumlah persis dan net tidak negatif', () => {
    const r = calculate([line(1), line(2), line(3)], '0.02');
    expect(r.lines.map((l) => l.invoice_discount_allocated_amount)).toEqual([
      '0.01',
      '0.01',
      '0.00',
    ]);
    expect(r.net_before_tax).toBe('2.98');
  });
  it('baris nol tidak menerima alokasi dan basis nol tidak membagi nol', () => {
    expect(
      calculate([line(1, '1.00', '1.00'), line(2)], '0.01').lines[0]!
        .invoice_discount_allocated_amount,
    ).toBe('0.00');
    expect(calculate([line(1, '0.00')]).net_before_tax).toBe('0.00');
  });
  it('diskon seluruh nilai menghasilkan nol tanpa selisih', () => {
    const r = calculate([line(1, '1.01', '0.01'), line(2, '2.00')], '3.00');
    expect(r.net_before_tax).toBe('0.00');
    expect(r.lines.map((l) => l.net_before_tax)).toEqual(['0.00', '0.00']);
  });
  it.each([
    ['0.0050', '1.00', '0.01'],
    ['0.0049', '1.00', '0.00'],
    ['0.3333', '1.00', '0.33'],
  ])('gross HALF_UP sebelum diskon qty %s', (qty, price, gross) => {
    expect(calculate([line(1, price, '0.00', qty)]).subtotal).toBe(gross);
  });
  it('menjaga sen pada nilai melebihi ketelitian Number', () => {
    const r = calculate([line(1, '90071992547409.91'), line(2, '0.09')], '0.01');
    expect(r.subtotal).toBe('90071992547410.00');
    expect(r.net_before_tax).toBe('90071992547409.99');
    expect(r.lines[0]!.invoice_discount_allocated_amount).toBe('0.01');
  });
  it('data/hasil beku dan versi order memengaruhi fingerprint', () => {
    const a = calculate();
    expect(Object.isFrozen(a.lines[0])).toBe(true);
    expect(a.calculation_fingerprint).not.toBe(
      calculate([line(1)], '0.00', 2).calculation_fingerprint,
    );
    expect(a.calculation_fingerprint).not.toBe(
      calculate([line(1, '1.01')]).calculation_fingerprint,
    );
    expect(a.calculation_fingerprint).not.toBe(
      calculate([line(1)], '0.01').calculation_fingerprint,
    );
  });
  it.each([
    () => calculate([], '0.00'),
    () => calculate([line(1), line(1)]),
    () => calculate([line(1), { ...line(2), line_no: 1 }]),
    () => calculate([line(1, '1.00', '1.01')]),
    () => calculate([line(1)], '1.01'),
    () => calculate([line(1, '0.00')], '0.01'),
  ])('input/basis/alokasi invalid ditolak #%#', (action) => expect(action).toThrow());
  it.each([
    () => calculate([line(1, '99999999999999999.99', '0.00', '2.0000')]),
    () => calculate([line(1, '60000000000000000.00'), line(2, '60000000000000000.00')]),
    () => calculate([line(1, '1.001')]),
    () => calculate([line(1, '1.00', '0.00', '0.0000')]),
  ])('overflow/decimal invalid ditolak #%#', (action) => expect(action).toThrow());
  it('rekonsiliasi deterministik pada banyak komposisi tanpa kehilangan sen', () => {
    for (let count = 1; count <= 12; count++)
      for (let cents = 0; cents <= 20; cents++) {
        const r = calculate(
          Array.from({ length: count }, (_, i) => line(i + 1, `${i + 1}.00`)),
          `0.${String(cents).padStart(2, '0')}`,
        );
        const sum = r.lines.reduce(
          (n, l) => n + BigInt(l.invoice_discount_allocated_amount.replace('.', '')),
          0n,
        );
        expect(sum).toBe(BigInt(cents));
        for (const l of r.lines)
          expect(BigInt(l.net_before_tax.replace('.', ''))).toBeGreaterThanOrEqual(0n);
      }
  });
  it('limit efektif adalah yang terkecil dan tidak tergantung urutan', () => {
    expect(compareNominalLineAmount('3.000000', ['5.00', '2.00', '4.00'])).toMatchObject({
      effective_limit: '2.00',
      within_limit: false,
      basis: 'IDR_PER_LINE',
      usable_for_sale: false,
    });
    expect(compareNominalLineAmount('2.000000', ['4.00', '2.00', '5.00']).within_limit).toBe(true);
  });
  it('tanpa konfigurasi tetap nol; potongan pecahan tidak dibulatkan turun', () => {
    expect(compareNominalLineAmount('0.000000', [])).toMatchObject({
      effective_limit: '0.00',
      within_limit: true,
      configuration_count: 0,
    });
    expect(compareNominalPriceReduction('0.02', '0.01', '0.0001', [])).toMatchObject({
      amount_exact: '0.000001',
      effective_limit: '0.00',
      within_limit: false,
    });
  });
  it('potongan harga dihitung per seluruh baris, bukan per unit', () => {
    expect(compareNominalPriceReduction('10.00', '9.00', '1.0000', ['5.00']).within_limit).toBe(
      true,
    );
    expect(compareNominalPriceReduction('10.00', '9.00', '10.0000', ['5.00'])).toMatchObject({
      amount_exact: '10.000000',
      within_limit: false,
    });
    expect(compareNominalPriceReduction('10.00', '11.00', '1.0000', [])).toMatchObject({
      price_increase_present: true,
      usable_for_sale: false,
    });
  });
  it.each([
    () => compareNominalLineAmount('-1.000000', []),
    () => compareNominalLineAmount('1.000000', ['1.001']),
    () => compareNominalLineAmount('1.000000', ['NaN']),
    () => compareNominalPriceReduction('1.00', '0.00', '0.0000', []),
  ])('limit/amount invalid ditolak #%#', (action) => expect(action).toThrow());
});
