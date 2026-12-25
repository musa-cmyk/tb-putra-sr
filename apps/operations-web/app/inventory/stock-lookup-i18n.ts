'use client';

import { useLocale } from '../lib/i18n';

const id = {
  chooseWarehouse: 'Pilih gudang',
  allWarehouses: 'Semua gudang',
  chooseReason: 'Pilih alasan',
  sameReason: 'Ikut alasan dokumen',
  chooseLocation: 'Pilih rak',
  allLocations: 'Semua rak',
  chooseUnit: 'Pilih satuan',
  searchItem: 'Cari barang',
  searchHint: 'Ketik nama atau kode barang, lalu klik barangnya untuk menambahkan.',
  needWarehouse: 'Pilih gudang dulu, baru barangnya bisa dicari.',
  searching: 'Mencari barang…',
  noItem: 'Barang tidak ditemukan di gudang ini.',
  searchAll: 'Cari di semua barang toko',
  neverStocked: 'Belum pernah ada stok di gudang ini',
  added: 'Sudah ada di daftar',
  add: 'Tambah',
  stock: 'stok',
  noLines: 'Belum ada barang. Cari lalu klik barang di atas.',
  addWhole: 'Masukkan semua barang gudang ini',
  addingWhole: 'Memuat barang gudang…',
  tooMany:
    'Barang di gudang ini lebih dari 500. Satu dokumen memuat paling banyak 500 barang; sisanya buat di dokumen berikutnya.',
  unavailable: 'Daftar pilihan tidak dapat dimuat.',
  noAccess: 'Akun ini belum diberi izin melihat daftar pilihan ini. Minta Pemilik menambahkannya.',
  retry: 'Coba lagi',
  unknown: 'Nama tidak tersedia',
  technical: 'Data teknis untuk audit',
  sku: 'Barang',
  location: 'Rak',
  unit: 'Satuan',
  remove: 'Hapus',
} as const;

type Key = keyof typeof id;

const en: Record<Key, string> = {
  chooseWarehouse: 'Choose a warehouse',
  allWarehouses: 'All warehouses',
  chooseReason: 'Choose a reason',
  sameReason: 'Same as the document reason',
  chooseLocation: 'Choose a rack',
  allLocations: 'All racks',
  chooseUnit: 'Choose a unit',
  searchItem: 'Search goods',
  searchHint: 'Type a name or code, then click the goods to add them.',
  needWarehouse: 'Choose a warehouse first, then search the goods.',
  searching: 'Searching goods…',
  noItem: 'No goods found in this warehouse.',
  searchAll: 'Search all store goods',
  neverStocked: 'Never stocked in this warehouse',
  added: 'Already in the list',
  add: 'Add',
  stock: 'stock',
  noLines: 'No goods yet. Search and click goods above.',
  addWhole: 'Add all goods of this warehouse',
  addingWhole: 'Loading warehouse goods…',
  tooMany:
    'This warehouse holds more than 500 goods. One document holds at most 500; put the rest in the next document.',
  unavailable: 'The choices could not be loaded.',
  noAccess: 'This account may not read these choices yet. Ask the Owner to grant access.',
  retry: 'Retry',
  unknown: 'Name unavailable',
  technical: 'Technical data for audit',
  sku: 'Goods',
  location: 'Rack',
  unit: 'Unit',
  remove: 'Remove',
};

export function useStockLookupText() {
  const { locale } = useLocale();
  const catalog = locale === 'id-ID' ? id : en;
  return (key: Key) => catalog[key];
}

const statusId: Record<string, string> = {
  DRAFT: 'Konsep',
  COUNTING: 'Sedang dihitung',
  REVIEW: 'Sedang diperiksa',
  PENDING: 'Menunggu persetujuan',
  PENDING_APPROVAL: 'Menunggu persetujuan',
  IN_REVIEW: 'Sedang ditinjau',
  APPROVED: 'Disetujui',
  REJECTED: 'Ditolak',
  RETURNED: 'Dikembalikan',
  EXPIRED: 'Kedaluwarsa',
  POSTED: 'Sudah dibukukan',
  CANCELLED: 'Dibatalkan',
  REQUESTED: 'Diajukan',
  PICKING: 'Sedang disiapkan',
  SHIPPED: 'Dikirim sebagian',
  IN_TRANSIT: 'Dalam perjalanan',
  PARTIAL_RECEIVED: 'Diterima sebagian',
  RECEIVED: 'Sudah diterima',
  COMPLETED: 'Selesai',
  OPEN: 'Belum selesai',
  RESOLVED: 'Sudah selesai',
  SHORT_RECEIPT: 'Barang kurang',
  OVER_RECEIPT: 'Barang lebih',
  DAMAGED: 'Barang rusak',
  WRONG_ITEM: 'Barang salah',
  OTHER: 'Lainnya',
  CONFIRM_SHORTAGE: 'Pastikan barang memang kurang',
  ACCEPT_TO_QUARANTINE: 'Terima ke tempat karantina',
  RECORD_DISPOSITION: 'Catat penanganan barang',
  RECONCILED: 'Cocok',
  MISMATCH: 'Tidak cocok',
};
const statusEn: Record<string, string> = {
  DRAFT: 'Draft',
  COUNTING: 'Counting',
  REVIEW: 'In review',
  PENDING: 'Awaiting approval',
  PENDING_APPROVAL: 'Awaiting approval',
  IN_REVIEW: 'In review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  RETURNED: 'Returned',
  EXPIRED: 'Expired',
  POSTED: 'Posted',
  CANCELLED: 'Cancelled',
  REQUESTED: 'Requested',
  PICKING: 'Picking',
  SHIPPED: 'Partly shipped',
  IN_TRANSIT: 'In transit',
  PARTIAL_RECEIVED: 'Partly received',
  RECEIVED: 'Received',
  COMPLETED: 'Completed',
  OPEN: 'Open',
  RESOLVED: 'Resolved',
  SHORT_RECEIPT: 'Goods missing',
  OVER_RECEIPT: 'Too many goods',
  DAMAGED: 'Goods damaged',
  WRONG_ITEM: 'Wrong goods',
  OTHER: 'Other',
  CONFIRM_SHORTAGE: 'Confirm the shortage',
  ACCEPT_TO_QUARANTINE: 'Accept to quarantine',
  RECORD_DISPOSITION: 'Record the disposition',
  RECONCILED: 'Matched',
  MISMATCH: 'Not matched',
};

