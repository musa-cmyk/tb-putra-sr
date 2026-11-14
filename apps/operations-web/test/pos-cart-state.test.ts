import { describe, expect, it } from 'vitest';
import {
  appendCartLine,
  cartContextKey,
  cartStockWarning,
  createTemporaryCart,
  normalizeCartQuantity,
  removeCartLine,
  resolveCartScan,
  scanCartOption,
  updateCartQuantity,
  validateCartProjection,
} from '../app/pos/cart-state';
import {
  cartFixtureContext as context,
  cartFixtureOption as option,
  cartFixtureId as id,
} from './helpers/pos-cart-fixture';

describe('LOCAL-024 subset cart sementara; bukan Sales DRAFT tersimpan', () => {
  it('L024-AC-005 pecahan dan conversion exact, tanpa pembulatan', () => {
    expect(normalizeCartQuantity('1,25', 2, '100.00000000')).toEqual({
      qty: '1.2500',
      qty_base: '125.0000',
    });
    expect(normalizeCartQuantity('999999999999999.9999', 4, '1')).toEqual({
      qty: '999999999999999.9999',
      qty_base: '999999999999999.9999',
    });
    expect(() => normalizeCartQuantity('0.0001', 4, '0.00000001')).toThrow(
      'tidak dapat disimpan tepat',
    );
    expect(() => normalizeCartQuantity('999999999999999.9999', 4, '2')).toThrow('kapasitas');
  });
  it.each([
    '0',
    '-1',
    '1e3',
    'NaN',
    'Infinity',
    '1.234,5',
    '1 000',
    '0.00001',
    '',
    '1000000000000000',
  ])('qty tidak sah %j tidak masuk cart', (value) => {
    expect(() => normalizeCartQuantity(value, 4, '1')).toThrow();
  });
  it('unit bulat menerima nol pecahan tetapi menolak pecahan dan factor tidak sah', () => {
    expect(normalizeCartQuantity('2.0000', 0, '1').qty).toBe('2.0000');
    expect(() => normalizeCartQuantity('2.1', 0, '1')).toThrow();
    for (const factor of ['0', '-1', '1e2', '0.000000001'])
      expect(() => normalizeCartQuantity('1', 4, factor)).toThrow();
  });
  it('L024-AC-004 scan berulang mempertahankan ref dan tidak mengubah snapshot stok', () => {
    const empty = createTemporaryCart(context);
    const first = scanCartOption(empty, context, option, id(10));
    const next = scanCartOption(first, context, option, id(11));
    expect(next.lines).toHaveLength(1);
    expect(next.lines[0]).toMatchObject({ line_ref: id(10), qty: '2.0000', qty_base: '2.0000' });
    expect(first.lines[0]?.qty).toBe('1.0000');
    expect(empty.lines).toHaveLength(0);
    expect(option.available_qty).toBe('3.0000');
  });
  it('L024-AC-004 memilih baris ketika ada dua target sama, tidak auto merge', () => {
    let state = appendCartLine(createTemporaryCart(context), context, option, '1', id(10));
    state = appendCartLine(state, context, option, '2', id(11));
    expect(() => scanCartOption(state, context, option, id(12))).toThrow('Pilih baris');
    const next = scanCartOption(state, context, option, id(12), id(11));
    expect(next.lines.map((line) => [line.line_ref, line.qty])).toEqual([
      [id(10), '1.0000'],
      [id(11), '3.0000'],
    ]);
    expect(() => scanCartOption(state, context, option, id(12), id(99))).toThrow();
  });
  it('edit/remove lokal mempertahankan ref lain dan menolak ref hilang/ganda', () => {
    const first = appendCartLine(createTemporaryCart(context), context, option, '1', id(10));
    expect(() => appendCartLine(first, context, option, '1', id(10))).toThrow();
    const changed = updateCartQuantity(first, context, id(10), '2.25');
    expect(changed.lines[0]).toMatchObject({ line_ref: id(10), qty: '2.2500' });
    const removed = removeCartLine(changed, context, id(10));
    expect(removed.lines).toEqual([]);
    expect(() => updateCartQuantity(removed, context, id(10), '1')).toThrow();
    expect(() => removeCartLine(removed, context, id(10))).toThrow();
  });
  it('L024-AC-003 barcode trim-only mempertahankan nol depan dan tidak menjadi alias', () => {
    expect(resolveCartScan(context, [option], ' 00123 ')).toEqual([option]);
    for (const code of ['123', '00 123', '', '0'.repeat(65)])
      expect(() => resolveCartScan(context, [option], code)).toThrow();
    const otherUnit = {
      ...option,
      option_id: id(12),
      unit_id: id(13),
      barcode_target: 'SKU' as const,
    };
    expect(
      resolveCartScan(context, [{ ...option, barcode_target: 'SKU' }, otherUnit], '00123'),
    ).toHaveLength(2);
  });
  it('historical/inactive/disallowed projection ditolak tanpa mengganti revision', () => {
    for (const changed of [
      { ...option, association_state: 'HISTORICAL' as const },
      { ...option, active: false },
      { ...option, sales_enabled: false },
    ])
      expect(() => resolveCartScan(context, [changed], '00123')).toThrow();
    expect(() => validateCartProjection(context, [option, option])).toThrow();
  });
  it('L024-AC-009 tidak menggabungkan context/session/epoch/scope baru dengan cart lama', () => {
    const state = appendCartLine(createTemporaryCart(context), context, option, '1', id(10));
    for (const next of [
      { ...context, branch_id: id(99) },
      { ...context, counter_id: id(99) },
      { ...context, actor_id: id(99) },
      { ...context, session_id: id(99) },
      { ...context, session_epoch: 2 },
      { ...context, stock_location_ids: [] },
      { ...context, projection_key: 'NEW' },
    ])
      expect(() => updateCartQuantity(state, next, id(10), '2')).toThrow('Konteks berubah');
    expect(cartContextKey({ ...context, stock_location_ids: [id(6), id(6)] })).toBe(
      cartContextKey(context),
    );
  });
  it('L024-AC-010 opsi lintas company/branch/location dan price tambahan ditolak', () => {
    for (const foreign of [
      { ...option, company_id: id(99) },
      { ...option, branch_id: id(99) },
      { ...option, stock_location_id: id(99) },
    ])
      expect(() =>
        appendCartLine(createTemporaryCart(context), context, foreign, '1', id(10)),
      ).toThrow();
    expect(() =>
      validateCartProjection(context, [{ ...option, selling_price: '1.00' } as typeof option]),
    ).toThrow();
  });
  it('snapshot projection berubah tidak ditimpa oleh scan berulang', () => {
    const state = scanCartOption(createTemporaryCart(context), context, option, id(10));
    expect(() =>
      scanCartOption(state, context, { ...option, sku_unit_revision: 2 }, id(11)),
    ).toThrow('berubah');
  });
  it('warning kekurangan/negative tersedia tidak memesan atau mengurangi stok', () => {
    const result = appendCartLine(createTemporaryCart(context), context, option, '4', id(10));
    expect(cartStockWarning(result.lines[0]!)).toContain('tidak memesan');
    expect(option.available_qty).toBe('3.0000');
    const negative = appendCartLine(
      createTemporaryCart(context),
      context,
      { ...option, available_qty: '-1.0000' },
      '1',
      id(11),
    );
    expect(cartStockWarning(negative.lines[0]!)).not.toBeNull();
    expect(result).not.toHaveProperty('sales_order_id');
    expect(result).not.toHaveProperty('grand_total');
  });
});
