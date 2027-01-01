import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, it, expect } from 'vitest';
type Operation = {
  operationId: string;
  security: Array<{ bearerAuth: unknown[] }>;
  'x-required-permission': string;
  'x-idempotency-required': boolean;
  parameters: Array<{ $ref?: string }>;
};
type Contract = {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<
      string,
      { additionalProperties: boolean; properties: Record<string, unknown>; required: string[] }
    >;
  };
};
const doc = parse(
  readFileSync(resolve('packages/api-contract/openapi/v1/publication-branches.yaml'), 'utf8'),
) as Contract;
describe('PUB-ADM-011..014: kontrak cabang', () => {
  it('Empat endpoint protected dengan izin, scope, versi dan idempotency', () => {
    const ops = Object.values(doc.paths).flatMap((path) => Object.values(path));
    expect(ops.map((op) => op.operationId)).toEqual([
      'PUB-ADM-011',
      'PUB-ADM-012',
      'PUB-ADM-013',
      'PUB-ADM-014',
    ]);
    for (const op of ops) {
      expect(op.security).toEqual([{ bearerAuth: [] }]);
      expect(op['x-required-permission']).toMatch(/^public\.branch\.(read|preview|publish)$/);
      expect(op.parameters.some((p) => p.$ref?.endsWith('/CompanyId'))).toBe(true);
      const mutation = ['PUB-ADM-013', 'PUB-ADM-014'].includes(op.operationId);
      expect(op['x-idempotency-required']).toBe(mutation);
      if (mutation) {
        expect(op.parameters.some((p) => p.$ref?.endsWith('/IfMatch'))).toBe(true);
        expect(op.parameters.some((p) => p.$ref?.endsWith('/IdempotencyKey'))).toBe(true);
      }
    }
  });
  it('Candidate tertutup; preview hanya whitelist publik dan penanda preview', () => {
    const candidate = doc.components.schemas.BranchPublicationCandidate!,
      preview = doc.components.schemas.BranchPublicationPreview!;
    expect(candidate.additionalProperties).toBe(false);
    expect(Object.keys(candidate.properties)).toEqual([
      'public_whatsapp',
      'public_map_url',
      'business_hours_json',
      'address',
    ]);
    expect(preview.additionalProperties).toBe(false);
    expect(preview.required).toContain('preview');
    for (const field of ['company_id', 'id', 'address_json', 'version_no', 'tax_registration_no'])
      expect(preview.properties).not.toHaveProperty(field);
  });
});
