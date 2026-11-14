import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  sitePublication,
  siteApprovalRequest,
} from '../../../apps/api/src/modules/public-catalog/publication.schemas.js';

type Operation = {
  operationId: string;
  security: Array<{ bearerAuth: unknown[] }>;
  parameters: Array<{ $ref?: string }>;
  'x-required-permission': string;
  'x-idempotency-required': boolean;
  responses: Record<string, { headers?: Record<string, { schema: { const: string } }> }>;
};
type Schema = {
  additionalProperties: boolean;
  required: string[];
  properties: Record<string, Schema>;
};
const document = parse(
  readFileSync(resolve('packages/api-contract/openapi/v1/publication-site.yaml'), 'utf8'),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

describe('PUB-ADM-001..002 / TECH-AC-PUB-005: kontrak situs', () => {
  it('dua operasi terlindungi, company scope, preview no-store dan tanpa command persistence', () => {
    const operations = Object.values(document.paths).flatMap((path) => Object.values(path));
    expect(operations.map((operation) => operation.operationId)).toEqual([
      'PUB-ADM-001',
      'PUB-ADM-002',
      'PUB-ADM-003',
      'PUB-ADM-004',
      'PUB-APR-001',
    ]);
    for (const operation of operations) {
      expect(operation.security).toEqual([{ bearerAuth: [] }]);
      expect(operation['x-required-permission']).toMatch(/^public\.site\.(read|preview|publish)$/);
      expect(operation.parameters.some((parameter) => parameter.$ref?.endsWith('/CompanyId'))).toBe(
        true,
      );
      const command = ['PUB-ADM-003', 'PUB-ADM-004', 'PUB-APR-001'].includes(operation.operationId);
      expect(operation['x-idempotency-required']).toBe(command);
      if (command)
        expect(
          operation.parameters.some((parameter) => parameter.$ref?.endsWith('/IdempotencyKey')),
        ).toBe(true);
      expect(
        operation.responses[operation.operationId === 'PUB-APR-001' ? '201' : '200']?.headers?.[
          'Cache-Control'
        ]?.schema.const,
      ).toBe('no-store');
    }
  });
  it('PUB-APR-001 candidate distinct par action dan tidak menerima hash/maker/flag aktivasi client', () => {
    const versions = Object.fromEntries(
      Object.keys(siteApprovalRequest.options[0].shape.expected_setting_versions.shape).map(
        (key) => [key, 1],
      ),
    );
    const base = {
      action: 'PUBLISH',
      expected_version: 1,
      expected_setting_versions: versions,
      candidate: { profile: { name: 'Contoh' }, hero: {}, contact: {}, price_policy: {} },
    };
    expect(siteApprovalRequest.safeParse(base).success).toBe(true);
    for (const key of ['baseline_sha256', 'maker_user_id', 'approved', 'subject_id'])
      expect(siteApprovalRequest.safeParse({ ...base, [key]: 'palsu' }).success).toBe(false);
    expect(siteApprovalRequest.safeParse({ ...base, action: 'UNPUBLISH' }).success).toBe(false);
    const unpublish = {
      expected_version: base.expected_version,
      expected_setting_versions: base.expected_setting_versions,
    };
    expect(siteApprovalRequest.safeParse({ ...unpublish, action: 'UNPUBLISH' }).success).toBe(true);
  });
  it('candidate tertutup dan preview memakai whitelist anonim', () => {
    const candidate = document.components.schemas.SitePublicationCandidate!;
    expect(candidate.additionalProperties).toBe(false);
    expect(Object.keys(candidate.properties)).toEqual(Object.keys(sitePublication.shape));
    const preview = document.components.schemas.SitePublicationPreview!;
    expect(preview.additionalProperties).toBe(false);
    expect(preview.required).toContain('preview');
    for (const field of [
      'company_id',
      'hostname_summary',
      'settings',
      'version_no',
      'minimum_price',
    ])
      expect(preview.properties).not.toHaveProperty(field);
  });
  it('required komponen opsional konsisten dengan validator ketika komponennya dikirim', () => {
    const candidate = document.components.schemas.SitePublicationCandidate!;
    expect(candidate.properties.availability_policy?.required).toEqual(['mode']);
    expect(candidate.properties.featured_policy?.required).toEqual(['mode', 'product_ids']);
    expect(candidate.properties.analytics?.required).toEqual(['enabled']);
    const base = { profile: { name: 'Contoh' }, hero: {}, contact: {}, price_policy: {} };
    expect(sitePublication.safeParse(base).success).toBe(true);
    for (const key of ['availability_policy', 'featured_policy', 'analytics'])
      expect(sitePublication.safeParse({ ...base, [key]: {} }).success).toBe(false);
  });
});
