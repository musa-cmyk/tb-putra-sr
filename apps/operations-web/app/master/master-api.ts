'use client';

import { createApiClient, type components } from '@tbpsr/api-client';
import { ApiError, apiRequest } from '../lib/api';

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

function headers(context: MasterContext) {
  return { Authorization: `Bearer ${context.accessToken}` };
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
  return masterCommand<Product>(context, '/api/v1/master/products', 'POST', body);
}

export async function updateProduct(
  context: MasterContext,
  id: string,
  version: number,
  body: components['schemas']['ProductUpdateRequest'],
) {
  return masterCommand<Product>(
    context,
    `/api/v1/master/products/${encodeURIComponent(id)}`,
    'PATCH',
    { ...body, expected_version: version },
    version,
  );
}

export async function setProductActive(context: MasterContext, product: Product, active: boolean) {
  return masterCommand<Product>(
    context,
    `/api/v1/master/products/${encodeURIComponent(product.id)}/${active ? 'activate' : 'deactivate'}`,
    'POST',
    { expected_version: product.version_no },
    product.version_no,
  );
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
  return masterCommand<ProductSku>(
    context,
    `/api/v1/master/products/${encodeURIComponent(productId)}/skus`,
    'POST',
    body,
  );
}

export async function updateProductSku(
  context: MasterContext,
  sku: ProductSku,
  body: components['schemas']['ProductSkuUpdateRequest'],
) {
  return masterCommand<ProductSku>(
    context,
    `/api/v1/master/skus/${encodeURIComponent(sku.id)}`,
    'PATCH',
    { ...body, expected_version: sku.version_no },
    sku.version_no,
  );
}

export async function setProductSkuActive(
  context: MasterContext,
  sku: ProductSku,
  active: boolean,
) {
  return masterCommand<ProductSku>(
    context,
    `/api/v1/master/skus/${encodeURIComponent(sku.id)}/${active ? 'activate' : 'deactivate'}`,
    'POST',
    { expected_version: sku.version_no },
    sku.version_no,
  );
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
  return masterCommand<ApprovalRequestCreated>(
    context,
    `/api/v1/master/skus/${encodeURIComponent(sku.id)}/units/requests`,
    'POST',
    { ...body, expected_version: sku.version_no },
    sku.version_no,
  );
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
  const path = action === 'supersede' ? 'supersede-requests' : 'deactivate-requests';
  return masterCommand<ApprovalRequestCreated>(
    context,
    `/api/v1/master/sku-units/${encodeURIComponent(skuUnitId)}/${path}`,
    'POST',
    { ...body, expected_version: sku.version_no },
    sku.version_no,
  );
}

export async function assignBarcode(
  context: MasterContext,
  target: { type: 'SKU' | 'SKU_UNIT'; id: string; version: number },
  barcode: string,
) {
  const path = target.type === 'SKU' ? 'skus' : 'sku-units';
  return masterCommand<BarcodeAssignment>(
    context,
    `/api/v1/master/${path}/${encodeURIComponent(target.id)}/barcode`,
    'POST',
    { barcode, expected_version: target.version },
    target.version,
  );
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

const referencePaths = {
  category: '/api/v1/master/categories',
  brand: '/api/v1/master/brands',
  unit: '/api/v1/master/units',
} as const;

async function masterCommand<T = Category | Brand | Unit>(
  context: MasterContext,
  path: string,
  method: 'POST' | 'PATCH',
  body: unknown,
  version?: number,
) {
  // Snapshot the JSON wire payload before the async key fingerprint is computed.
  // Identical retries use the session-bound pending key in the existing transport.
  const payload = JSON.parse(JSON.stringify(body)) as unknown;
  try {
    return (
      await apiRequest<T>(path, {
        method,
        accessToken: context.accessToken,
        companyId: context.companyId,
        idempotent: true,
        renewExpiredToken: false,
        ...(version === undefined ? {} : { expectedVersion: version }),
        body: payload,
      })
    ).data;
  } catch (error) {
    if (error instanceof ApiError)
      throw new MasterApiError(error.code, error.message, error.requestId);
    throw error;
  }
}

export async function createReference(
  context: MasterContext,
  kind: ReferenceKind,
  body:
    | components['schemas']['CategoryCreateRequest']
    | components['schemas']['BrandCreateRequest']
    | components['schemas']['UnitCreateRequest'],
) {
  return masterCommand(context, referencePaths[kind], 'POST', body);
}

export async function setReferenceActive(
  context: MasterContext,
  kind: ReferenceKind,
  item: Category | Brand | Unit,
  active: boolean,
) {
  return masterCommand(
    context,
    `${referencePaths[kind]}/${encodeURIComponent(item.id)}/${active ? 'activate' : 'deactivate'}`,
    'POST',
    { expected_version: item.version_no },
    item.version_no,
  );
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
  return masterCommand(
    context,
    `${referencePaths[kind]}/${encodeURIComponent(item.id)}`,
    'PATCH',
    { ...body, expected_version: item.version_no },
    item.version_no,
  );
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
