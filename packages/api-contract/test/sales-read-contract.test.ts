import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
const doc = parse(readFileSync('packages/api-contract/openapi/v1/sales-read.yaml', 'utf8')) as {
  paths: Record<
    string,
    {
      get: { operationId: string; security: unknown[]; 'x-required-permission': string };
      post?: { $ref: string };
      patch?: { $ref: string };
    }
  >;
  components: { schemas: Record<string, { properties: Record<string, unknown> }> };
};
describe('SAL-01/03 kontrak fondasi baca', () => {
  it('dua GET tetap terlindungi dan hanya writer DEMO yang disetujui dirujuk', () => {
    expect(Object.keys(doc.paths)).toHaveLength(2);
    for (const path of Object.values(doc.paths)) {
      expect(path.get.security).toEqual([{ bearerAuth: [] }]);
      expect(path.get['x-required-permission']).toBe('sales.order.read');
    }
    expect(Object.keys(doc.paths['/api/v1/sales-orders']!).sort()).toEqual(['get', 'post']);
    expect(doc.paths['/api/v1/sales-orders']!.post).toEqual({
      $ref: './sales-draft.yaml#/paths/~1api~1v1~1sales-orders/post',
    });
    expect(Object.keys(doc.paths['/api/v1/sales-orders/{orderId}']!).sort()).toEqual([
      'get',
      'patch',
    ]);
    expect(doc.paths['/api/v1/sales-orders/{orderId}']!.patch).toEqual({
      $ref: './sales-draft.yaml#/paths/~1api~1v1~1sales-orders~1{orderId}/patch',
    });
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
