import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  stockCommand,
  makeStockSnapshot,
  checkedStockSnapshot,
  STOCK_REPORT,
  type StockSource,
  STOCK_MAX_BYTES,
} from '../../src/modules/stock-demo-report/stock-report.schemas.js';
const source = (): StockSource => {
  const location = randomUUID();
  return {
    definition_version: 1,
    metric_version: 1,
    date_basis: 'posting',
    data_as_of: '2026-10-14T00:00:00.000Z',
    generated_at: '2026-10-14T00:00:01.000Z',
    requested_by: randomUUID(),
    filters: { definition_version: 1, include_zero: false, anomaly_only: false },
    source_locations: [{ id: location, branch_id: randomUUID(), warehouse_id: randomUUID() }],
    rows: [
      {
        sku_id: randomUUID(),
        sku: 'S-DEMO',
        product_code: 'P-DEMO',
        product_name: '=formula,"nama"\nlanjut',
        base_unit_code: 'PCS',
        stock_location_id: location,
        location_code: 'LOC',
        location_type: 'SELLABLE',
        branch_code: 'B',
        warehouse_code: 'W',
        on_hand: '-1.2500',
        reserved: '0.5000',
        available: '-1.7500',
        negative_stock_anomaly: true,
        version_no: 1,
        last_ledger_id: null,
        updated_at: '2026-10-14T00:00:00.000Z',
      },
    ],
  };
};
describe('RPT-STK-AC-001/006/010/014/015/017 pure', () => {
  it('strict whitelist dan default INV-01, code/format/version ditolak', () => {
    const valid = {
      report_code: STOCK_REPORT,
      format: 'CSV',
      parameters_json: { definition_version: 1, q: ' x ' },
    };
    expect(stockCommand.parse(valid).parameters_json).toMatchObject({
      q: 'x',
      include_zero: false,
      anomaly_only: false,
    });
    for (const key of [
      'company_id',
      'cursor',
      'page_size',
      'as_of',
      'CLEAN',
      'file_path',
      'output',
      'policy',
    ])
      expect(() =>
        stockCommand.parse({ ...valid, parameters_json: { ...valid.parameters_json, [key]: 'x' } }),
      ).toThrow();
    for (const change of [
      { report_code: 'OTHER' },
      { format: 'PDF' },
      { parameters_json: { definition_version: 2 } },
    ])
      expect(() => stockCommand.parse({ ...valid, ...change })).toThrow();
  });
  it('metadata selalu ada, snapshot/bytes deterministik dan decimal negatif tidak menjadi teks formula', () => {
    const input = source(),
      s = makeStockSnapshot(input),
      csv = Buffer.from(s.csv_base64, 'base64').toString();
    expect(csv).toContain('"METADATA"');
    expect(csv).toContain('"\'=formula,""nama""\nlanjut"');
    expect(csv).toContain('"-1.2500"');
    expect(csv).not.toContain("'-1.2500");
    expect(makeStockSnapshot(input)).toEqual(s);
    expect(checkedStockSnapshot(s)).toEqual(s);
    expect(makeStockSnapshot({ ...input, rows: [] }).row_count).toBe(0);
  });
  it('inconsistent decimal/anomaly, duplicate keys, forged snapshot dan row cap gagal', () => {
    const input = source(),
      s = makeStockSnapshot(input);
    for (const change of [
      { available: '0.0000' },
      { on_hand: '1.2' },
      { negative_stock_anomaly: false },
    ])
      expect(() =>
        makeStockSnapshot({ ...input, rows: [{ ...input.rows[0]!, ...change }] }),
      ).toThrow();
    expect(() => makeStockSnapshot({ ...input, rows: [input.rows[0]!, input.rows[0]!] })).toThrow();
    expect(() => checkedStockSnapshot({ ...s, row_count: 0 })).toThrow();
    expect(() => checkedStockSnapshot({ ...s, csv_base64: 'YWJj' })).toThrow();
    const rows = Array.from({ length: 100 }, () => ({ ...input.rows[0]!, sku_id: randomUUID() }));
    expect(makeStockSnapshot({ ...input, rows }).row_count).toBe(100);
    expect(() =>
      makeStockSnapshot({ ...input, rows: [...rows, { ...input.rows[0]!, sku_id: randomUUID() }] }),
    ).toThrow();
  });
  it('byte cap tepat seluruh UTF-8 output; satu byte lebih ditolak', () => {
    const input = source();
    input.rows[0]!.product_name = '';
    const base = makeStockSnapshot(input).byte_size;
    input.rows[0]!.product_name = 'x'.repeat(STOCK_MAX_BYTES - base);
    expect(makeStockSnapshot(input).byte_size).toBe(STOCK_MAX_BYTES);
    input.rows[0]!.product_name += 'x';
    expect(() => makeStockSnapshot(input)).toThrow();
  });
});