/** Readable stock document status; an unknown status is shown as the server sent it. */
export function useStockStatus() {
  const { locale } = useLocale();
  const catalog = locale === 'id-ID' ? statusId : statusEn;
  return (status: string) => catalog[status] ?? status;
}

const movementId: Record<string, string> = {
  OPENING_BALANCE: 'Stok awal',
  ADJUSTMENT_IN: 'Penyesuaian masuk',
  ADJUSTMENT_OUT: 'Penyesuaian keluar',
  OPNAME_VARIANCE: 'Selisih opname',
  TRANSFER_OUT: 'Transfer keluar',
  TRANSFER_IN: 'Transfer masuk',
  PURCHASE_RECEIPT: 'Barang datang',
  PURCHASE_RETURN: 'Retur ke pemasok',
  SALE_ISSUE: 'Terjual',
  SALES_RETURN_SELLABLE: 'Retur pelanggan, layak jual',
  SALES_RETURN_DAMAGED: 'Retur pelanggan, rusak',
  WRITE_OFF: 'Dihapus dari stok',
  REVERSAL: 'Pembatalan',
};
const movementEn: Record<string, string> = {
  OPENING_BALANCE: 'Opening stock',
  ADJUSTMENT_IN: 'Adjustment in',
  ADJUSTMENT_OUT: 'Adjustment out',
  OPNAME_VARIANCE: 'Stock count difference',
  TRANSFER_OUT: 'Transfer out',
  TRANSFER_IN: 'Transfer in',
  PURCHASE_RECEIPT: 'Goods received',
  PURCHASE_RETURN: 'Return to supplier',
  SALE_ISSUE: 'Sold',
  SALES_RETURN_SELLABLE: 'Customer return, sellable',
  SALES_RETURN_DAMAGED: 'Customer return, damaged',
  WRITE_OFF: 'Written off',
  REVERSAL: 'Reversal',
};

/** Readable stock movement; an unknown movement is shown as the server sent it. */
export function useStockMovement() {
  const { locale } = useLocale();
  const catalog = locale === 'id-ID' ? movementId : movementEn;
  return (movement: string) => catalog[movement] ?? movement;
}

const sourceId: Record<string, string> = {
  SALES_INVOICE: 'Penjualan',
  SALES_ORDER_VOID: 'Pembatalan penjualan',
  SALES_RETURN_RECEIPT: 'Retur pelanggan',
  DELIVERY_DISPATCH: 'Pengiriman berangkat',
  DELIVERY_COMPLETION: 'Pengiriman sampai',
  DELIVERY_RETURN: 'Barang kiriman kembali',
  GOODS_RECEIPT: 'Barang datang',
  GOODS_RECEIPT_REVERSAL: 'Pembatalan barang datang',
  PURCHASE_RETURN: 'Retur ke pemasok',
  STOCK_ADJUSTMENT: 'Penyesuaian stok',
  STOCK_OPNAME: 'Stok opname',
  TRANSFER_DISPATCH: 'Transfer dikirim',
  TRANSFER_RECEIPT: 'Transfer diterima',
  TRANSFER_DISCREPANCY: 'Selisih transfer',
  MIGRATION_BATCH: 'Impor data awal',
};
const sourceEn: Record<string, string> = {
  SALES_INVOICE: 'Sale',
  SALES_ORDER_VOID: 'Voided sale',
  SALES_RETURN_RECEIPT: 'Customer return',
  DELIVERY_DISPATCH: 'Delivery departed',
  DELIVERY_COMPLETION: 'Delivery arrived',
  DELIVERY_RETURN: 'Delivery goods returned',
  GOODS_RECEIPT: 'Goods received',
  GOODS_RECEIPT_REVERSAL: 'Reversed goods receipt',
  PURCHASE_RETURN: 'Return to supplier',
  STOCK_ADJUSTMENT: 'Stock adjustment',
  STOCK_OPNAME: 'Stock count',
  TRANSFER_DISPATCH: 'Transfer dispatched',
  TRANSFER_RECEIPT: 'Transfer received',
  TRANSFER_DISCREPANCY: 'Transfer discrepancy',
  MIGRATION_BATCH: 'Initial data import',
};

/** Document types the server writes to the stock ledger. */
export const stockSourceTypes = Object.keys(sourceId);

/** Readable source document; an unknown type is shown as the server sent it. */
export function useStockSource() {
  const { locale } = useLocale();
  const catalog = locale === 'id-ID' ? sourceId : sourceEn;
  return (type: string) => catalog[type] ?? type;
}
