import { apiRequest } from '../lib/api';
import { listStockBalances, type InventoryContext, type StockBalance } from './inventory-api';

// STOCK-NAME-01: read-only lookups that turn the technical IDs of the stock documents into names.
// Only existing endpoints are used; the server still validates every reference on save.

export interface PlaceOption {
  id: string;
  code: string;
  name: string;
}
export interface LocationOption extends PlaceOption {
  warehouseId: string;
}
export interface UnitOption extends PlaceOption {
  perBase: string;
}
export interface StockItem {
  skuId: string;
  sku: string;
  name: string;
  unit: string;
  /** Rack that already holds a balance; null for goods that never had stock in the warehouse. */
  locationId: string | null;
  locationName: string | null;
  onHand: string | null;
}

/** Upper bound of pages read for one lookup, so a wrong cursor can never loop forever. */
const maxPages = 30;

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

function rowsOf(data: unknown): Array<Record<string, unknown>> {
  return Array.isArray(data)
    ? data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
    : [];
}

async function readAll(
  context: InventoryContext,
  path: string,
  params: Record<string, string>,
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const query = new URLSearchParams({ ...params, ...(cursor ? { cursor } : {}) });
    const result = await apiRequest<unknown>(`${path}?${query}`, context);
    rows.push(...rowsOf(result.data));
    const next = result.meta.next_cursor;
    if (!next || seen.has(next)) break;
    seen.add(next);
    cursor = next;
  }
  return rows;
}

export async function readWarehouses(context: InventoryContext): Promise<PlaceOption[]> {
  const result = await apiRequest<{ warehouses?: unknown }>('/api/v1/me/contexts', context);
  return rowsOf(result.data?.warehouses).flatMap(({ id, code, name }) =>
    isText(id) && isText(name) ? [{ id, code: isText(code) ? code : '', name }] : [],
  );
}

/** Racks inside a warehouse. In-transit, quarantine and damaged places are not counted or moved. */
export async function readLocations(context: InventoryContext): Promise<LocationOption[]> {
  const rows = await readAll(context, '/api/v1/stock-locations', { limit: '100' });
  return rows.flatMap((row) =>
    isText(row.id) &&
    isText(row.name) &&
    isText(row.warehouse_id) &&
    row.location_type === 'WAREHOUSE' &&
    row.active === true
      ? [
          {
            id: row.id,
            code: isText(row.code) ? row.code : '',
            name: row.name,
            warehouseId: row.warehouse_id,
          },
        ]
      : [],
  );
}

/** Active stock reasons (module INVENTORY), the same set the server accepts on a stock document. */
export async function readStockReasons(context: InventoryContext): Promise<PlaceOption[]> {
  const rows = await readAll(context, '/api/v1/reason-codes', { limit: '100', active: 'true' });
  return rows.flatMap((row) =>
    isText(row.id) &&
    isText(row.name) &&
    isText(row.module) &&
    row.module.toUpperCase() === 'INVENTORY'
      ? [{ id: row.id, code: isText(row.code) ? row.code : '', name: row.name }]
      : [],
  );
}

export async function readUnits(context: InventoryContext, skuId: string): Promise<UnitOption[]> {
  const result = await apiRequest<{ revisions?: unknown }>(
    `/api/v1/master/skus/${encodeURIComponent(skuId)}/units`,
    context,
  );
  return rowsOf(result.data?.revisions).flatMap((row) =>
    isText(row.id) && isText(row.unit_name) && row.currently_effective === true
      ? [
          {
            id: row.id,
            code: isText(row.unit_code) ? row.unit_code : '',
            name: row.unit_name,
            perBase: isText(row.conversion_to_base) ? row.conversion_to_base : '',
          },
        ]
      : [],
  );
}

function itemOf(row: StockBalance): StockItem {
  return {
    skuId: row.sku_id,
    sku: row.sku,
    name: row.product_name,
    unit: row.base_unit_name,
    locationId: row.stock_location_id,
    locationName: row.location_name,
    onHand: row.on_hand,
  };
}

