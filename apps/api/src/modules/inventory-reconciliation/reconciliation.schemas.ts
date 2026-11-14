import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../common/contracts.js';

export const RUN_TYPE = 'INVENTORY_ON_HAND_V1';
export const REPORT_CODE = 'INVENTORY_RECONCILIATION_V1';
export const MAX_PAIRS = 100;
export const MAX_CSV_BYTES = 1_048_576;
const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
const decimal = z.string().regex(/^-?(?:0|[1-9]\d{0,14})\.\d{4}$/);
export const runScope = z
  .object({ warehouse_id: uuid, location_id: uuid.optional(), sku_id: uuid.optional() })
  .strict();
export const runCommand = z.object({ run_type: z.literal(RUN_TYPE), scope: runScope }).strict();
export type RunScope = z.infer<typeof runScope>;
export const captureRow = z
  .object({
    sku_id: uuid,
    stock_location_id: uuid,
    base_unit_id: uuid,
    ledger_entries: z.number().int().min(0),
    ledger_on_hand: decimal.nullable(),
    cache_on_hand: decimal.nullable(),
  })
  .strict();
const capture = z
  .object({
    company_id: uuid,
    branch_id: uuid,
    warehouse_id: uuid,
    captured_at: z.string().datetime(),
    rows: z.array(captureRow).max(MAX_PAIRS),
    control: z
      .object({
        pair_count: z.number().int().min(0),
        ledger_entries: z.number().int().min(0),
        cache_rows: z.number().int().min(0),
      })
      .strict(),
  })
  .strict();
export type Capture = z.infer<typeof capture>;
const finding = captureRow
  .extend({
    expected_on_hand: decimal,
    delta: z
      .string()
      .regex(/^-?(?:0|[1-9]\d{0,15})\.\d{4}$/)
      .nullable(),
    outcome: z.enum(['MATCH', 'MISMATCH', 'MISSING_CACHE']),
  })
  .strict();
