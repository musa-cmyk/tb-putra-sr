'use client';

import { useLocale } from '../lib/i18n';
import { InventoryApiError } from './inventory-api';

const id = {
  version: 'Versi berubah. Data terbaru dimuat; tinjau sebelum mencoba lagi.',
  state:
    'Tindakan belum dapat dilakukan pada status atau konfigurasi saat ini. Tinjau dokumen dan approval terkait.',
  policy:
    'Aturan persetujuan belum ada untuk tindakan ini di cabang/gudang tersebut. Minta administrator menyiapkannya, lalu ajukan kembali.',
  stock:
    'Stok tersedia tidak cukup. Muat ulang saldo dan tinjau quantity sebelum mengajukan kembali.',
  validation:
    'Periksa isian, satuan, jumlah, alasan, dan referensi pada formulir. Data belum diterapkan.',
  forbidden: 'Anda tidak diizinkan melakukan tindakan ini di cabang/gudang tersebut.',
  session:
    'Sesi telah berakhir atau berubah. Masuk kembali atau muat ulang konteks sebelum melanjutkan.',
  idempotency:
    'Percobaan sebelumnya memakai data berbeda. Tinjau hasil dokumen sebelum membuat perintah baru.',
} as const;
const en: Record<keyof typeof id, string> = {
  version: 'The version changed. Latest data is loaded; review it before retrying.',
  state:
    'This action is unavailable in the current state or configuration. Review the document and linked approval.',
  policy:
    'No approval policy is available for this action and scope. Ask an administrator to configure an effective policy, then submit again.',
  stock:
    'Available stock is insufficient. Reload balances and review quantities before submitting again.',
  validation:
    'Check form fields, units, quantities, reasons and references. The changes have not been applied.',
  forbidden: 'You are not allowed to perform this action in this scope.',
  session: 'The session expired or changed. Sign in again or reload the context before continuing.',
  idempotency:
    'The previous attempt used different data. Review the document result before creating a new command.',
};

export function inventoryErrorMessage(error: unknown, locale: string, fallback: string): string {
  if (!(error instanceof InventoryApiError)) return fallback;
  const text = locale === 'id-ID' ? id : en;
  if (error.code === 'VERSION_CONFLICT') return text.version;
  if (error.code === 'STATE_CONFLICT')
    return error.message === 'No effective approval policy applies' ? text.policy : text.state;
  if (error.code === 'INSUFFICIENT_STOCK') return text.stock;
  if (error.code === 'VALIDATION_FAILED') return text.validation;
  if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)) return text.forbidden;
  if (error.code.startsWith('AUTH')) return text.session;
  if (error.code === 'IDEMPOTENCY_CONFLICT') return text.idempotency;
  return fallback;
}

export function useInventoryErrorMessage() {
  const { locale } = useLocale();
  return (error: unknown, fallback: string) => inventoryErrorMessage(error, locale, fallback);
}