const usable = (row: StockBalance) => isText(row?.sku_id) && isText(row.product_name);

/** Goods that have a balance row on a rack of this warehouse, matching the typed words. */
export async function searchStock(
  context: InventoryContext,
  warehouseId: string,
  search: string,
): Promise<StockItem[]> {
  const page = await listStockBalances(context, {
    warehouseId,
    includeZero: true,
    pageSize: 50,
    ...(search ? { search } : {}),
  });
  return rowsOf(page.items)
    .map((row) => row as unknown as StockBalance)
    .filter((row) => usable(row) && row.location_type === 'WAREHOUSE')
    .map(itemOf);
}

/** Every balance row of a warehouse; `complete` is false when there are more than `limit` rows. */
export async function readWarehouseStock(
  context: InventoryContext,
  warehouseId: string,
  limit: number,
): Promise<{ items: StockItem[]; complete: boolean }> {
  const items: StockItem[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await listStockBalances(context, {
      warehouseId,
      includeZero: true,
      pageSize: 100,
      ...(cursor ? { cursor } : {}),
    });
    items.push(
      ...rowsOf(result.items)
        .map((row) => row as unknown as StockBalance)
        .filter((row) => usable(row) && row.location_type === 'WAREHOUSE')
        .map(itemOf),
    );
    if (items.length > limit) return { items: items.slice(0, limit), complete: false };
    if (!result.nextCursor || result.nextCursor === cursor) return { items, complete: true };
    cursor = result.nextCursor;
  }
  return { items, complete: false };
}

/** Product master search for goods that never had stock in the warehouse. */
export async function searchCatalogue(
  context: InventoryContext,
  search: string,
): Promise<StockItem[]> {
  const params = new URLSearchParams({ page_size: '10', active: 'true', search });
  const products = await apiRequest<unknown>(`/api/v1/master/products?${params}`, context);
  const groups = await Promise.all(
    rowsOf(products.data)
      .filter((row) => isText(row.id) && isText(row.name))
      .map(async (product) => {
        const skus = await apiRequest<unknown>(
          `/api/v1/master/products/${encodeURIComponent(String(product.id))}/skus?page_size=20&active=true`,
          context,
        );
        return rowsOf(skus.data).flatMap((sku) =>
          isText(sku.id) && isText(sku.sku)
            ? [
                {
                  skuId: sku.id,
                  sku: sku.sku,
                  name: String(product.name),
                  unit: '',
                  locationId: null,
                  locationName: null,
                  onHand: null,
                },
              ]
            : [],
        );
      }),
  );
  return groups.flat();
}

export interface ItemNames {
  items: Record<string, { sku: string; name: string; unit: string }>;
  locations: Record<string, string>;
}

/** Reads balances page by page until every wanted SKU has a name (or the pages run out). */
export async function readItemNames(
  context: InventoryContext,
  warehouseId: string,
  skuIds: string[],
): Promise<ItemNames> {
  const names: ItemNames = { items: {}, locations: {} };
  const missing = new Set(skuIds);
  let cursor: string | undefined;
  for (let page = 0; page < maxPages && missing.size > 0; page += 1) {
    const result = await listStockBalances(context, {
      warehouseId,
      includeZero: true,
      pageSize: 100,
      ...(missing.size === 1 ? { skuId: [...missing][0]! } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const rows = rowsOf(result.items).map((row) => row as unknown as StockBalance);
    for (const row of rows.filter(usable)) {
      names.items[row.sku_id] = {
        sku: row.sku,
        name: row.product_name,
        unit: row.base_unit_name,
      };
      names.locations[row.stock_location_id] = row.location_name;
    }
    const single = missing.size === 1;
    for (const id of Object.keys(names.items)) missing.delete(id);
    if (single || !result.nextCursor || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return names;
}
