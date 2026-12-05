'use client';

import { useLocale } from '../../lib/i18n';

const messages = {
  title: ['Impor demo Product/SKU', 'Product/SKU demo import'],
  eyebrow: ['Data sintetis lokal', 'Local synthetic data'],
  guidance: [
    'Gunakan JSON UTF-8 maksimal 1 MiB dan 100 baris. Tinjau hasil, minta persetujuan pemeriksa lain, lalu simpan dan cocokkan hasilnya. File dan laporan hanya tersedia bagi pengguna yang berizin.',
    'Use UTF-8 JSON up to 1 MiB and 100 rows. Review the results, request approval from another reviewer, then commit and reconcile. Files and reports are available only to authorized users.',
  ],
  unavailable: [
    'Data impor belum tersedia. Periksa sesi dan konfigurasi demo.',
    'Import data is unavailable. Check the session and demo configuration.',
  ],
  create: ['Buat batch demo', 'Create demo batch'],
  reload: ['Muat ulang', 'Reload'],
  batch: ['Batch impor', 'Import batch'],
  selectBatch: ['Pilih batch', 'Select a batch'],
  detail: ['Detail batch', 'Batch details'],
  version: ['Versi', 'Version'],
  batchWord: ['Batch', 'Batch'],
  file: ['File JSON sintetis', 'Synthetic JSON file'],
  upload: ['Unggah dan pindai', 'Upload and scan'],
  map: ['Siapkan pemetaan', 'Prepare mapping'],
  validate: ['Periksa dan ajukan tinjauan', 'Validate and request review'],
  checkFile: ['Periksa ulang file yang diunggah', 'Recheck uploaded file'],
  validatingSource: ['Pemeriksaan sumber sedang berjalan.', 'Source validation is in progress.'],
  approval: [
    'Buka antrean persetujuan untuk meninjau pengajuan',
    'Open the approval queue to review the request',
  ],
  commit: ['Simpan Product/SKU yang disetujui', 'Commit approved Product/SKU'],
  reconcile: ['Cocokkan hasil impor', 'Reconcile import results'],
  rows: ['Hasil pemeriksaan baris', 'Row validation results'],
  preview: ['Pratinjau hasil pemeriksaan', 'Validation preview'],
  source: ['Sumber', 'Source'],
  type: ['Jenis', 'Type'],
  codeName: ['Kode / nama', 'Code / name'],
  result: ['Hasil', 'Result'],
  issues: ['Masalah', 'Issues'],
  product: ['Produk', 'Product'],
  sku: ['SKU', 'SKU'],
  valid: ['Sah', 'Valid'],
  needsCorrection: ['Perlu perbaikan', 'Needs correction'],
  generateReport: ['Buat laporan CSV privat', 'Generate private CSV report'],
  reportFailed: [
    'Laporan belum berhasil. Periksa kapasitas dan ketersediaan pemindai sebelum membuat laporan kembali.',
    'The report did not succeed. Check capacity and scanner availability before generating it again.',
  ],
  download: ['Unduh laporan CSV', 'Download CSV report'],
  draft: ['Konsep', 'Draft'],
  uploaded: ['File diunggah', 'File uploaded'],
  mapped: ['Pemetaan siap', 'Mapping ready'],
  validating: ['Sedang diperiksa', 'Validating'],
  validated: ['Hasil pemeriksaan tersedia', 'Validation results available'],
  needsReview: ['Menunggu pemeriksa', 'Awaiting review'],
  approved: ['Disetujui', 'Approved'],
  committing: ['Sedang disimpan', 'Committing'],
  committed: ['Tersimpan', 'Committed'],
  reconciling: ['Sedang direkonsiliasi', 'Reconciling'],
  reconciled: ['Rekonsiliasi tersedia', 'Reconciliation available'],
  failed: ['Gagal', 'Failed'],
  cancelled: ['Dibatalkan', 'Cancelled'],
  superseded: ['Digantikan', 'Superseded'],
  validationError: [
    'File atau isian belum memenuhi aturan demo.',
    'The file or fields do not meet the demo rules.',
  ],
  fileInvalid: [
    'Pilih file JSON berukuran 1 byte sampai 1 MiB.',
    'Choose a JSON file between 1 byte and 1 MiB.',
  ],
  actionFailed: ['Tindakan belum berhasil.', 'The action did not succeed.'],
  actionForbidden: [
    'Tindakan tidak diizinkan untuk batch atau cakupan ini.',
    'This action is not permitted for this batch or scope.',
  ],
  sessionExpired: [
    'Sesi berubah atau kedaluwarsa. Silakan masuk kembali.',
    'Session changed or expired. Please sign in again.',
  ],
  conflict: [
    'Status atau versi batch berubah. Muat ulang dan periksa kembali.',
    'The batch state or version changed. Reload and review.',
  ],
} as const;

export function useMigrationText() {
  const { locale } = useLocale();
  return (key: keyof typeof messages) => messages[key][locale === 'en-US' ? 1 : 0];
}
