// IMP-01: import templates. Column names are what the store fills in; a column marked required
// must be present in the header and filled on every row.
export type TemplateColumn = { name: string; required: boolean; example: string; help: string };
export type ImportTemplate = {
  importType:
    | 'CUSTOMER'
    | 'PRODUCT'
    | 'OPENING_STOCK'
    | 'OPENING_DEPOSIT'
    | 'OPENING_RECEIVABLE'
    | 'SUPPLIER'
    | 'OPENING_PAYABLE';
  /** migration_mappings entity of the template's mapping profile. */
  entityType:
    | 'customer'
    | 'product_sku'
    | 'opening_stock'
    | 'opening_deposit'
    | 'opening_receivable'
    | 'supplier'
    | 'opening_payable';
  targetTable:
    | 'customers'
    | 'product_skus'
    | 'inventory_postings'
    | 'customer_deposit_ledger'
    | 'sales_invoices'
    | 'suppliers'
    | 'supplier_invoices';
  fileName: string;
  title: string;
  columns: TemplateColumn[];
};

export const CUSTOMER_TEMPLATE: ImportTemplate = {
  importType: 'CUSTOMER',
  entityType: 'customer',
  targetTable: 'customers',
  fileName: 'pelanggan.csv',
  title: 'Pelanggan',
  columns: [
    {
      name: 'kode_pelanggan',
      required: true,
      example: 'PLG-0001',
      help: 'Kode pelanggan dari sistem lama; unik, dipakai untuk menelusuri asal data.',
    },
    { name: 'nama', required: true, example: 'Toko Maju Jaya', help: 'Nama pelanggan.' },
    {
      name: 'jenis_pelanggan',
      required: true,
      example: 'UMUM',
      help: 'Kode jenis pelanggan yang sudah ada di Master → Jenis pelanggan.',
    },
    { name: 'alias', required: false, example: 'Pak Budi', help: 'Nama panggilan (boleh kosong).' },
    { name: 'telepon', required: false, example: '081234567890', help: 'Nomor telepon/WA.' },
    { name: 'email', required: false, example: '', help: 'Email (boleh kosong).' },
    {
      name: 'alamat',
      required: false,
      example: 'Jl. Raya Sambi No. 1',
      help: 'Alamat utama; disimpan sebagai alamat antar utama.',
    },
    { name: 'kota', required: false, example: 'Boyolali', help: 'Kota/kabupaten.' },
    { name: 'provinsi', required: false, example: 'Jawa Tengah', help: 'Provinsi.' },
    { name: 'kode_pos', required: false, example: '57376', help: 'Kode pos.' },
  ],
};

// IMP-02: one row per SKU (a product with several SKUs repeats its product columns).
export const PRODUCT_TEMPLATE: ImportTemplate = {
  importType: 'PRODUCT',
  entityType: 'product_sku',
  targetTable: 'product_skus',
  fileName: 'barang.csv',
  title: 'Barang',
  columns: [
    {
      name: 'kode_barang',
      required: true,
      example: 'SMN-TR',
      help: 'Kode barang dari sistem lama; unik. Barang dengan beberapa SKU memakai kode yang sama.',
    },
    { name: 'nama_barang', required: true, example: 'Semen Tiga Roda', help: 'Nama barang.' },
    {
      name: 'kategori',
      required: true,
      example: 'SEMEN',
      help: 'Kode atau nama kategori yang sudah ada di Master → Kategori.',
    },
    {
      name: 'merek',
      required: false,
      example: 'TIGA RODA',
      help: 'Kode atau nama merek yang sudah ada (boleh kosong).',
    },
    { name: 'alias', required: false, example: 'Semen TR', help: 'Nama lain (boleh kosong).' },
    {
      name: 'bisa_diretur',
      required: false,
      example: 'ya',
      help: 'ya/tidak; kosong = ya.',
    },
    {
      name: 'sku',
      required: true,
      example: 'SMN-TR-50',
      help: 'Kode SKU (varian/ukuran); unik.',
    },
    {
      name: 'satuan',
      required: true,
      example: 'SAK',
      help: 'Kode atau nama satuan dasar yang sudah ada di Master → Satuan.',
    },
    {
      name: 'harga_jual',
      required: false,
      example: '65000',
      help: 'Harga jual per satuan dasar, tanpa "Rp" (boleh 65.000 atau 65000). Kosong = tanpa harga.',
    },
    {
      name: 'harga_minimum',
      required: false,
      example: '',
      help: 'Batas bawah harga tanpa izin. Kosong = sama dengan harga jual.',
    },
    {
      name: 'daftar_harga',
      required: false,
      example: 'UMUM',
      help: 'Kode daftar harga tujuan; wajib bila harga_jual diisi.',
    },
    {
      name: 'stok_minimum',
      required: false,
      example: '20',
      help: 'Aplikasi memberi tanda "stok menipis" bila stok di bawah angka ini. Dalam satuan dasar. Kosong = tidak dipantau.',
    },
  ],
};

