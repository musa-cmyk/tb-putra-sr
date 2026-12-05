'use client';
import type { components } from '@tbpsr/api-client';
import { apiRequest, ApiError } from '../lib/api';
import type { Locale } from '../lib/i18n';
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
// Exact field/code pairs emitted by the existing Purchasing services and common filter.
// General Zod codes omit constraint details in ApiError; keep their canonical guidance.
const fieldMessages: ReadonlyMap<string, { id: string; en: string }> = new Map([
  [
    'expected_version:CURRENT_VERSION_REQUIRED',
    { id: 'Versi terkini wajib disertakan.', en: 'Current version is required.' },
  ],
  [
    'notes:REASON_NOTE_REQUIRED',
    { id: 'Alasan ini memerlukan catatan.', en: 'This reason requires a note.' },
  ],
  [
    'evidence_reference:REASON_ATTACHMENT_REQUIRED',
    {
      id: 'Alasan ini memerlukan lampiran terverifikasi.',
      en: 'This reason requires a verified attachment.',
    },
  ],
  [
    'qty:DECIMAL_SCALE_EXCEEDED',
    {
      id: 'Kuantitas melampaui presisi satuan pembelian.',
      en: 'Quantity exceeds purchase unit precision.',
    },
  ],
  [
    'received_qty:DECIMAL_SCALE_EXCEEDED',
    {
      id: 'Kuantitas melampaui presisi satuan kanonis.',
      en: 'Quantity exceeds canonical unit precision.',
    },
  ],
  [
    'accepted_qty_base:DECIMAL_SCALE_EXCEEDED',
    {
      id: 'Kuantitas melampaui presisi satuan kanonis.',
      en: 'Quantity exceeds canonical unit precision.',
    },
  ],
  [
    'rejected_qty_base:DECIMAL_SCALE_EXCEEDED',
    {
      id: 'Kuantitas melampaui presisi satuan kanonis.',
      en: 'Quantity exceeds canonical unit precision.',
    },
  ],
  [
    'batch_no:BATCH_REQUIRED',
    { id: 'Policy SKU efektif mewajibkan batch.', en: 'Effective SKU policy requires batch.' },
  ],
  [
    'expiry_date:EXPIRY_REQUIRED',
    {
      id: 'Policy SKU efektif mewajibkan kedaluwarsa.',
      en: 'Effective SKU policy requires expiry.',
    },
  ],
  [
    'quantity:DECIMAL_REQUIRED',
    { id: 'String desimal exact wajib diisi.', en: 'An exact decimal string is required.' },
  ],
  [
    'quantity:PRECISION_EXCEEDED',
    { id: 'Presisi desimal kanonis terlampaui.', en: 'Canonical decimal precision exceeded.' },
  ],
  [
    'quantity:INVALID_SIGN',
    { id: 'Tanda kuantitas/nilai tidak sesuai.', en: 'Quantity/value has an invalid sign.' },
  ],
  [
    'effective_to:INVALID_PERIOD',
    {
      id: 'Akhir masa berlaku aturan harus setelah awalnya.',
      en: 'Policy end must be after start.',
    },
  ],
  [
    'receiving_queue:INVALID_RESOURCE',
    {
      id: 'Antrean penerimaan hanya berlaku untuk purchase order.',
      en: 'Receiving queue applies to purchase orders.',
    },
  ],
  [
    'request:INVALID_VALUE',
    { id: 'Nilai yang dikirim tidak valid.', en: 'A supplied value is invalid.' },
  ],
]);

export function purchasingError(error: unknown, locale: Locale = 'id-ID'): string {
  const english = locale === 'en-US';
  if (!(error instanceof ApiError))
    return english
      ? 'The request could not be completed. Please try again.'
      : 'Permintaan belum dapat diselesaikan. Silakan coba kembali.';
  const messages: Record<string, string> = {
    VERSION_CONFLICT: 'Versi berubah. Muat ulang dokumen sebelum mengirim perubahan.',
    STATE_CONFLICT:
      'Aturan atau pengaturan belum mengizinkan tindakan ini. Periksa status, aturan persetujuan, dan aturan batch/kedaluwarsa barang.',
    FORBIDDEN: 'Anda tidak memiliki izin tindakan ini.',
    SCOPE_FORBIDDEN: 'Konteks perusahaan atau gudang di luar kewenangan Anda.',
    VALIDATION_FAILED: 'Periksa isian dan kuantitas dokumen.',
    DEPENDENCY_UNAVAILABLE:
      'Layanan domain yang diperlukan belum tersedia. Dokumen tidak dibukukan.',
    INSUFFICIENT_STOCK: 'Stok tercatat tidak cukup untuk pembalikan.',
    AUTH_SESSION_CHANGED: 'Sesi atau konteks berubah. Muat ulang halaman.',
    AUTHENTICATION_REQUIRED: 'Silakan masuk kembali.',
    DUPLICATE_BUSINESS_KEY: 'Nomor atau referensi bisnis sudah dipakai.',
  };
  const englishMessages: Record<string, string> = {
    VERSION_CONFLICT: 'The version changed. Reload the document before submitting changes.',
    STATE_CONFLICT:
      'The current rules or configuration do not allow this action. Check the status, approval policy and SKU batch/expiry policy.',
    FORBIDDEN: 'You do not have permission for this action.',
    SCOPE_FORBIDDEN: 'The company or warehouse context is outside your authority.',
    VALIDATION_FAILED: 'Check the document fields and quantities.',
    DEPENDENCY_UNAVAILABLE:
      'A required domain service is unavailable. The document has not been posted.',
    INSUFFICIENT_STOCK: 'Canonical stock is insufficient for the reversal.',
    AUTH_SESSION_CHANGED: 'The session or context changed. Reload the page.',
    AUTHENTICATION_REQUIRED: 'Please sign in again.',
    DUPLICATE_BUSINESS_KEY: 'The business number or reference is already in use.',
  };
  const localizedMessages = english ? englishMessages : messages;
  const message = Object.hasOwn(localizedMessages, error.code)
    ? localizedMessages[error.code]
    : undefined;
  const fields = error.fieldErrors
    .map((field) => {
      const localized =
        error.code === 'VALIDATION_FAILED'
          ? fieldMessages.get(`${field.field}:${field.code}`)
          : undefined;
      return `${field.field}: ${localized ? (english ? localized.en : localized.id) : field.message}`;
    })
    .join('; ');
  return `${message ?? (english ? 'The request could not be completed.' : 'Permintaan belum dapat diselesaikan.')}${fields ? ` ${fields}` : ''}${error.requestId ? ` ${english ? 'Reference' : 'Referensi'}: ${error.requestId}` : ''}`;
}

export function purchasingText(value: unknown, fallback = '-'): string {
  if (value == null) return fallback;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return JSON.stringify(value);
}
