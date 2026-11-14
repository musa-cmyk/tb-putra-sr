import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { digest, stableJson } from '../migration-demo/migration.schemas.js';

export const STOCK_REPORT = 'INVENTORY_STOCK_QUANTITY_V1';
export const STOCK_MAX_BYTES = 1_048_576;
const uuid = z.string().uuid();
const bool = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');
export const stockFilters = z
  .object({
    definition_version: z.literal(1),
    q: z.string().trim().min(1).max(160).optional(),
    branch_id: uuid.optional(),
    warehouse_id: uuid.optional(),
    location_id: uuid.optional(),
    sku_id: uuid.optional(),
    include_zero: bool.default(false),
    anomaly_only: bool.default(false),
  })
  .strict();
export const stockCommand = z
  .object({
    report_code: z.literal(STOCK_REPORT),
    format: z.literal('CSV'),
    parameters_json: stockFilters,
  })
  .strict();
export type StockFilters = z.infer<typeof stockFilters>;
const decimal = z.string().regex(/^-?(?:0|[1-9]\d{0,14})\.\d{4}$/);
export const stockLocation = z
  .object({ id: uuid, branch_id: uuid.nullable(), warehouse_id: uuid.nullable() })
  .strict();
export const stockRow = z
  .object({
    sku_id: uuid,
    sku: z.string(),
    product_code: z.string(),
    product_name: z.string(),
    base_unit_code: z.string(),
    stock_location_id: uuid,
    location_code: z.string(),
    location_type: z.string(),
    branch_code: z.string().nullable(),
    warehouse_code: z.string().nullable(),
    on_hand: decimal,
    reserved: decimal,
    available: decimal,
    negative_stock_anomaly: z.boolean(),
    version_no: z.number().int().positive(),
    last_ledger_id: uuid.nullable(),
    updated_at: z.string().datetime(),
  })
  .strict();
export type StockRow = z.infer<typeof stockRow>;
export const stockSource = z
  .object({
    definition_version: z.literal(1),
    metric_version: z.literal(1),
    date_basis: z.literal('posting'),
    data_as_of: z.string().datetime(),
    generated_at: z.string().datetime(),
    requested_by: uuid,
    filters: stockFilters,
    source_locations: z.array(stockLocation),
    rows: z.array(stockRow).max(100),
  })
  .strict();
export type StockSource = z.infer<typeof stockSource>;
export const stockSnapshot = stockSource
  .extend({
    row_count: z.number().int().min(0).max(100),
    byte_size: z.number().int().min(1).max(STOCK_MAX_BYTES),
    csv_base64: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    source_hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type StockSnapshot = z.infer<typeof stockSnapshot>;
export const STOCK_HEADER = [
  'record_type',
  'report_code',
  'metric_version',
  'date_basis',
  'data_as_of',
  'generated_at',
  'requested_by',
  'branch_scope',
  'filters_json',
  'freshness_status',
  'row_count',
  'sku_id',
  'sku',
  'product_code',
  'product_name',
  'base_unit_code',
  'stock_location_id',
  'location_code',
  'location_type',
  'branch_code',
  'warehouse_code',
  'on_hand',
  'reserved',
  'available',
  'negative_stock_anomaly',
] as const;
function cell(value: string, trustedDecimal = false) {
  const safe = !trustedDecimal && /^[\s]*[=+\-@]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
export function scaled(value: string) {
  decimal.parse(value);
  const negative = value.startsWith('-');
  return BigInt(value.replace('-', '').replace('.', '')) * (negative ? -1n : 1n);
}
export function makeStockSnapshot(raw: StockSource): StockSnapshot {
  const source = stockSource.parse(raw);
  const seen = new Set<string>();
  for (const row of source.rows) {
    const key = row.sku_id + ':' + row.stock_location_id;
    if (
      seen.has(key) ||
      scaled(row.available) !== scaled(row.on_hand) - scaled(row.reserved) ||
      row.negative_stock_anomaly !== (scaled(row.on_hand) < 0n || scaled(row.available) < 0n) ||
      !source.source_locations.some((l) => l.id === row.stock_location_id)
    )
      throw new AppError(409, 'STATE_CONFLICT', 'Sumber stok tidak konsisten');
    seen.add(key);
  }
  const branches = [
    ...new Set(source.source_locations.map((l) => l.branch_id).filter(Boolean)),
  ].sort();
  const metadata: Record<string, string> = {
    record_type: 'METADATA',
    report_code: STOCK_REPORT,
    metric_version: '1',
    date_basis: 'posting',
    data_as_of: source.data_as_of,
    generated_at: source.generated_at,
    requested_by: source.requested_by,
    branch_scope: JSON.stringify(branches),
    filters_json: stableJson(source.filters),
    freshness_status: 'SNAPSHOT',
    row_count: String(source.rows.length),
  };
  const records = [
    STOCK_HEADER.map((v) => cell(v)).join(','),
    STOCK_HEADER.map((k) => cell(metadata[k] ?? '')).join(','),
  ];
  for (const row of source.rows) {
    const data: Record<string, string> = {
      record_type: 'DATA',
      sku_id: row.sku_id,
      sku: row.sku,
      product_code: row.product_code,
      product_name: row.product_name,
      base_unit_code: row.base_unit_code,
      stock_location_id: row.stock_location_id,
      location_code: row.location_code,
      location_type: row.location_type,
      branch_code: row.branch_code ?? '',
      warehouse_code: row.warehouse_code ?? '',
      on_hand: row.on_hand,
      reserved: row.reserved,
      available: row.available,
      negative_stock_anomaly: String(row.negative_stock_anomaly),
    };
    records.push(
      STOCK_HEADER.map((k) =>
        cell(data[k] ?? '', ['on_hand', 'reserved', 'available'].includes(k)),
      ).join(','),
    );
  }
  const bytes = Buffer.from(records.join('\r\n') + '\r\n', 'utf8');
  if (bytes.length > STOCK_MAX_BYTES)
    throw new AppError(409, 'STATE_CONFLICT', 'CSV melampaui batas 1 MiB');
  return {
    ...source,
    row_count: source.rows.length,
    byte_size: bytes.length,
    csv_base64: bytes.toString('base64'),
    sha256: digest(bytes),
    source_hash: digest(stableJson(source)),
  };
}
export function checkedStockSnapshot(raw: unknown) {
  const snapshot = stockSnapshot.parse(raw);
  const expected = makeStockSnapshot(
    stockSource.parse(
      Object.fromEntries(
        Object.entries(snapshot).filter(
          ([k]) => !['row_count', 'byte_size', 'csv_base64', 'sha256', 'source_hash'].includes(k),
        ),
      ),
    ),
  );
  if (stableJson(snapshot) !== stableJson(expected))
    throw new AppError(409, 'STATE_CONFLICT', 'Snapshot laporan berubah');
  return snapshot;
}
