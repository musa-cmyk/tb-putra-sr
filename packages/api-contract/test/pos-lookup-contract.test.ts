import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
interface Schema {
  additionalProperties?: boolean;
  properties: Record<string, unknown>;
}
interface Document {
  paths: Record<
    string,
    {
      get: {
        security: unknown[];
        parameters: { name: string; in: string; required?: boolean }[];
        'x-required-authority': string;
      };
    }
  >;
  components: { schemas: Record<string, Schema> };
}
const doc = parse(
  readFileSync('packages/api-contract/openapi/v1/pos-lookup.yaml', 'utf8'),
) as Document;
describe('L024-LKP kontrak lookup kasir', () => {
  it('hanya satu GET berizin Sales dan empat header konteks wajib', () => {
    expect(Object.keys(doc.paths)).toEqual(['/api/v1/pos/items']);
    const path = doc.paths['/api/v1/pos/items']!;
    expect(Object.keys(path)).toEqual(['get']);
    expect(path.get.security).toEqual([{ bearerAuth: [] }]);
    expect(path.get['x-required-authority']).toBe(
      'sales.order.create OR (order_id AND sales.order.read AND sales.order.update)',
    );
    expect(
      path.get.parameters.filter((p) => p.in === 'header').map((p) => [p.name, p.required]),
    ).toEqual([
      ['X-Company-Id', true],
      ['X-Branch-Id', true],
      ['X-Warehouse-Id', true],
      ['X-Counter-Id', true],
    ]);
    expect(
      path.get.parameters
        .filter((p) => p.in === 'query')
        .map((p) => p.name)
        .sort(),
    ).toEqual(['barcode', 'cursor', 'order_id', 'page_size', 'search']);
  });
  it('respons tertutup tidak mengandung sumber harga privat atau cost', () => {
    const schema = doc.components.schemas.PosLookupOption!;
    expect(schema.additionalProperties).toBe(false);
    for (const field of [
      'minimum_price',
      'average_cost',
      'cost',
      'allowance',
      'approval',
      'price_list_id',
      'source',
    ])
      expect(schema.properties[field]).toBeUndefined();
    expect(schema.properties.reference_price).toEqual(
      expect.objectContaining({ type: ['string', 'null'] }),
    );
  });
});
