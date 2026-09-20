import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

const contractPath = fileURLToPath(new URL('../openapi/v1/openapi.yaml', import.meta.url));

describe('F0-A, F0-B, and F1-A.2 OpenAPI 3.1 contract', () => {
  it('contains exactly the authorized path families and unique operation IDs', async () => {
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as {
      openapi: string;
      paths: Record<string, Record<string, { operationId?: string }>>;
    };
    expect(document.openapi).toBe('3.1.0');
    const paths = Object.keys(document.paths);
    expect(
      paths.some((path) =>
        /sales|inventory|transfers|purchas|delivery|returns|cash|reports/.test(path),
      ),
    ).toBe(false);
    const operations = Object.values(document.paths).flatMap((path) =>
      Object.values(path)
        .map((operation) => operation.operationId)
        .filter(Boolean),
    );
    expect(new Set(operations).size).toBe(operations.length);
    for (const id of [
      'AUTH-01',
      'AUTH-02',
      'AUTH-03',
      'AUTH-04',
      'AUTH-05',
      'AUTH-06',
      'AUTH-07',
      'AUTH-08',
      'AUTH-09',
      'AUTH-10',
      'AUTH-11',
      'AUTH-12',
      'AUTH-13',
      'IAM-01',
      'IAM-02',
      'IAM-03',
      'IAM-04',
      'IAM-05',
      'IAM-06',
      'IAM-07',
      'IAM-08',
      'IAM-09',
      'CTL-07',
      'PUB-ADM-015',
      'PUB-ADM-016',
      'PUB-ADM-017',
      'PUB-ADM-018',
      'CTL-01',
      'CTL-02',
      'CTL-03',
      'listCategories',
      'createCategory',
      'getCategory',
      'updateCategory',
      'activateCategory',
      'deactivateCategory',
      'listBrands',
      'createBrand',
      'getBrand',
      'updateBrand',
      'activateBrand',
      'deactivateBrand',
      'listUnits',
      'createUnit',
      'getUnit',
      'updateUnit',
      'activateUnit',
      'deactivateUnit',
      'listProducts',
      'createProduct',
      'getProduct',
      'updateProduct',
      'activateProduct',
      'deactivateProduct',
      'listProductSkus',
      'createProductSku',
      'getProductSku',
      'updateProductSku',
      'activateProductSku',
      'deactivateProductSku',
      'listSkuUnitRevisions',
      'proposeAlternateSkuUnit',
      'proposeSkuUnitSupersede',
      'proposeSkuUnitDeactivation',
      'assignProductSkuBarcode',
      'assignSkuUnitBarcode',
      'lookupBarcode',
    ]) {
      expect(operations).toContain(id);
    }
  });

  it('keeps CTL-01 and CTL-02 read-only, redacted, and explicit about compatibility aliases', async () => {
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
      components: { schemas: Record<string, unknown> };
    };
    const inbox = document.paths['/api/v1/approval-requests'];
    const detail = document.paths['/api/v1/approval-requests/{approvalId}'];
    expect(Object.keys(inbox ?? {})).toEqual(['get']);
    expect(Object.keys(detail ?? {})).toEqual(['get']);
    const operation = inbox?.get as {
      parameters: Array<{ name?: string; deprecated?: boolean; description?: string }>;
    };
    const parameters = new Map(
      operation.parameters.map((parameter) => [parameter.name, parameter]),
    );
    for (const canonical of ['limit', 'requested_from', 'requested_to']) {
      expect(parameters.get(canonical)?.deprecated).not.toBe(true);
    }
    for (const alias of ['page_size', 'requested_at_gte', 'requested_at_lte']) {
      expect(parameters.get(alias)).toMatchObject({ deprecated: true });
      expect(parameters.get(alias)?.description).toContain('alias');
    }
    expect(JSON.stringify(document.components.schemas)).not.toContain('proposed_payload_json');
    expect(document.components.schemas).toMatchObject({
      ApprovalListCore: {
        properties: {
          permitted_actions: {
            items: { enum: ['APPROVE', 'REJECT', 'RETURN', 'CANCEL'] },
          },
        },
      },
    });
  });

  it('exposes CTL-03 only as the locked idempotent approval action command', async () => {
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as {
      paths: Record<
        string,
        Record<
          string,
          {
            operationId?: string;
            'x-required-permission'?: string;
            'x-idempotency-required'?: boolean;
            parameters?: Array<{ $ref?: string }>;
          }
        >
      >;
    };
    const path = document.paths['/api/v1/approval-requests/{approvalId}/actions'];
    expect(Object.keys(path ?? {})).toEqual(['post']);
    expect(path?.post).toMatchObject({
      operationId: 'CTL-03',
      'x-required-permission': 'approval.action.create',
      'x-idempotency-required': true,
    });
    expect(path?.post?.parameters).toEqual(
      expect.arrayContaining([
        { $ref: '#/components/parameters/IdempotencyKey' },
        { $ref: '#/components/parameters/CompanyId' },
      ]),
    );
  });

  it('does not accept anonymous tenant identity in the login body', async () => {
    const text = await readFile(contractPath, 'utf8');
    const document = YAML.parse(text) as {
      components: { schemas: { LoginRequest: { properties: Record<string, unknown> } } };
    };
    expect(document.components.schemas.LoginRequest.properties).not.toHaveProperty('company_id');
  });

  it('keeps canonical state changes out of generic update schemas', async () => {
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    for (const schemaName of [
      'UserUpdateRequest',
      'RoleUpdateRequest',
      'ApprovalPolicyUpdateRequest',
      'ApprovalStepUpdateRequest',
      'CategoryUpdateRequest',
      'BrandUpdateRequest',
      'UnitUpdateRequest',
      'ProductUpdateRequest',
      'ProductSkuUpdateRequest',
    ]) {
      const properties = document.components.schemas[schemaName]?.properties;
      expect(properties, `${schemaName} is missing`).toBeDefined();
      expect(properties).not.toHaveProperty('status');
      expect(properties).not.toHaveProperty('active');
    }
  });

  it('exposes only permanent domain barcode assignment and company-scoped lookup', async () => {
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as {
      paths: Record<
        string,
        Record<
          string,
          {
            operationId?: string;
            'x-required-permission'?: string;
            'x-idempotency-required'?: boolean;
          }
        >
      >;
      components: { schemas: Record<string, unknown> };
    };
    expect(document.paths['/api/v1/master/skus/{id}/barcode']?.post).toMatchObject({
      operationId: 'assignProductSkuBarcode',
      'x-required-permission': 'master.sku.update',
      'x-idempotency-required': true,
    });
    expect(document.paths['/api/v1/master/sku-units/{id}/barcode']?.post).toMatchObject({
      operationId: 'assignSkuUnitBarcode',
      'x-required-permission': 'master.sku_unit.update',
      'x-idempotency-required': true,
    });
    expect(document.paths['/api/v1/master/barcodes/{barcode}']).toMatchObject({
      get: {
        operationId: 'lookupBarcode',
        'x-required-permission': 'master.sku.read',
      },
    });
    expect(Object.keys(document.paths['/api/v1/master/barcodes/{barcode}'] ?? {})).toEqual(['get']);
    expect(JSON.stringify(document.paths)).not.toContain('unassignBarcode');
    expect(JSON.stringify(document.paths)).not.toContain('replaceBarcode');
    expect(document.components.schemas.BarcodeAssignment).toMatchObject({
      properties: {
        target_type: { enum: ['SKU', 'SKU_UNIT'] },
        association_state: { enum: ['CURRENT', 'HISTORICAL'] },
      },
    });
  });

  it('declares authorization and idempotency on every F0-A mutation', async () => {
    interface Operation {
      operationId?: string;
      parameters?: Array<{ $ref?: string }>;
      'x-required-permission'?: string;
      'x-authorization'?: string;
      'x-idempotency-required'?: boolean;
    }
    const document = YAML.parse(await readFile(contractPath, 'utf8')) as {
      paths: Record<string, Record<string, Operation>>;
    };
    const mutationMethods = new Set(['post', 'put', 'patch', 'delete']);
    for (const [path, pathItem] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(pathItem)) {
        if (!mutationMethods.has(method)) continue;
        const label = `${method.toUpperCase()} ${path} (${operation.operationId ?? 'missing operationId'})`;
        expect(
          operation['x-required-permission'] ?? operation['x-authorization'],
          `${label} is missing authorization metadata`,
        ).toBeTruthy();
        expect(
          operation['x-idempotency-required'],
          `${label} is missing idempotency metadata`,
        ).toBe(true);
        expect(
          operation.parameters?.some(
            (parameter) => parameter.$ref === '#/components/parameters/IdempotencyKey',
          ),
          `${label} is missing the Idempotency-Key header`,
        ).toBe(true);
      }
    }
  });
});
