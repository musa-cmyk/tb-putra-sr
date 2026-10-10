import { readFile } from 'node:fs/promises';
import YAML from 'yaml';
import { it, expect } from 'vitest';
const path = new URL('../openapi/v1/openapi.yaml', import.meta.url);
interface Operation {
  'x-required-permission'?: string;
  'x-idempotency-required'?: boolean;
  parameters?: Array<{ $ref?: string }>;
  responses?: Record<string, { headers?: Record<string, unknown> }>;
}
interface Schema {
  additionalProperties?: boolean;
  properties?: Record<string, { enum?: unknown[] }>;
  anyOf?: Array<{ required?: string[] }>;
}
async function contract() {
  return YAML.parse(await readFile(path, 'utf8')) as {
    paths: Record<string, Record<string, Operation>>;
    components: { schemas: Record<string, Schema> };
  };
}
it('Batch 1A.1 short canonical routes declare precise permission/company/OCC/idempotency; no deferred commands', async () => {
  const doc = await contract();
  for (const [resource, prefix] of [
    ['customers', 'master.customer'],
    ['customer-types', 'master.customer_type'],
  ] as const) {
    for (const [route, methods] of [
      [`/api/v1/${resource}`, ['get', 'post']],
      [`/api/v1/${resource}/{id}`, ['get', 'patch']],
    ] as const) {
      expect(Object.keys(doc.paths[route]!).sort()).toEqual([...methods].sort());
      for (const method of methods) {
        const op = doc.paths[route]![method]!;
        expect(op['x-required-permission']).toBe(
          `${prefix}.${method === 'post' ? 'create' : method === 'patch' ? 'update' : 'read'}`,
        );
        const refs = op.parameters?.map((p) => p.$ref);
        expect(refs).toContain('#/components/parameters/CompanyId');
        if (method !== 'get') {
          expect(op['x-idempotency-required']).toBe(true);
          expect(refs).toContain('#/components/parameters/IdempotencyKey');
        }
        if (method === 'patch') expect(refs).toContain('#/components/parameters/IfMatch');
      }
    }
    expect(doc.paths[`/api/v1/${resource}`]?.get?.responses?.['200']?.headers).toBeUndefined();
    expect(doc.paths[`/api/v1/${resource}/{id}/deactivate`]?.post?.['x-required-permission']).toBe(
      `${prefix}.deactivate`,
    );
    expect(doc.paths).not.toHaveProperty(`/api/v1/master/${resource}`);
  }
});
it('Batch 1A.2 canonical child routes preserve separate permissions, OCC, parent lineage and blocked lifecycle', async () => {
  const doc = await contract();
  for (const [route, kind, name] of [
    ['customer-contacts', 'customer_contact', 'CustomerContact'],
    ['customer-addresses', 'customer_address', 'CustomerAddress'],
  ]) {
    for (const [suffix, method, action] of [
      ['', 'get', 'read'],
      ['', 'post', 'create'],
      ['/{id}', 'get', 'read'],
      ['/{id}', 'patch', 'update'],
      ['/{id}/deactivate', 'post', 'deactivate'],
    ]) {
      const op = doc.paths[`/api/v1/${route}${suffix}`]?.[method!];
      expect(op?.['x-required-permission']).toBe(`master.${kind}.${action}`);
      expect(op?.parameters?.map((p) => p.$ref)).toContain('#/components/parameters/CompanyId');
      if (method !== 'get') expect(op?.['x-idempotency-required']).toBe(true);
      if (action === 'update' || action === 'deactivate')
        expect(op?.parameters?.map((p) => p.$ref)).toContain('#/components/parameters/IfMatch');
    }
    expect(doc.components.schemas[name + 'Update']?.properties).not.toHaveProperty('customer_id');
    expect(doc.components.schemas[name + 'Update']?.properties).not.toHaveProperty('active');
    expect(doc.components.schemas[name + 'Create']?.additionalProperties).toBe(false);
  }
  expect(doc.components.schemas.CustomerAddressCreate?.properties?.address_type?.enum).toEqual([
    'BILLING',
    'DELIVERY',
  ]);
});
it('Batch 1A.1 basic mutations are closed and require a mutable field; sensitive reads are masked-only', async () => {
  const {
    components: { schemas: s },
  } = await contract();
  for (const name of [
    'CustomerCreate',
    'CustomerUpdate',
    'CustomerTypeCreate',
    'CustomerTypeUpdate',
  ]) {
    expect(s[name]?.additionalProperties).toBe(false);
    for (const field of [
      'company_id',
      'active',
      'version_no',
      'default_payment_term_days',
      'credit_allowed',
      'credit_limit',
      'identity_number_encrypted',
    ])
      expect(s[name]?.properties).not.toHaveProperty(field);
  }
  expect(s.CustomerUpdate?.anyOf?.every((v) => v.required?.[0] !== 'expected_version')).toBe(true);
  expect(s.CustomerTypeUpdate?.anyOf?.map((v) => v.required?.[0])).toEqual(['code', 'name']);
  for (const field of ['identity_number', 'tax_number'])
    expect(s.Customer?.properties?.[field]?.enum).toEqual(['MASKED', null]);
  expect(s.Customer?.properties).not.toHaveProperty('tax_number_ciphertext');
});
