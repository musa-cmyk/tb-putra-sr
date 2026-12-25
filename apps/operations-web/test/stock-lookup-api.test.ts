import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readItemNames,
  readLocations,
  readWarehouseStock,
} from '../app/inventory/stock-lookup-api';
import { quantityDifference, typedQuantity } from '../app/inventory/stock-quantity';

const context = { accessToken: 'token', companyId: 'company' };
const row = (index: number) => ({
  sku_id: `sku-${index}`,
  sku: `KODE-${index}`,
  product_name: `Barang ${index}`,
  base_unit_name: 'Pcs',
  stock_location_id: 'rak',
  location_name: 'Rak Utama',
  location_type: 'WAREHOUSE',
  on_hand: '1.0000',
});

function answer(pages: (url: URL) => { data: unknown; next: string | null }) {
  const urls: URL[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://local.test');
    urls.push(url);
    const { data, next } = pages(url);
    return Promise.resolve(
      new Response(JSON.stringify({ data, meta: { request_id: 'r', next_cursor: next } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });
  return urls;
}

afterEach(() => vi.restoreAllMocks());

describe('STOCK-NAME-01 lookups', () => {
  it('reads further pages only until every wanted name is known', async () => {
    const urls = answer((url) =>
      url.searchParams.has('cursor')
        ? { data: [row(2)], next: 'c2' }
        : { data: [row(1)], next: 'c1' },
    );
    const names = await readItemNames(context, 'gudang', ['sku-1', 'sku-2']);
    expect(names.items['sku-2']).toEqual({ sku: 'KODE-2', name: 'Barang 2', unit: 'Pcs' });
    expect(names.locations.rak).toBe('Rak Utama');
    expect(urls).toHaveLength(2);
  });

  it('stops at the document limit and says the list is not complete', async () => {
    answer(() => ({ data: [row(1), row(2), row(3)], next: null }));
    const result = await readWarehouseStock(context, 'gudang', 2);
    expect(result.items).toHaveLength(2);
    expect(result.complete).toBe(false);
  });

  it('does not loop on a repeated cursor and ignores broken rows', async () => {
    const urls = answer(() => ({ data: [null, { id: 'x' }], next: 'same' }));
    await expect(readLocations(context)).resolves.toEqual([]);
    expect(urls).toHaveLength(2);
  });
});

describe('stock quantities', () => {
  it('accepts a decimal comma and leaves everything else to validation', () => {
    expect(typedQuantity(' 2,5 ')).toBe('2.5');
    expect(typedQuantity('-2,5')).toBe('-2.5');
    expect(typedQuantity('1.000,5')).toBe('1.000,5');
  });

  it('subtracts exactly, without floating point', () => {
    expect(quantityDifference('12.5', '10.1250')).toBe('2.3750');
    expect(quantityDifference('0', '0.0001')).toBe('-0.0001');
    expect(quantityDifference('90071992547409931', '1')).toBe('90071992547409930.0000');
    expect(quantityDifference('', '1')).toBeNull();
  });
});
