'use client';

import { createApiClient, type components } from '@tbpsr/api-client';

export type Category = components['schemas']['Category'];
export type Brand = components['schemas']['Brand'];
export type Unit = components['schemas']['Unit'];
export type Product = components['schemas']['Product'];
export type ProductSku = components['schemas']['ProductSku'];
export type SkuUnitLineage = components['schemas']['SkuUnitLineage'];
export type ApprovalRequestCreated = components['schemas']['ApprovalRequestCreated'];
export type BarcodeAssignment = components['schemas']['BarcodeAssignment'];

export interface MasterContext {
  accessToken: string;
  companyId: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListFilters {
  pageSize?: number;
  cursor?: string;
  search?: string;
  active?: boolean;
}

export class MasterApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

const client = createApiClient(
  typeof window === 'undefined' ? 'http://localhost' : window.location.origin,
  (...arguments_) => globalThis.fetch(...arguments_),
);

function headers(context: MasterContext, mutation = false, version?: number) {
  return {
    Authorization: `Bearer ${context.accessToken}`,
    ...(mutation ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    ...(version === undefined ? {} : { 'If-Match': String(version) }),
  };
}

function unwrap<T>(result: { data?: T; error?: unknown }): T {
  if (result.data !== undefined) return result.data;
  const error = result.error as
    { error?: { code?: string; message?: string }; meta?: { request_id?: string } } | undefined;
  throw new MasterApiError(
    error?.error?.code ?? 'REQUEST_FAILED',
    error?.error?.message ?? 'Request failed',
    error?.meta?.request_id,
  );
}

function page<T>(envelope: { data: T[]; meta: { next_cursor?: string | null } }): Page<T> {
  return { items: envelope.data, nextCursor: envelope.meta.next_cursor ?? null };
}

export async function listCategories(context: MasterContext, filters: ListFilters = {}) {
  const result = await client.GET('/api/v1/master/categories', {
    headers: headers(context),
    params: {
      header: { 'X-Company-Id': context.companyId },
      query: {
        page_size: filters.pageSize ?? 100,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.active === undefined ? {} : { active: filters.active }),
      },
    },
  });
  return page(unwrap(result));
}

export async function listBrands(context: MasterContext, filters: ListFilters = {}) {
  const result = await client.GET('/api/v1/master/brands', {
    headers: headers(context),
    params: {
      header: { 'X-Company-Id': context.companyId },
      query: {
        page_size: filters.pageSize ?? 100,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.active === undefined ? {} : { active: filters.active }),
      },
    },
  });
  return page(unwrap(result));
}

export async function listUnits(context: MasterContext, filters: ListFilters = {}) {
  const result = await client.GET('/api/v1/master/units', {
    headers: headers(context),
    params: {
      header: { 'X-Company-Id': context.companyId },
      query: {
        page_size: filters.pageSize ?? 100,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.active === undefined ? {} : { active: filters.active }),
      },
    },
  });
  return page(unwrap(result));
}

export async function listProducts(
  context: MasterContext,
  filters: ListFilters & { categoryId?: string; brandId?: string } = {},
) {
  const result = await client.GET('/api/v1/master/products', {
    headers: headers(context),
    params: {
      header: { 'X-Company-Id': context.companyId },
      query: {
        page_size: filters.pageSize ?? 25,
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.active === undefined ? {} : { active: filters.active }),
        ...(filters.categoryId ? { category_id: filters.categoryId } : {}),
        ...(filters.brandId ? { brand_id: filters.brandId } : {}),
      },
    },
  });
  return page(unwrap(result));
}

export async function getProduct(context: MasterContext, id: string) {
  const result = await client.GET('/api/v1/master/products/{id}', {
    headers: headers(context),
    params: { header: { 'X-Company-Id': context.companyId }, path: { id } },
  });
  return unwrap(result).data;
}

export async function createProduct(
  context: MasterContext,
  body: components['schemas']['ProductCreateRequest'],
) {
  const result = await client.POST('/api/v1/master/products', {
    headers: headers(context, true),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
      },
    },
    body,
  });
  return unwrap(result).data;
}

