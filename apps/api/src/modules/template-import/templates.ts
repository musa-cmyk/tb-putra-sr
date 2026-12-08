// IMP-01: import templates. Column names are what the store fills in; a column marked required
// must be present in the header and filled on every row.
export type TemplateColumn = { name: string; required: boolean; example: string; help: string };
export type ImportTemplate = {
  importType: 'CUSTOMER';
  entityType: 'customer';
  targetTable: 'customers';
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

export const TEMPLATES: Record<string, ImportTemplate> = { CUSTOMER: CUSTOMER_TEMPLATE };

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
