# IMP-05 — Impor data lama: piutang awal (nota lama belum lunas), 2026-12-08

Keputusan Owner 2026-12-08: piutang awal = **nota lama yang bisa dilunasi di kasir** (ikut batas
kredit dan umur piutang). Alur MCA sama seperti IMP-01..04: unggah → periksa → pratinjau →
**Pemeriksa menyetujui file** → simpan atomik → cocokkan.

## Isi

- Menu **Impor data lama** → **Piutang awal (nota lama belum lunas)** → unduh `piutang-awal.csv`.
- Satu baris = satu nota lama. Kolom: `kode_pelanggan*` (sudah ada), `no_nota*`, `tanggal_nota*`
  (31/12/2026 atau 2026-12-31), `jatuh_tempo` (kosong = tanggal nota), `sisa_piutang*` (yang belum
  dibayar), `cabang` (kode/nama; boleh kosong bila hanya satu cabang).
- Ditolak: pelanggan/cabang belum ada, tanggal tidak valid atau di masa depan, jatuh tempo sebelum
  tanggal nota, sisa 0/tidak valid, nomor nota dua kali di file, nomor nota sudah dipakai nota lain
  di cabang itu.
- Simpan: setiap baris menjadi **nota berstatus POSTED tanpa pesanan penjualan** + satu catatan
  piutang INVOICE sebesar sisanya.
  - **Bukan omzet baru**: laporan penjualan membaca nota lewat pesanannya, jadi nota lama tidak
    menambah penjualan.
  - **Kasir melunasinya dengan alur pembayaran yang sudah ada** (Pembayaran / Bayar transfer-QRIS,
    cari dengan nomor nota lama) — sebagian atau lunas; tidak ada kode pembayaran yang diubah.
  - Ikut **umur piutang** (jatuh tempo) dan **batas kredit** pelanggan (keduanya dihitung dari buku
    piutang).
  - Nota lama tidak bisa diretur atau dibatalkan lewat aplikasi (tidak punya barang/pesanan).
- Impor ulang file yang sama: "Sudah ada" (juga bila sudah dibayar sebagian). Nomor nota sama
  dengan pelanggan/jumlah lain ditolak.

## API dan database

- `import_type: OPENING_RECEIVABLE` pada rute MCA; template `GET /api/v1/migration-templates/OPENING_RECEIVABLE`.
- Migration **000110** (aditif):
  - `sales_invoices.sales_order_id` boleh kosong **hanya** bila `opening_import_row_id` terisi
    (CHECK), FK ke baris impor, satu nota per baris impor;
  - penjaga identitas nota: nota tanpa pesanan hanya sah bila dibuat POSTED/UNPAID, dibayar 0,
    sebagai bukti baris `opening_receivable` dari batch TEMPLATE yang disetujui dan sedang disimpan
    — pelanggan (kode), nomor nota, jumlah, tanggal nota dan jatuh tempo sama dengan yang dibaca
    saat file diunggah; identitasnya tidak bisa diubah;
  - pemeriksa nota POSTED: nota lama wajib punya tepat satu catatan piutang INVOICE sebesar
    nilainya, tanpa baris barang, total konsisten;
  - `import_type`/jenis baris/target diperluas (`opening_receivable` → `sales_invoices`).
- Tipe database `SalesInvoicesTable.sales_order_id` menjadi `string | null`.

## Bukti uji

- `template-import-receivable.postgres.integration.test.ts` 4/4: format tanggal; semua sel salah
  ditandai tanpa menulis; 2 nota lama tanpa pesanan, pengunggah tidak bisa menyetujui,
  rekonsiliasi MATCHED, **kasir melunasi lewat transfer dua kali (sebagian → lunas, piutang 0)**,
  impor ulang 0 baru, jumlah lain ditolak; database menolak nota tanpa pesanan yang bukan baris
  impor yang disetujui (termasuk menumpang baris impor yang sudah dipakai).
- Web `template-import.test.tsx` 6/6.