export async function updateProduct(
  context: MasterContext,
  id: string,
  version: number,
  body: components['schemas']['ProductUpdateRequest'],
) {
  const result = await client.PATCH('/api/v1/master/products/{id}', {
    headers: headers(context, true, version),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(version),
      },
      path: { id },
    },
    body: { ...body, expected_version: version },
  });
  return unwrap(result).data;
}

export async function setProductActive(context: MasterContext, product: Product, active: boolean) {
  const path = active
    ? '/api/v1/master/products/{id}/activate'
    : '/api/v1/master/products/{id}/deactivate';
  const result = await client.POST(path, {
    headers: headers(context, true, product.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(product.version_no),
      },
      path: { id: product.id },
    },
    body: { expected_version: product.version_no },
  });
  return unwrap(result).data;
}

export async function listProductSkus(context: MasterContext, productId: string) {
  const result = await client.GET('/api/v1/master/products/{productId}/skus', {
    headers: headers(context),
    params: {
      header: { 'X-Company-Id': context.companyId },
      path: { productId },
      query: { page_size: 100 },
    },
  });
  return page(unwrap(result));
}

export async function createProductSku(
  context: MasterContext,
  productId: string,
  body: components['schemas']['ProductSkuCreateRequest'],
) {
  const result = await client.POST('/api/v1/master/products/{productId}/skus', {
    headers: headers(context, true),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
      },
      path: { productId },
    },
    body,
  });
  return unwrap(result).data;
}

export async function updateProductSku(
  context: MasterContext,
  sku: ProductSku,
  body: components['schemas']['ProductSkuUpdateRequest'],
) {
  const result = await client.PATCH('/api/v1/master/skus/{id}', {
    headers: headers(context, true, sku.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(sku.version_no),
      },
      path: { id: sku.id },
    },
    body: { ...body, expected_version: sku.version_no },
  });
  return unwrap(result).data;
}

export async function setProductSkuActive(
  context: MasterContext,
  sku: ProductSku,
  active: boolean,
) {
  const path = active ? '/api/v1/master/skus/{id}/activate' : '/api/v1/master/skus/{id}/deactivate';
  const result = await client.POST(path, {
    headers: headers(context, true, sku.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(sku.version_no),
      },
      path: { id: sku.id },
    },
    body: { expected_version: sku.version_no },
  });
  return unwrap(result).data;
}

export async function listSkuUnitRevisions(context: MasterContext, skuId: string) {
  const result = await client.GET('/api/v1/master/skus/{skuId}/units', {
    headers: headers(context),
    params: { header: { 'X-Company-Id': context.companyId }, path: { skuId } },
  });
  return unwrap(result).data;
}

export async function proposeAlternateSkuUnit(
  context: MasterContext,
  sku: ProductSku,
  body: components['schemas']['SkuUnitCreateProposalRequest'],
) {
  const result = await client.POST('/api/v1/master/skus/{skuId}/units/requests', {
    headers: headers(context, true, sku.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(sku.version_no),
      },
      path: { skuId: sku.id },
    },
    body: { ...body, expected_version: sku.version_no },
  });
  return unwrap(result).data;
}

export async function proposeSkuUnitChange(
  context: MasterContext,
  sku: ProductSku,
  skuUnitId: string,
  action: 'supersede' | 'deactivate',
  body:
    | components['schemas']['SkuUnitSupersedeProposalRequest']
    | components['schemas']['SkuUnitDeactivateProposalRequest'],
) {
  const path =
    action === 'supersede'
      ? '/api/v1/master/sku-units/{skuUnitId}/supersede-requests'
      : '/api/v1/master/sku-units/{skuUnitId}/deactivate-requests';
  const result = await client.POST(path, {
    headers: headers(context, true, sku.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(sku.version_no),
      },
      path: { skuUnitId },
    },
    body: { ...body, expected_version: sku.version_no },
  });
  return unwrap(result).data;
}

export async function assignBarcode(
  context: MasterContext,
  target: { type: 'SKU' | 'SKU_UNIT'; id: string; version: number },
  barcode: string,
) {
  const common = {
    headers: headers(context, true, target.version),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(target.version),
      },
      path: { id: target.id },
    },
    body: { barcode, expected_version: target.version },
  } as const;
  const result =
    target.type === 'SKU'
      ? await client.POST('/api/v1/master/skus/{id}/barcode', common)
      : await client.POST('/api/v1/master/sku-units/{id}/barcode', common);
  return unwrap(result).data;
}