// IMP-03: one row per SKU per warehouse location, quantity in the SKU's base unit.
export const OPENING_STOCK_TEMPLATE: ImportTemplate = {
  importType: 'OPENING_STOCK',
  entityType: 'opening_stock',
  targetTable: 'inventory_postings',
  fileName: 'stok-awal.csv',
  title: 'Stok awal',
  columns: [
    {
      name: 'sku',
      required: true,
      example: 'SMN-TR-50',
      help: 'Kode SKU yang sudah ada (impor barang dulu).',
    },
    {
      name: 'lokasi',
      required: true,
      example: 'GDG-UTAMA',
      help: 'Kode atau nama lokasi gudang yang sudah ada.',
    },
    {
      name: 'jumlah',
      required: true,
      example: '120',
      help: 'Jumlah dalam satuan dasar SKU (mis. 120 atau 1,5). Titik ribuan boleh: 1.500.',
    },
    {
      name: 'harga_pokok',
      required: false,
      example: '58000',
      help: 'Modal per satuan dasar, tanpa "Rp". Kosong = modal belum diketahui (laba barang ini belum dihitung).',
    },
  ],
};

// IMP-04: one row per customer, the deposit balance the store holds for them.
export const OPENING_DEPOSIT_TEMPLATE: ImportTemplate = {
  importType: 'OPENING_DEPOSIT',
  entityType: 'opening_deposit',
  targetTable: 'customer_deposit_ledger',
  fileName: 'deposit-awal.csv',
  title: 'Deposit awal',
  columns: [
    {
      name: 'kode_pelanggan',
      required: true,
      example: 'PLG-0001',
      help: 'Kode pelanggan yang sudah ada (impor pelanggan dulu).',
    },
    {
      name: 'saldo_deposit',
      required: true,
      example: '250000',
      help: 'Sisa deposit (uang titipan) pelanggan, tanpa "Rp" (boleh 250.000).',
    },
  ],
};

// IMP-05: one row per old unpaid invoice (only its remaining amount).
export const OPENING_RECEIVABLE_TEMPLATE: ImportTemplate = {
  importType: 'OPENING_RECEIVABLE',
  entityType: 'opening_receivable',
  targetTable: 'sales_invoices',
  fileName: 'piutang-awal.csv',
  title: 'Piutang awal',
  columns: [
    {
      name: 'kode_pelanggan',
      required: true,
      example: 'PLG-0001',
      help: 'Kode pelanggan yang sudah ada (impor pelanggan dulu).',
    },
    {
      name: 'no_nota',
      required: true,
      example: 'NOTA-LAMA-0123',
      help: 'Nomor nota lama; kasir memakai nomor ini saat menerima pelunasan.',
    },
    {
      name: 'tanggal_nota',
      required: true,
      example: '15/11/2026',
      help: 'Tanggal nota (31/12/2026 atau 2026-12-31).',
    },
    {
      name: 'jatuh_tempo',
      required: false,
      example: '15/12/2026',
      help: 'Batas bayar; kosong = sama dengan tanggal nota.',
    },
    {
      name: 'sisa_piutang',
      required: true,
      example: '1500000',
      help: 'Sisa yang belum dibayar, tanpa "Rp" (boleh 1.500.000).',
    },
    {
      name: 'cabang',
      required: false,
      example: '',
      help: 'Kode atau nama cabang nota; boleh kosong bila toko hanya punya satu cabang.',
    },
  ],
};

