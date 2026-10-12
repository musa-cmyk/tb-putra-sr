import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
const doc = parse(readFileSync('packages/api-contract/openapi/v1/sales-read.yaml', 'utf8')) as {
  paths: Record<
    string,
    { get: { operationId: string; security: unknown[]; 'x-required-permission': string } }
  >;
  components: { schemas: Record<string, { properties: Record<string, unknown> }> };
};
describe('SAL-01/03 kontrak fondasi baca', () => {
  it('hanya dua GET terlindungi tanpa writer yang belum sah', () => {
    expect(Object.keys(doc.paths)).toHaveLength(2);
    for (const path of Object.values(doc.paths)) {
      expect(Object.keys(path)).toEqual(['get']);
      expect(path.get.security).toEqual([{ bearerAuth: [] }]);
      expect(path.get['x-required-permission']).toBe('sales.order.read');
    }
    expect(Object.values(doc.paths).map((path) => path.get.operationId)).toEqual([
      'SAL-01',
      'SAL-03',
    ]);
  });
  it('minimum dan cost bukan field respons Sales', () => {
    for (const name of ['SalesReadLine', 'SalesReadSummary', 'SalesReadDetail'])
      for (const field of [
        'minimum_price_snapshot',
        'cost_snapshot',
        'identity_number',
        'tax_number',
      ])
        expect(doc.components.schemas[name]!.properties[field]).toBeUndefined();
  });
});
