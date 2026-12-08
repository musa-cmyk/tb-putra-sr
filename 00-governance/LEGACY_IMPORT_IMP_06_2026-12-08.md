# IMP-06 — Impor data lama: pemasok dan utang awal ke pemasok, 2026-12-08

Langkah terakhir urutan impor data lama (no.44). Alur MCA sama seperti IMP-01..05: unggah →
periksa → pratinjau → **Pemeriksa menyetujui file** → simpan atomik → cocokkan.

## Pemasok (`pemasok.csv`)

- Kolom: `kode_pemasok*`, `nama*`, `telepon`, `email`, `alamat`, `kota`, `tempo_bayar_hari`
  (kosong = 0, maksimal 365). NPWP tidak ada di template (data sensitif diisi di aplikasi).
- Ditolak: kode kosong/berulang/sudah dipakai, telepon/email tidak valid, nama atau telepon
  berulang di file, dan **mirip pemasok yang sudah ada** (nama sama atau telepon sama) — tidak
  pernah digabung otomatis.
- Simpan lewat layanan Master pemasok (izin `master.supplier.create` bagi yang menyimpan), alamat
  masuk ke alamat pemasok; identitas eksternal `TEMPLATE` membuat impor ulang tidak dobel.

## Utang awal (`utang-awal.csv`)

- Satu baris = satu faktur lama dari pemasok yang belum lunas. Kolom: `kode_pemasok*` (sudah ada),
  `no_faktur*`, `tanggal_faktur*`, `jatuh_tempo` (kosong = tanggal faktur), `sisa_utang*`,
  `cabang` (boleh kosong bila satu cabang).
- Ditolak: pemasok/cabang belum ada, tanggal tidak valid/di masa depan, jatuh tempo sebelum tanggal
  faktur, jumlah tidak valid/0, faktur yang sama dua kali, nomor faktur sudah dipakai tagihan lain
  pemasok itu.
- Simpan: faktur pemasok **tanpa PO dan tanpa baris barang** (MATCHED) lalu dibukukan lewat layanan
  tagihan pemasok yang sudah ada (satu catatan hutang INVOICE). Muncul di **Pembelian → Hutang &
  bayar pemasok** dan dibayar dengan alur pembayaran pemasok yang sudah ada (tunai/transfer,
  sebagian/lunas). Stok tidak berubah.
- Impor ulang = "Sudah ada" (juga bila sudah dibayar sebagian); jumlah lain ditolak.

## API dan database

- `import_type: SUPPLIER` dan `OPENING_PAYABLE` pada rute MCA; template
  `GET /api/v1/migration-templates/{SUPPLIER|OPENING_PAYABLE}`.
- Migration **000111** (aditif):
  - jenis impor/baris/target dan identitas eksternal diperluas (`supplier` → `suppliers`,
    `opening_payable` → `supplier_invoices`), penjaga pasangan jenis↔tabel diperbarui;
  - `supplier_invoices.opening_import_row_id` (FK ke baris impor, unik, hanya untuk faktur tanpa PO
    dan MATCHED; ikut dijaga tidak bisa diubah oleh penjaga fakta komersial yang sudah ada);
  - penjaga: faktur lama hanya sah sebagai bukti baris `opening_payable` dari batch TEMPLATE yang
    disetujui dan sedang disimpan — pemasok (kode), nomor faktur, jumlah, tanggal faktur dan jatuh
    tempo sama dengan yang dibaca saat file diunggah; faktur lama tidak boleh diberi baris barang.
- `PurchasingKernel.command` dan `SupplierService.save` bisa ikut transaksi impor (perilaku lain
  tidak berubah). Demo: Pemilik diberi `master.supplier.create` (seed demo perlu dijalankan ulang).

## Bukti uji

- `template-import-payable.postgres.integration.test.ts` 2/2: pemasok (sel salah, berulang, mirip
  pemasok lama, alamat/tempo tersimpan, rekonsiliasi MATCHED, impor ulang 0 baru); utang awal (sel
  salah ditandai, 2 faktur lama tanpa PO, **dibayar sebagian lewat alur bayar pemasok yang sudah
  ada**, impor ulang 0 baru, database menolak faktur lama tanpa baris impor yang cocok).
- Web `template-import.test.tsx` 7/7.
