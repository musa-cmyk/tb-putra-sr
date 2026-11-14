import { describe, expect, it } from 'vitest';
import { calculateSalesDemoDraft } from '../../src/modules/sales/sales-draft-calculation.js';

describe('L024-WR-01/02/03: total lengkap DRAFT DEMO', () => {
  it.each([
    ['100.00', '100.00', '10.00', '110.00', '0.00'],
    ['10.01', '10.01', '1.00', '11.00', '-0.01'],
    ['10.49', '10.49', '1.05', '12.00', '0.46'],
    ['5.00', '5.00', '0.50', '6.00', '0.50'],
    ['0.05', '0.05', '0.01', '0.00', '-0.06'],
    ['0.00', '0.00', '0.00', '0.00', '0.00'],
  ])('merekonsiliasi harga %s tanpa menyamarkan delta', (price, subtotal, tax, total, delta) => {
    expect(calculateSalesDemoDraft([{ qty: '1.0000', selling_price: price }])).toMatchObject({
      subtotal,
      tax_total: tax,
      grand_total: total,
      rounding_adjustment: delta,
      discount_total: '0.00',
      fee_total: '0.00',
      payment_status: 'NOT_STARTED',
    });
  });
  it.each([
    ['0.3333', '1.00', '0.33'],
    ['0.0050', '1.00', '0.01'],
    ['0.0049', '1.00', '0.00'],
    ['0.0051', '1.00', '0.01'],
    ['1.2345', '2.00', '2.47'],
  ])('membulatkan gross %s × %s per baris', (qty, price, gross) => {
    expect(calculateSalesDemoDraft([{ qty, selling_price: price }]).lines[0]?.gross_amount).toBe(
      gross,
    );
  });
  it('membulatkan tax per baris dan tagihan hanya setelah dijumlahkan', () => {
    const result = calculateSalesDemoDraft(
      Array.from({ length: 10 }, () => ({ qty: '1', selling_price: '0.05' })),
    );
    expect(result).toMatchObject({
      subtotal: '0.50',
      tax_total: '0.10',
      grand_total: '1.00',
      rounding_adjustment: '0.40',
    });
  });
  it.each(['0', '-1', '0.00001', '1000000000000000'])('menolak qty tidak canonical: %s', (qty) => {
    expect(() => calculateSalesDemoDraft([{ qty, selling_price: '1.00' }])).toThrow();
  });
  it.each(['1.005', '-1.00', 'NaN', '100000000000000000.00'])(
    'menolak harga tidak canonical: %s',
    (price) => {
      expect(() => calculateSalesDemoDraft([{ qty: '1', selling_price: price }])).toThrow();
    },
  );
  it('menolak overflow perkalian', () => {
    expect(() =>
      calculateSalesDemoDraft([
        { qty: '999999999999999.9999', selling_price: '99999999999999999.99' },
      ]),
    ).toThrow();
  });
  it('menolak overflow aggregate', () => {
    expect(() =>
      calculateSalesDemoDraft([
        { qty: '1', selling_price: '60000000000000000.00' },
        { qty: '1', selling_price: '60000000000000000.00' },
      ]),
    ).toThrow();
  });
  it('menolak cart kosong', () => {
    expect(() => calculateSalesDemoDraft([])).toThrow();
  });
});
