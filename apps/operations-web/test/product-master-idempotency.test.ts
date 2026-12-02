import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assignBarcode,
  createProduct,
  createProductSku,
  proposeAlternateSkuUnit,
  proposeSkuUnitChange,
  setProductActive,
  setProductSkuActive,
  updateProduct,
  updateProductSku,
  type ApprovalRequestCreated,
  type BarcodeAssignment,
  type Product,
  type ProductSku,
} from '../app/master/master-api';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const companyId = '75000000-0000-4000-8000-000000000001';
const productId = '75000000-0000-4000-8000-000000000002';
const skuId = '75000000-0000-4000-8000-000000000003';
const unitId = '75000000-0000-4000-8000-000000000004';
const categoryId = '75000000-0000-4000-8000-000000000005';
const skuUnitId = '75000000-0000-4000-8000-000000000006';
const alternateUnitId = '75000000-0000-4000-8000-000000000007';
const at = '2026-11-01T00:00:00.000Z';
const state = {
  accessToken: 'synthetic-product-token',
  profile: { session: { context: { company_id: companyId } } },
};
const context = { accessToken: state.accessToken, companyId };
const root = {
  company_id: companyId,
  active: true,
  version_no: 3,
  created_at: at,
  created_by: productId,
  updated_at: at,
  updated_by: null,
  deleted_at: null,
};
const product: Product = {
  ...root,
  id: productId,
  code: 'PROD',
  name: 'Synthetic product',
  alias: null,
  category_id: categoryId,
  brand_id: null,
  description: null,
  returnable: true,
};
const sku: ProductSku = {
  ...root,
  id: skuId,
  product_id: productId,
  sku: 'SKU',
  barcode: null,
  base_unit_id: unitId,
  sales_enabled: true,
  purchase_enabled: true,
};
const productBody = { code: 'PROD', name: 'Synthetic product', category_id: categoryId };
const skuBody = { sku: 'SKU', base_unit_id: unitId, sales_enabled: true, purchase_enabled: true };
const conversion = {
  conversion_to_base: '12.00000000',
  allow_sales: true,
  allow_purchase: true,
  effective_from: at,
};
const approval: ApprovalRequestCreated = {
  id: unitId,
  document_no: 'APR-SYNTHETIC',
  status: 'PENDING',
  version_no: 1,
  approval_policy_id: unitId,
  approval_policy_version_no: 1,
  subject_type: 'master.sku_unit',
  subject_id: skuUnitId,
  subject_version_no: 3,
  action_code: 'master.sku_unit.create_alternate',
  scope_type: 'COMPANY',
  scope_id: companyId,
  payload_schema_version: 1,
  payload_hash: 'a'.repeat(64),
  requested_by: productId,
  requested_at: at,
  current_step_no: 1,
  current_approver_role_id: unitId,
  step_started_at: at,
  sla_due_at: null,
  expires_at: null,
  supersedes_approval_request_id: null,
  correlation_id: unitId,
};
const barcode: BarcodeAssignment = {
  registry_id: unitId,
  company_id: companyId,
  barcode: '000012',
  target_type: 'SKU',
  target_id: skuId,
  target_version_no: 4,
  association_state: 'CURRENT',
  claimed_at: at,
  claimed_by: productId,
};
const version = { expected_version: 3 };
const cases = [
  {
    name: 'product create',
    run: () => createProduct(context, productBody),
    path: '/products',
    body: productBody,
    result: product,
  },
  {
    name: 'product update',
    run: () => updateProduct(context, productId, 3, { name: 'Updated' }),
    path: `/products/${productId}`,
    method: 'PATCH',
    version: 3,
    body: { name: 'Updated', ...version },
    result: product,
  },
  ...[true, false].map((active) => ({
    name: `product ${active ? 'activate' : 'deactivate'}`,
    run: () => setProductActive(context, { ...product, active: !active }, active),
    path: `/products/${productId}/${active ? 'activate' : 'deactivate'}`,
    version: 3,
    body: version,
    result: product,
  })),
  {
    name: 'SKU create',
    run: () => createProductSku(context, productId, skuBody),
    path: `/products/${productId}/skus`,
    body: skuBody,
    result: sku,
  },
  {
    name: 'SKU update',
    run: () => updateProductSku(context, sku, { sales_enabled: false }),
    path: `/skus/${skuId}`,
    method: 'PATCH',
    version: 3,
    body: { sales_enabled: false, ...version },
    result: sku,
  },
  ...[true, false].map((active) => ({
    name: `SKU ${active ? 'activate' : 'deactivate'}`,
    run: () => setProductSkuActive(context, { ...sku, active: !active }, active),
    path: `/skus/${skuId}/${active ? 'activate' : 'deactivate'}`,
    version: 3,
    body: version,
    result: sku,
  })),
  {
    name: 'alternate unit proposal',
    run: () => proposeAlternateSkuUnit(context, sku, { ...conversion, unit_id: alternateUnitId }),
    path: `/skus/${skuId}/units/requests`,
    version: 3,
    body: { ...conversion, unit_id: alternateUnitId, ...version },
    result: approval,
  },
  {
    name: 'supersede unit proposal',
    run: () => proposeSkuUnitChange(context, sku, skuUnitId, 'supersede', conversion),
    path: `/sku-units/${skuUnitId}/supersede-requests`,
    version: 3,
    body: { ...conversion, ...version },
    result: { ...approval, action_code: 'master.sku_unit.supersede' },
  },
  {
    name: 'deactivate unit proposal',
    run: () => proposeSkuUnitChange(context, sku, skuUnitId, 'deactivate', { effective_from: at }),
    path: `/sku-units/${skuUnitId}/deactivate-requests`,
    version: 3,
    body: { effective_from: at, ...version },
    result: { ...approval, action_code: 'master.sku_unit.deactivate' },
  },
  {
    name: 'SKU barcode',
    run: () => assignBarcode(context, { type: 'SKU', id: skuId, version: 3 }, '000012'),
    path: `/skus/${skuId}/barcode`,
    version: 3,
    body: { barcode: '000012', ...version },
    result: barcode,
  },
  {
    name: 'SKU-unit barcode',
    run: () => assignBarcode(context, { type: 'SKU_UNIT', id: skuUnitId, version: 3 }, '000012'),
    path: `/sku-units/${skuUnitId}/barcode`,
    version: 3,
    body: { barcode: '000012', ...version },
    result: { ...barcode, target_type: 'SKU_UNIT', target_id: skuUnitId },
  },
] satisfies Array<{
  name: string;
  run: () => Promise<unknown>;
  path: string;
  method?: string;
  version?: number;
  body: unknown;
  result: unknown;
}>;

