/** Answers for the read-only name lookups of the stock documents (STOCK-NAME-01). */
export interface StockLookupIds {
  company: string;
  warehouse: string;
  reason: string;
  sku: string;
  location: string;
  skuUnit: string;
}

export const stockLookupPermissions = [
  'inventory.balance.read',
  'admin.stock_location.read',
  'admin.reason_code.read',
  'master.sku_unit.read',
  'master.product.read',
  'master.sku.read',
];

export function stockLookup(url: URL, ids: StockLookupIds): Promise<Response> | null {
  const data = ((): unknown => {
    switch (url.pathname) {
      case '/api/v1/me/contexts':
        return {
          warehouses: [
            { id: ids.warehouse, code: 'GDG', name: 'Gudang Utama' },
            { id: `${ids.warehouse.slice(0, -2)}99`, code: 'GDG-2', name: 'Gudang Dua' },
          ],
        };
      case '/api/v1/stock-locations':
        return [
          {
            id: ids.location,
            code: 'RAK',
            name: 'Rak Utama',
            location_type: 'WAREHOUSE',
            active: true,
            warehouse_id: ids.warehouse,
          },
          {
            id: `${ids.location.slice(0, -2)}98`,
            code: 'RSK',
            name: 'Tempat Rusak',
            location_type: 'DAMAGED',
            active: true,
            warehouse_id: ids.warehouse,
          },
        ];
      case '/api/v1/reason-codes':
        return [
          { id: ids.reason, module: 'INVENTORY', code: 'KOREKSI', name: 'Koreksi hitung stok' },
          { id: 'kas', module: 'cash.variance', code: 'KURANG', name: 'Uang kurang' },
        ];
      case '/api/v1/stock-balances':
        return [
          {
            sku_id: ids.sku,
            sku: 'SMN-50',
            product_name: 'Semen PC 50 kg',
            base_unit_name: 'Sak',
            stock_location_id: ids.location,
            location_name: 'Rak Utama',
            location_type: 'WAREHOUSE',
            warehouse_id: ids.warehouse,
            on_hand: '10.1250',
          },
        ];
      case `/api/v1/master/skus/${ids.sku}/units`:
        return {
          revisions: [
            {
              id: ids.skuUnit,
              unit_code: 'SAK',
              unit_name: 'Sak',
              conversion_to_base: '1.00000000',
              currently_effective: true,
            },
          ],
        };
      default:
        return undefined;
    }
  })();
  if (data === undefined) return null;
  return Promise.resolve(
    new Response(
      JSON.stringify({
        data,
        meta: {
          request_id: '78000000-0000-4000-8000-0000000000ff',
          server_time: '2026-09-27T08:00:00.000Z',
          next_cursor: null,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    ),
  );
}
