import { describe, expect, it } from 'vitest';
import { posStockWarnings } from '../app/pos/pos-stock-warning';
import type { CartLine } from '../app/pos/cart-state';
import { cartFixtureOption as option, cartFixtureId as id } from './helpers/pos-cart-fixture';
const line = (qty: string, changes: Partial<CartLine['option']> = {}): CartLine => ({
  line_ref: id(80),
  qty,
  qty_base: qty,
  option: { ...option, available_qty: '1.0000', ...changes },
});
describe('LOCAL024 AC-015: stok referensi keranjang', () => {
  it('skala stok dan jumlah yang berbeda tetap membandingkan nilai yang sama', () => {
    for (const value of ['1', '1.0', '1.00', '1.000', '1.0000']) {
      expect(posStockWarnings([line('1.0000', { available_qty: value })])).toEqual([]);
      expect(posStockWarnings([line(value, { available_qty: '1.0000' })])).toEqual([]);
    }
  });

  it('snapshot setara tidak dianggap berbeda dan agregat tetap mendeteksi selisih 0,0001', () => {
    const rows = [line('0.5000', { available_qty: '1' }), line('0.5000')];
    expect(posStockWarnings(rows)).toEqual([]);
    const warnings = posStockWarnings([...rows, line('0.0001', { available_qty: '1.00' })]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('tidak cukup');
  });

  it('snapshot negatif setara memakai tanda dan skala yang sama tanpa menjadi nol', () => {
    const warnings = posStockWarnings([
      line('0.1000', { available_qty: '-0.1' }),
      line('0.1000', { available_qty: '-0.1000' }),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('tidak cukup');
  });

  it('menjumlahkan baris SKU/lokasi yang sama; masing-masing cukup tetapi total kurang', () => {
    expect(posStockWarnings([line('0.7500'), line('0.7500', { unit_id: id(81) })])).toHaveLength(1);
  });
  it('lokasi berbeda tidak digabung dan jumlah sama dengan stok tidak memberi peringatan', () => {
    expect(
      posStockWarnings([line('1.0000'), line('0.7500', { stock_location_id: id(82) })]),
    ).toEqual([]);
  });
  it('snapshot stok tidak konsisten ditandai sebagai perlu pemeriksaan, tanpa memilih nol', () => {
    expect(
      posStockWarnings([line('0.1000'), line('0.1000', { available_qty: '2.0000' })])[0],
    ).toContain('berbeda antarbaris');
  });
  it('nilai besar dan selisih 0,0001 dibandingkan exact tanpa floating point', () => {
    const available_qty = '999999999999999.9998';
    expect(posStockWarnings([line('999999999999999.9999', { available_qty })])[0]).toContain(
      'tidak cukup',
    );
    expect(posStockWarnings([line(available_qty, { available_qty })])).toEqual([]);
  });
});
