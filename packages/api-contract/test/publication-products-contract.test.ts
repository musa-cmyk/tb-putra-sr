import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Operation = {
  operationId: string;
  security: Array<{ bearerAuth: unknown[] }>;
  'x-required-permission': string;
  'x-idempotency-required': boolean;
  parameters: Array<{ name?: string; $ref?: string }>;
  responses: Record<string, unknown>;
};
type Contract = {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<
      string,
      { additionalProperties: boolean; required: string[]; properties: Record<string, unknown> }
    >;
  };
};
const contract = parse(
  readFileSync(resolve('packages/api-contract/openapi/v1/publication-products.yaml'), 'utf8'),
) as Contract;
describe('PUB-ADM-005..010, 019, 020: kontrak publikasi produk/SKU', () => {
  it('Delapan operasi protected sesuai izin dan perintah versioned/idempotent', () => {
    const operations = Object.values(contract.paths).flatMap((path) => Object.values(path));
    expect(operations.map((op) => op.operationId).sort()).toEqual([
      'PUB-ADM-005',
      'PUB-ADM-006',
      'PUB-ADM-007',
      'PUB-ADM-008',
      'PUB-ADM-009',
      'PUB-ADM-010',
      'PUB-ADM-019',
      'PUB-ADM-020',
    ]);
    for (const op of operations) {
      expect(op.security).toEqual([{ bearerAuth: [] }]);
      expect(op['x-required-permission']).toMatch(
        /^public\.(product|sku)\.(read|preview|publish)$/,
      );
      expect(op.parameters.some((p) => p.$ref?.endsWith('/CompanyId'))).toBe(true);
      const mutation = !['PUB-ADM-005', 'PUB-ADM-006', 'PUB-ADM-019'].includes(op.operationId);
      expect(op['x-idempotency-required']).toBe(mutation);
      if (mutation) {
        expect(op.parameters.some((p) => p.$ref?.endsWith('/IdempotencyKey'))).toBe(true);
        // The bulk command (020) names no version: it locks and reads every product itself.
        expect(op.parameters.some((p) => p.$ref?.endsWith('/IfMatch'))).toBe(
          op.operationId !== 'PUB-ADM-020',
        );
      }
      for (const status of ['200', '401', '403', '404', '409', '422'])
        expect(op.responses[status]).toBeDefined();
    }
  });
  it('Pratinjau closed whitelist tanpa identitas tenant, harga minimum atau saldo stok', () => {
    const preview = contract.components.schemas.ProductPublicationPreview!;
    expect(preview.additionalProperties).toBe(false);
    expect(preview.required).toContain('preview');
    expect(preview.properties.preview).toEqual({ type: 'boolean', const: true });
    for (const field of ['company_id', 'id', 'minimum_price', 'stock_qty'])
      expect(preview.properties).not.toHaveProperty(field);
    const candidate = contract.components.schemas.ProductPublicationCandidate!;
    expect(candidate.additionalProperties).toBe(false);
    expect(Object.keys(candidate.properties)).not.toContain('public_enabled');
  });
});
