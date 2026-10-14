import { describe, expect, it } from 'vitest';
import {
  approvedSalesDemoProfile,
  simulateApprovedSalesDemoTotals,
} from '../../src/modules/sales/sales-demo-calculation.js';
import { exactProduct } from '../../src/modules/purchasing/purchasing-quantity.js';

describe('LOCAL-024 profil pajak DEMO disetujui, bukan calculator/writer usaha', () => {
  it('profil immutable tepat dengan keputusan owner tanpa parameter caller', () => {
    expect(Object.isFrozen(approvedSalesDemoProfile)).toBe(true);
    expect(approvedSalesDemoProfile).toMatchObject({
      tax_mode: 'EXCLUSIVE',
      tax_rate_percent: '10.00',
      tax_rounding: 'HALF_UP_LINE_TWO_DECIMALS',
      payable_rounding: 'HALF_UP_WHOLE_IDR',
    });
  });
  it('contoh latihan100 menghasilkan tax10 dan tagihan110 exact', () => {
    const result = simulateApprovedSalesDemoTotals(['100.00']);
    expect(result.lines).toEqual([
      { net_before_tax: '100.00', tax_amount: '10.00', line_total: '110.00' },
    ]);
    expect(result).toMatchObject({
      tax_total: '10.00',
      unrounded_total: '110.00',
      rounded_payable_example: '110.00',
      rounding_difference_example: '0.00',
      canonical_sales_write_available: false,
    });
    expect(result).not.toHaveProperty('grand_total');
  });
  it.each([
    ['0.04', '0.00'],
    ['0.05', '0.01'],
    ['0.06', '0.01'],
    ['0.14', '0.01'],
    ['0.15', '0.02'],
  ])('tax half-up per baris net %s -> %s', (net, tax) => {
    expect(simulateApprovedSalesDemoTotals([net]).lines[0]?.tax_amount).toBe(tax);
  });
  it('tax per baris bukan tax dibulatkan setelah aggregation', () => {
    const result = simulateApprovedSalesDemoTotals(['0.05', '0.05']);
    expect(result.tax_total).toBe('0.02');
    expect(result.unrounded_total).toBe('0.12');
    expect(result.rounding_difference_example).toBe('-0.12');
  });
  it('selisih invoice negatif/positif tetap bertanda, tidak dijadikan fee/discount/tax', () => {
    const down = simulateApprovedSalesDemoTotals(['10.01']);
    expect(down).toMatchObject({
      tax_total: '1.00',
      unrounded_total: '11.01',
      rounded_payable_example: '11.00',
      rounding_difference_example: '-0.01',
    });
    const up = simulateApprovedSalesDemoTotals(['10.49']);
    expect(up).toMatchObject({
      tax_total: '1.05',
      unrounded_total: '11.54',
      rounded_payable_example: '12.00',
      rounding_difference_example: '0.46',
    });
    for (const result of [down, up]) {
      expect(result).not.toHaveProperty('fee_total');
      expect(result).not.toHaveProperty('discount_total');
      expect(result.canonical_sales_write_available).toBe(false);
    }
  });
  it('invoice tepat setengah rupiah dibulatkan naik', () => {
    const result = simulateApprovedSalesDemoTotals(['5.00']);
    expect(result).toMatchObject({
      unrounded_total: '5.50',
      rounded_payable_example: '6.00',
      rounding_difference_example: '0.50',
    });
  });
  it('penjumlahan data10/20/30 cocok oracle integer, bukan binary float', () => {
    const result = simulateApprovedSalesDemoTotals(['10.00', '20.00', '30.00']);
    expect(result.tax_total).toBe('6.00');
    expect(result.unrounded_total).toBe('66.00');
    expect(result.rounded_payable_example).toBe('66.00');
  });
  it('angka melampaui safe integer tetap exact', () => {
    const result = simulateApprovedSalesDemoTotals(['90071992547409.91']);
    expect(result.tax_total).toBe('9007199254740.99');
    expect(result.unrounded_total).toBe('99079191802150.90');
    expect(result.rounded_payable_example).toBe('99079191802151.00');
    expect(result.rounding_difference_example).toBe('0.10');
  });
  it('empty, null, decimal tidak canonical dan input number ditolak, bukan nol', () => {
    for (const input of [[], [null], ['0.005'], ['NaN'], ['-1.00'], [100], ['1e2'], ['1,00']])
      expect(() => simulateApprovedSalesDemoTotals(input as string[])).toThrow();
  });
  it('overflow line/aggregation/rounding tidak menghasilkan data yang tidak muat schema', () => {
    expect(() => simulateApprovedSalesDemoTotals(['99999999999999999.99'])).toThrow();
    expect(() =>
      simulateApprovedSalesDemoTotals(['60000000000000000.00', '60000000000000000.00']),
    ).toThrow();
    expect(() => simulateApprovedSalesDemoTotals(['90909090909090909.08'])).toThrow();
  });
  it('gross pecahan tanpa titik rounding sah tetap ditolak oleh primitive existing', () => {
    expect(exactProduct('0.5000', 4, '1.00', 2, 2)).toBe('0.50');
    expect(() => exactProduct('0.3333', 4, '1.00', 2, 2)).toThrow('rounding policy');
  });
});