export async function lookupBarcode(context: MasterContext, barcode: string) {
  const result = await client.GET('/api/v1/master/barcodes/{barcode}', {
    headers: headers(context),
    params: {
      header: { 'X-Company-Id': context.companyId },
      path: { barcode: canonicalBarcode(barcode) },
    },
  });
  return unwrap(result).data;
}

export type ReferenceKind = 'category' | 'brand' | 'unit';

export async function createReference(
  context: MasterContext,
  kind: ReferenceKind,
  body:
    | components['schemas']['CategoryCreateRequest']
    | components['schemas']['BrandCreateRequest']
    | components['schemas']['UnitCreateRequest'],
) {
  const common = {
    headers: headers(context, true),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
      },
    },
  } as const;
  if (kind === 'category')
    return unwrap(
      await client.POST('/api/v1/master/categories', {
        ...common,
        body,
      }),
    ).data;
  if (kind === 'brand')
    return unwrap(
      await client.POST('/api/v1/master/brands', {
        ...common,
        body,
      }),
    ).data;
  return unwrap(
    await client.POST('/api/v1/master/units', {
      ...common,
      body: body as components['schemas']['UnitCreateRequest'],
    }),
  ).data;
}

export async function setReferenceActive(
  context: MasterContext,
  kind: ReferenceKind,
  item: Category | Brand | Unit,
  active: boolean,
) {
  const common = {
    headers: headers(context, true, item.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(item.version_no),
      },
      path: { id: item.id },
    },
    body: { expected_version: item.version_no },
  } as const;
  if (kind === 'category') {
    const path = active
      ? '/api/v1/master/categories/{id}/activate'
      : '/api/v1/master/categories/{id}/deactivate';
    return unwrap(await client.POST(path, common)).data;
  }
  if (kind === 'brand') {
    const path = active
      ? '/api/v1/master/brands/{id}/activate'
      : '/api/v1/master/brands/{id}/deactivate';
    return unwrap(await client.POST(path, common)).data;
  }
  const path = active
    ? '/api/v1/master/units/{id}/activate'
    : '/api/v1/master/units/{id}/deactivate';
  return unwrap(await client.POST(path, common)).data;
}

export async function updateReference(
  context: MasterContext,
  kind: ReferenceKind,
  item: Category | Brand | Unit,
  body:
    | components['schemas']['CategoryUpdateRequest']
    | components['schemas']['BrandUpdateRequest']
    | components['schemas']['UnitUpdateRequest'],
) {
  const common = {
    headers: headers(context, true, item.version_no),
    params: {
      header: {
        'X-Company-Id': context.companyId,
        'Idempotency-Key': crypto.randomUUID(),
        'If-Match': String(item.version_no),
      },
      path: { id: item.id },
    },
  } as const;
  if (kind === 'category')
    return unwrap(
      await client.PATCH('/api/v1/master/categories/{id}', {
        ...common,
        body: {
          ...(body as components['schemas']['CategoryUpdateRequest']),
          expected_version: item.version_no,
        },
      }),
    ).data;
  if (kind === 'brand')
    return unwrap(
      await client.PATCH('/api/v1/master/brands/{id}', {
        ...common,
        body: {
          ...(body as components['schemas']['BrandUpdateRequest']),
          expected_version: item.version_no,
        },
      }),
    ).data;
  return unwrap(
    await client.PATCH('/api/v1/master/units/{id}', {
      ...common,
      body: {
        ...(body as components['schemas']['UnitUpdateRequest']),
        expected_version: item.version_no,
      },
    }),
  ).data;
}

export function canonicalCode(value: string) {
  return value.trim().toLocaleUpperCase('en-US');
}

export function canonicalName(value: string) {
  return value.normalize('NFC').trim().replace(/\s+/gu, ' ');
}

export function canonicalBarcode(value: string) {
  return value.trim();
}

export function formString(form: FormData, key: string) {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
}
