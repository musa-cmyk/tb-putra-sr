'use client';

import { useLocale } from '../lib/i18n';

const messages = {
  title: ['Laporan stok', 'Stock reports'],
  summary: [
    'Salinan kuantitas stok dan reservasi pada satu waktu. File privat untuk review demo.',
    'Stock quantities and reservations captured at one point in time. Private file for demo review.',
  ],
  limits: [
    'CSV maksimal 100 baris stok dan 1 MiB. Persempit pencarian bila hasil melampaui batas. Salinan lama tidak mengikuti perubahan stok berikutnya.',
    'CSV is limited to 100 stock rows and 1 MiB. Narrow the search if results exceed the limits. Earlier snapshots do not follow later stock changes.',
  ],
  loadingCatalog: ['Memuat jenis laporan.', 'Loading report types.'],
  catalogUnavailable: ['Laporan tidak dapat dimuat.', 'Reports could not be loaded.'],
  retry: ['Coba lagi', 'Retry'],
  unavailable: [
    'Laporan stok belum tersedia untuk cakupan ini.',
    'Stock reports are not available in this scope.',
  ],
  search: ['Cari SKU atau produk', 'Search SKU or product'],
  warehouse: ['ID gudang (opsional)', 'Warehouse ID (optional)'],
  includeZero: ['Sertakan saldo nol yang ada', 'Include existing zero balances'],
  anomaly: ['Hanya anomali stok negatif', 'Negative stock anomalies only'],
  generate: ['Buat CSV stok', 'Generate stock CSV'],
  result: ['Hasil laporan', 'Report result'],
  jobUnavailable: [
    'Hasil tidak tersedia atau izin berubah.',
    'The result is unavailable or permissions have changed.',
  ],
  checkAgain: ['Periksa lagi', 'Check again'],
  queued: ['Dalam antrean', 'Queued'],
  running: ['Sedang dibuat', 'Generating'],
  completed: ['Siap diunduh', 'Ready to download'],
  failed: ['Gagal — hasil belum tersedia', 'Failed — no result is available'],
  unknownStatus: ['Status belum dikenali', 'Status is not recognized'],
  asOf: ['Data per:', 'Data as of:'],
  generatedAt: ['Dibuat:', 'Generated:'],
  postingSnapshot: ['Basis pembukuan — salinan tetap', 'Posting basis — frozen snapshot'],
  emptyRows: ['Tidak ada baris stok pada filter ini.', 'No stock rows match these filters.'],
  row: ['baris stok', 'stock row'],
  rows: ['baris stok', 'stock rows'],
  download: ['Unduh CSV stok', 'Download stock CSV'],
  loadingResult: ['Memuat hasil.', 'Loading result.'],
  actionFailed: ['Tindakan belum berhasil. Coba lagi.', 'The action did not succeed. Try again.'],
  actionForbidden: [
    'Tindakan tidak diizinkan untuk laporan atau cakupan ini.',
    'This action is not permitted for this report or scope.',
  ],
  sessionExpired: [
    'Sesi berubah atau kedaluwarsa. Silakan masuk kembali.',
    'Session changed or expired. Please sign in again.',
  ],
  validation: ['Periksa kembali filter laporan.', 'Review the report filters.'],
  stateConflict: [
    'Data atau status laporan berubah. Muat ulang dan periksa kembali.',
    'Report data or state changed. Reload and review.',
  ],
  rowLimit: [
    'Hasil melebihi 100 DATA; persempit filter',
    'Results exceed 100 DATA rows; narrow the filters',
  ],
  byteLimit: ['CSV melampaui batas 1 MiB', 'CSV exceeds the 1 MiB limit'],
} as const;

export function useStockReportText() {
  const { locale } = useLocale();
  return (key: keyof typeof messages) => messages[key][locale === 'en-US' ? 1 : 0];
}