const result = z
  .object({
    definition_version: z.literal(1),
    metric_version: z.literal(1),
    company_id: uuid,
    branch_id: uuid,
    warehouse_id: uuid,
    run_id: uuid,
    requested_by: uuid,
    captured_at: z.string().datetime(),
    scope: runScope,
    row_count: z.number().int().min(0).max(MAX_PAIRS),
    mismatch_count: z.number().int().min(0).max(MAX_PAIRS),
    source: capture,
    rows: z.array(finding).max(MAX_PAIRS),
    source_hash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type ReconciliationResult = z.infer<typeof result>;
export const digest = (bytes: string | Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
export function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const record = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stable(record[k]))
      .join(',') +
    '}'
  );
}
function scaled(raw: string): bigint {
  decimal.parse(raw);
  return BigInt(raw.replace('.', ''));
}
function quantity(value: bigint) {
  const negative = value < 0n,
    s = (negative ? -value : value).toString().padStart(5, '0');
  return (negative ? '-' : '') + s.slice(0, -4) + '.' + s.slice(-4);
}
function unknown(): never {
  throw new AppError(
    409,
    'SOURCE_INCOMPLETE',
    'Sumber rekonsiliasi belum lengkap atau tidak konsisten',
  );
}
export function reconcile(
  raw: unknown,
  binding: {
    companyId: string;
    runId: string;
    requestedBy: string;
    branchId: string;
    scope: RunScope;
  },
): ReconciliationResult {
  const source = capture.parse(raw),
    scope = runScope.parse(binding.scope);
  if (
    source.company_id !== uuid.parse(binding.companyId) ||
    source.warehouse_id !== scope.warehouse_id ||
    source.branch_id !== uuid.parse(binding.branchId)
  )
    unknown();
  const seen = new Set<string>(),
    units = new Map<string, string>();
  let ledgerCount = 0,
    cacheCount = 0;
  const rows = source.rows
    .map((row) => {
      const key = row.sku_id + ':' + row.stock_location_id;
      if (
        seen.has(key) ||
        (scope.sku_id && row.sku_id !== scope.sku_id) ||
        (scope.location_id && row.stock_location_id !== scope.location_id)
      )
        unknown();
      seen.add(key);
      if (units.has(row.sku_id) && units.get(row.sku_id) !== row.base_unit_id) unknown();
      units.set(row.sku_id, row.base_unit_id);
      if (
        (row.ledger_entries === 0) !== (row.ledger_on_hand === null) ||
        (row.ledger_on_hand === null && row.cache_on_hand === null)
      )
        unknown();
      ledgerCount += row.ledger_entries;
      if (row.cache_on_hand !== null) cacheCount++;
      // Zero is only the identity of a fully enumerated, known-empty ledger group.
      const expected = row.ledger_on_hand === null ? 0n : scaled(row.ledger_on_hand);
      const delta = row.cache_on_hand === null ? null : scaled(row.cache_on_hand) - expected;
      return {
        ...row,
        expected_on_hand: quantity(expected),
        delta: delta === null ? null : quantity(delta),
        outcome:
          row.cache_on_hand === null
            ? ('MISSING_CACHE' as const)
            : delta === 0n
              ? ('MATCH' as const)
              : ('MISMATCH' as const),
      };
    })
    .sort(
      (a, b) =>
        a.sku_id.localeCompare(b.sku_id) || a.stock_location_id.localeCompare(b.stock_location_id),
    );
  if (
    source.control.pair_count !== rows.length ||
    source.control.ledger_entries !== ledgerCount ||
    source.control.cache_rows !== cacheCount
  )
    unknown();
  return result.parse({
    definition_version: 1,
    metric_version: 1,
    company_id: source.company_id,
    branch_id: source.branch_id,
    warehouse_id: source.warehouse_id,
    run_id: binding.runId,
    requested_by: binding.requestedBy,
    captured_at: source.captured_at,
    scope,
    row_count: rows.length,
    mismatch_count: rows.filter((r) => r.outcome !== 'MATCH').length,
    source,
    rows,
    source_hash: digest(stable(source)),
  });
}
export function checkedResult(raw: unknown): ReconciliationResult {
  const parsed = result.parse(raw);
  const expected = reconcile(parsed.source, {
    companyId: parsed.company_id,
    runId: parsed.run_id,
    requestedBy: parsed.requested_by,
    branchId: parsed.branch_id,
    scope: parsed.scope,
  });
  if (stable(expected) !== stable(parsed))
    throw new AppError(409, 'STATE_CONFLICT', 'Snapshot rekonsiliasi berubah');
  return parsed;
}
export const CSV_HEADER = [
  'record_type',
  'report_code',
  'definition_version',
  'metric_version',
  'run_id',
  'requested_by',
  'data_as_of',
  'generated_at',
  'branch_id',
  'warehouse_id',
  'filters_json',
  'row_count',
  'mismatch_count',
  'sku_id',
  'stock_location_id',
  'base_unit_id',
  'ledger_entries',
  'ledger_present',
  'cache_present',
  'expected_on_hand',
  'actual_on_hand',
  'delta',
  'outcome',
] as const;
export function privateCsv(raw: unknown, generatedAt: string): Buffer {
  const r = checkedResult(raw);
  z.string().datetime().parse(generatedAt);
  const cell = (s: string, numeric = false) =>
    '"' + ((!numeric && /^[\s]*[=+\-@]/.test(s) ? "'" : '') + s).replaceAll('"', '""') + '"';
  const meta: Record<string, string> = {
    record_type: 'METADATA',
    report_code: REPORT_CODE,
    definition_version: '1',
    metric_version: '1',
    run_id: r.run_id,
    requested_by: r.requested_by,
    data_as_of: r.captured_at,
    generated_at: generatedAt,
    branch_id: r.branch_id,
    warehouse_id: r.warehouse_id,
    filters_json: stable(r.scope),
    row_count: String(r.row_count),
    mismatch_count: String(r.mismatch_count),
  };
  const lines = [
    CSV_HEADER.map((s) => cell(s)).join(','),
    CSV_HEADER.map((k) => cell(meta[k] ?? '')).join(','),
  ];
  for (const row of r.rows) {
    const fields: Record<string, string> = {
      record_type: 'DATA',
      sku_id: row.sku_id,
      stock_location_id: row.stock_location_id,
      base_unit_id: row.base_unit_id,
      ledger_entries: String(row.ledger_entries),
      ledger_present: String(row.ledger_on_hand !== null),
      cache_present: String(row.cache_on_hand !== null),
      expected_on_hand: row.expected_on_hand,
      actual_on_hand: row.cache_on_hand ?? '',
      delta: row.delta ?? '',
      outcome: row.outcome,
    };
    lines.push(
      CSV_HEADER.map((k) =>
        cell(fields[k] ?? '', ['expected_on_hand', 'actual_on_hand', 'delta'].includes(k)),
      ).join(','),
    );
  }
  const bytes = Buffer.from(lines.join('\r\n') + '\r\n', 'utf8');
  if (bytes.length > MAX_CSV_BYTES)
    throw new AppError(409, 'RESULT_LIMIT_EXCEEDED', 'Hasil CSV melebihi batas');
  return bytes;
}
