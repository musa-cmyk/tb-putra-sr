import { describe, it, expect } from 'vitest';
import { compareCombinedSalesAllowance } from '../../src/modules/sales/sales-combined-allowance.js';
describe('SB-06: satu allowance gabungan rupiah per baris', () => {
  it('contoh gabungan menolak dua potongan yang masing-masing masih di bawah batas', () => {
    expect(
      compareCombinedSalesAllowance('10000.00', '7000.00', '1.0000', '2000.00', '0.00', [
        '4000.00',
      ]),
    ).toMatchObject({
      amount_exact: '5000.000000',
      effective_limit: '4000.00',
      within_limit: false,
      usable_for_sale: false,
    });
  });
  it('diskon baris dan alokasi nota keduanya memakai allowance yang sama', () => {
    expect(
      compareCombinedSalesAllowance('10.00', '9.00', '2.0000', '1.00', '1.00', ['4.00']),
    ).toMatchObject({ amount_exact: '4.000000', within_limit: true });
    expect(
      compareCombinedSalesAllowance('10.00', '9.00', '2.0000', '1.00', '1.01', ['4.00']),
    ).toMatchObject({ amount_exact: '4.010000', within_limit: false });
  });
  it('allowance terkecil berlaku untuk total, termasuk limit nol', () => {
    expect(
      compareCombinedSalesAllowance('10.00', '9.00', '1.0000', '1.00', '1.00', [
        '10.00',
        '2.00',
        '4.00',
      ]),
    ).toMatchObject({ amount_exact: '3.000000', effective_limit: '2.00', within_limit: false });
    expect(
      compareCombinedSalesAllowance('10.00', '9.00', '1.0000', '0.00', '0.00', ['10.00', '0.00'])
        .within_limit,
    ).toBe(false);
  });
  it('tanpa konfigurasi nol, pecahan potongan tidak dibulatkan turun', () => {
    expect(
      compareCombinedSalesAllowance('0.02', '0.01', '0.0001', '0.00', '0.00', []),
    ).toMatchObject({ amount_exact: '0.000001', within_limit: false, effective_limit: '0.00' });
  });
  it('kenaikan harga tidak mengurangi pemakaian allowance diskon', () => {
    expect(
      compareCombinedSalesAllowance('10.00', '12.00', '1.0000', '3.00', '0.00', ['2.00']),
    ).toMatchObject({
      amount_exact: '3.000000',
      within_limit: false,
      price_increase_present: true,
      usable_for_sale: false,
    });
  });
  it('jumlah besar dan sen tetap exact', () => {
    expect(
      compareCombinedSalesAllowance(
        '90071992547409.91',
        '90071992547409.90',
        '1.0000',
        '0.01',
        '0.01',
        ['0.03'],
      ),
    ).toMatchObject({ amount_exact: '0.030000', within_limit: true });
  });
  it.each([
    () => compareCombinedSalesAllowance('1.00', '0.00', '1.0000', '-1.00', '0.00', []),
    () => compareCombinedSalesAllowance('1.00', '0.00', '0.0000', '0.00', '0.00', []),
    () => compareCombinedSalesAllowance('1.00', '0.00', '1.0000', '0.00', '0.001', []),
  ])('decimal/qty invalid ditolak #%#', (action) => expect(action).toThrow());
});
