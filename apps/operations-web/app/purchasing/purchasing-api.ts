'use client';
import type { components } from '@tbpsr/api-client';
import { apiRequest, ApiError } from '../lib/api';
export type PurchasingKind = 'suppliers' | 'orders' | 'receipts' | 'invoices';
export interface PurchasingContext {
  accessToken: string;
  companyId: string;
  cacheScope?: string;
}
export interface PurchasingRow {
  id: string;
  version_no: number;
  status?: string;
  document_no?: string;
  supplier_no?: string;
  name?: string;
  lines?: PurchasingRow[];
  [key: string]: unknown;
}
export type ReversalWrite = components['schemas']['GoodsReceiptReversalWrite'];
export const purchasingPaths = {
  suppliers: '/api/v1/master/suppliers',
  orders: '/api/v1/purchase-orders',
  receipts: '/api/v1/goods-receipts',
  invoices: '/api/v1/supplier-invoices',
} as const;
export const purchasingPermissions = {
  suppliers: 'master.supplier',
  orders: 'purchase.order',
  receipts: 'purchase.receipt',
  invoices: 'payable.invoice',
} as const;
export async function purchasingRead<T>(context: PurchasingContext, path: string): Promise<T> {
  return (
    await apiRequest<T>(path, { accessToken: context.accessToken, companyId: context.companyId })
  ).data;
}
export async function purchasingCommand(
  context: PurchasingContext,
  path: string,
  body: unknown,
  key: string,
  expectedVersion?: number,
  method: 'POST' | 'PATCH' = 'POST',
): Promise<PurchasingRow> {
  return (
    await apiRequest<PurchasingRow>(path, {
      accessToken: context.accessToken,
      companyId: context.companyId,
      method,
      body,
      idempotent: true,
      idempotencyKey: key,
      ...(expectedVersion ? { expectedVersion } : {}),
    })
  ).data;
}
export function purchasingError(error: unknown): string {
  if (!(error instanceof ApiError))
    return 'Permintaan belum dapat diselesaikan. Silakan coba kembali.';
  const messages: Record<string, string> = {
    VERSION_CONFLICT: 'Versi berubah. Muat ulang dokumen sebelum mengirim perubahan.',
    STATE_CONFLICT:
      'Aturan atau konfigurasi belum mengizinkan tindakan ini. Periksa status, policy approval dan policy batch/kedaluwarsa SKU.',
    FORBIDDEN: 'Anda tidak memiliki izin tindakan ini.',
    SCOPE_FORBIDDEN: 'Konteks perusahaan atau gudang di luar kewenangan Anda.',
    VALIDATION_FAILED: 'Periksa isian dan kuantitas dokumen.',
    DEPENDENCY_UNAVAILABLE:
      'Layanan domain yang diperlukan belum tersedia. Dokumen tidak diposting.',
    INSUFFICIENT_STOCK: 'Stok kanonis tidak mencukupi untuk pembalikan.',
    AUTH_SESSION_CHANGED: 'Sesi atau konteks berubah. Muat ulang halaman.',
    AUTHENTICATION_REQUIRED: 'Silakan masuk kembali.',
    DUPLICATE_BUSINESS_KEY: 'Nomor atau referensi bisnis sudah dipakai.',
  };
  const fields = error.fieldErrors.map((field) => `${field.field}: ${field.message}`).join('; ');
  return `${messages[error.code] ?? 'Permintaan belum dapat diselesaikan.'}${fields ? ` ${fields}` : ''}${error.requestId ? ` Referensi: ${error.requestId}` : ''}`;
}

export function purchasingText(value: unknown, fallback = '-'): string {
  if (value == null) return fallback;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return JSON.stringify(value);
}
