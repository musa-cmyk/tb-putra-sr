import type { CartContext, CartOption } from '../../app/pos/cart-state';
export const cartFixtureId = (value: number): string =>
  `72000000-0000-4000-8000-${value.toString().padStart(12, '0')}`;
export const cartFixtureContext: CartContext = {
  company_id: cartFixtureId(1),
  branch_id: cartFixtureId(2),
  counter_id: cartFixtureId(3),
  actor_id: cartFixtureId(4),
  session_id: cartFixtureId(5),
  session_epoch: 1,
  stock_location_ids: [cartFixtureId(6)],
  projection_key: 'SYNTHETIC-CART-REVIEW-1',
};
// Nilai contoh saja, tidak membentuk saldo/konfigurasi/akun usaha.
export const cartFixtureOption: CartOption = {
  option_id: cartFixtureId(7),
  company_id: cartFixtureId(1),
  branch_id: cartFixtureId(2),
  sku_id: cartFixtureId(8),
  sku: 'DEMO-KABEL',
  product_name: 'Kabel contoh',
  unit_id: cartFixtureId(9),
  unit_code: 'M',
  unit_scale: 4,
  sku_unit_revision: 1,
  conversion_to_base: '1.00000000',
  stock_location_id: cartFixtureId(6),
  location_name: 'Gudang contoh',
  available_qty: '3.0000',
  barcode: '00123',
  barcode_target: 'SKU_UNIT',
  association_state: 'CURRENT',
  active: true,
  sales_enabled: true,
};