async function capture(input: RequestInfo | URL, init?: RequestInit) {
  const request =
    input instanceof Request
      ? input
      : new Request(new URL(String(input), 'http://localhost'), init);
  return {
    path: new URL(request.url).pathname,
    method: request.method,
    key: request.headers.get('Idempotency-Key'),
    version: request.headers.get('If-Match'),
    company: request.headers.get('X-Company-Id'),
    body: (await request.clone().json()) as unknown,
  };
}
type Captured = Awaited<ReturnType<typeof capture>>;
function response(data: unknown) {
  return new Response(JSON.stringify({ data, meta: { request_id: unitId, server_time: at } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('R01 / PRD-SYS-008 / AC-GEN-009/010 master product intents', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    binding = bindAuthenticatedApiSession(state);
  });
  afterEach(() => {
    binding.dispose();
    vi.restoreAllMocks();
  });

  it.each(cases)('repro: $name reuses its key after an unknown result', async (command) => {
    const seen: Captured[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      seen.push(await capture(input, init));
      if (seen.length === 1) throw new TypeError('synthetic lost response');
      return response(command.result);
    });
    await expect(command.run()).rejects.toThrow('synthetic lost response');
    expect(seen).toHaveLength(1); // No automatic command retry.
    await expect(command.run()).resolves.toEqual(command.result);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.key).toBeTruthy();
    expect(seen[1]?.key).toBe(seen[0]?.key);
    expect(seen[1]?.body).toEqual(command.body);
    expect(seen[1]?.body).toEqual(seen[0]?.body);
    expect(seen[1]?.path).toBe('/api/v1/master' + command.path);
    expect(seen[1]?.method).toBe('method' in command ? command.method : 'POST');
    expect(seen[1]?.company).toBe(companyId);
    expect(seen[1]?.version).toBe('version' in command ? `"v${command.version}"` : null);
  });

  it('keeps changed product payload separate while preserving the unresolved original intent', async () => {
    const seen: Captured[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      seen.push(await capture(input, init));
      if (seen.length < 3) throw new TypeError('synthetic lost response');
      return response(product);
    });
    await expect(createProduct(context, productBody)).rejects.toThrow();
    await expect(createProduct(context, { ...productBody, name: 'Changed' })).rejects.toThrow();
    await createProduct(context, {
      category_id: categoryId,
      name: productBody.name,
      code: productBody.code,
    });
    expect(seen[1]?.key).not.toBe(seen[0]?.key);
    expect(seen[2]?.key).toBe(seen[0]?.key);
    expect(seen[2]?.body).toEqual(seen[0]?.body);
  });

  it('does not carry a product update key to a different version or resource', async () => {
    const keys: Array<string | null> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      keys.push((await capture(input, init)).key);
      throw new TypeError('synthetic lost response');
    });
    const body = { name: 'Updated' };
    await expect(updateProduct(context, productId, 3, body)).rejects.toThrow();
    await expect(updateProduct(context, productId, 4, body)).rejects.toThrow();
    await expect(updateProduct(context, unitId, 3, body)).rejects.toThrow();
    await expect(updateProduct(context, productId, 3, body)).rejects.toThrow();
    expect(new Set(keys.slice(0, 3)).size).toBe(3);
    expect(keys[3]).toBe(keys[0]);
  });

  it('fails closed before sending when the API authority has ended', async () => {
    binding.dispose();
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected transport call'));
    await expect(createProduct(context, productBody)).rejects.toMatchObject({
      code: 'AUTHENTICATION_REQUIRED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
