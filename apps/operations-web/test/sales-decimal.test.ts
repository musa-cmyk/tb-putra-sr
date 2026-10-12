import { describe, expect, it } from 'vitest';
import { formatSalesDecimal } from '../app/sales/orders/sales-decimal';
describe('AC-GEN-017/035 presentasi decimal Sales tetap exact', () => {
  it('uang maksimum numeric(19,2) tidak kehilangan digit di atas safe integer', () => {
    expect(formatSalesDecimal('99999999999999999.99', 'id-ID')).toBe('99.999.999.999.999.999,99');
    expect(formatSalesDecimal('99999999999999999.99', 'en-US')).toBe('99,999,999,999,999,999.99');
  });
  it('quantity dan precision tersimpan dipertahankan ketika bahasa berganti', () => {
    expect(formatSalesDecimal('1234.0001', 'id-ID')).toBe('1.234,0001');
    expect(formatSalesDecimal('1234.0001', 'en-US')).toBe('1,234.0001');
  });
  it('adjustment negatif, nol dan pecahan tidak dibulatkan oleh renderer', () => {
    expect(formatSalesDecimal('-0.01', 'id-ID')).toBe('-0,01');
    expect(formatSalesDecimal('0.00', 'en-US')).toBe('0.00');
    expect(formatSalesDecimal('1.12345678', 'id-ID')).toBe('1,12345678');
  });
  it.each(['NaN', 'Infinity', '1e6', '1,20', '', '0.123456789'])(
    'decimal noncanonical %s ditolak',
    (value) => {
      expect(() => formatSalesDecimal(value, 'id-ID')).toThrow('Invalid canonical decimal');
    },
  );
});