// IMP-06: one row per supplier.
export const SUPPLIER_TEMPLATE: ImportTemplate = {
  importType: 'SUPPLIER',
  entityType: 'supplier',
  targetTable: 'suppliers',
  fileName: 'pemasok.csv',
  title: 'Pemasok',
  columns: [
    { name: 'kode_pemasok', required: true, example: 'SUP-001', help: 'Kode pemasok; unik.' },
    { name: 'nama', required: true, example: 'CV Semen Jaya', help: 'Nama pemasok.' },
    { name: 'telepon', required: false, example: '0271 123456', help: 'Boleh kosong.' },
    { name: 'email', required: false, example: '', help: 'Boleh kosong.' },
    { name: 'alamat', required: false, example: 'Jl. Raya Solo 10', help: 'Boleh kosong.' },
    { name: 'kota', required: false, example: 'Surakarta', help: 'Boleh kosong.' },
    {
      name: 'tempo_bayar_hari',
      required: false,
      example: '30',
      help: 'Lama tempo bayar (hari); kosong = 0.',
    },
  ],
};

// IMP-06: one row per old unpaid supplier invoice (only its remaining amount).
export const OPENING_PAYABLE_TEMPLATE: ImportTemplate = {
  importType: 'OPENING_PAYABLE',
  entityType: 'opening_payable',
  targetTable: 'supplier_invoices',
  fileName: 'utang-awal.csv',
  title: 'Utang awal',
  columns: [
    {
      name: 'kode_pemasok',
      required: true,
      example: 'SUP-001',
      help: 'Kode pemasok yang sudah ada (impor pemasok dulu).',
    },
    {
      name: 'no_faktur',
      required: true,
      example: 'INV-778',
      help: 'Nomor faktur/tagihan dari pemasok.',
    },
    {
      name: 'tanggal_faktur',
      required: true,
      example: '20/11/2026',
      help: 'Tanggal faktur (31/12/2026 atau 2026-12-31).',
    },
    {
      name: 'jatuh_tempo',
      required: false,
      example: '20/12/2026',
      help: 'Batas bayar; kosong = sama dengan tanggal faktur.',
    },
    {
      name: 'sisa_utang',
      required: true,
      example: '4500000',
      help: 'Sisa yang belum dibayar ke pemasok, tanpa "Rp" (boleh 4.500.000).',
    },
    {
      name: 'cabang',
      required: false,
      example: '',
      help: 'Kode atau nama cabang; boleh kosong bila toko hanya punya satu cabang.',
    },
  ],
};

export const TEMPLATES: Record<string, ImportTemplate> = {
  CUSTOMER: CUSTOMER_TEMPLATE,
  PRODUCT: PRODUCT_TEMPLATE,
  OPENING_STOCK: OPENING_STOCK_TEMPLATE,
  OPENING_DEPOSIT: OPENING_DEPOSIT_TEMPLATE,
  OPENING_RECEIVABLE: OPENING_RECEIVABLE_TEMPLATE,
  SUPPLIER: SUPPLIER_TEMPLATE,
  OPENING_PAYABLE: OPENING_PAYABLE_TEMPLATE,
};

/** The template as a CSV file (semicolon, Excel Indonesia) with a header and one example row. */
export function templateCsv(t: ImportTemplate): string {
  const cell = (v: string) => (/[;"\n]/u.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return (
    '﻿' +
    t.columns.map((c) => c.name).join(';') +
    '\r\n' +
    t.columns.map((c) => cell(c.example)).join(';') +
    '\r\n'
  );
}
