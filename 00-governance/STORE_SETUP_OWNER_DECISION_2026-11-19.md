# Keputusan Owner — Lanjutan Pekerjaan dan Pengaturan Toko Baru (SETUP), 2026-11-19

Status: ACTIVE.

## Keputusan

| ID | Pertanyaan | Jawaban Owner |
| --- | --- | --- |
| NEXT-01 | Urutan pekerjaan berikutnya | (1) Pengaturan toko baru, (2) Cetak struk & batal transaksi, (3) Pembayaran non-tunai, (4) Pengiriman, retur, laporan. |
| NEXT-02 | Bolehkah menambah fitur baru ke kontrak API dan tabel database yang terkunci? | "Boleh, tiap PR saya cek" — hanya **menambah** (tidak mengubah/menghapus data yang ada), setiap tambahan dicatat sebagai keputusan Owner dan masuk lewat PR yang di-merge Owner. |
| NEXT-03 | Printer struk kasir | **Thermal 80 mm.** |
| NEXT-04 | Pembayaran non-tunai yang dipakai | **Transfer bank, QRIS statis, kredit/tempo.** |

## SETUP-01 — Penomoran dokumen lewat menu (DEMO-B3b, DEMO-B3d)

- `POST /api/v1/document-sequences/creation-requests` menerima `document_type` opsional:
  `PAYMENT_RECEIPT` (bawaan bila tidak diisi), `CASH_SESSION`, `PURCHASE_ORDER`, `GOODS_RECEIPT`,
  `GOODS_RECEIPT_REVERSAL`. Penomoran penjualan tetap lewat aktivasi penjualan.
- Semua jenis memakai jalur yang sama dengan struk pembayaran: diajukan admin
  (`admin.document_sequence.create`), disetujui Pemeriksa yang berbeda (wajib maker-checker),
  baru aktif setelah disetujui.
- Format nomor boleh memakai `{SEQ:n}` (nomor urut n digit, mis. `{SEQ:4}` → 0001), tepat satu
  token nomor urut, ditambah `{BR}` dan `{PERIOD}` opsional.
- Migration `000074_document_sequence_proposals.sql` hanya memperluas penjaga database migration
  000062 ke jenis dokumen di atas (format yang sudah disetujui tidak bisa diubah tanpa pengajuan
  baru, riwayat tidak bisa dihapus, dan baris harus cocok dengan persetujuannya termasuk jenis
  dokumennya). Pengajuan struk yang lama tetap sama persis. Tidak ada perubahan data, GRANT, atau
  seed.
- Menu **Admin → Penomoran dokumen**, **Metode bayar**, dan **Kas per loket** kini muncul bagi
  pemegang izinnya (halamannya sudah ada, sebelumnya tanpa menu).
- Seed demo tidak lagi menulis penomoran lewat SQL; penomoran kas, PO, penerimaan barang, dan
  pembatalannya dibuat lewat API yang sama dan disetujui Pemeriksa.

## SETUP-03 — Pemilik toko memegang semua izin kerja (DEMO-B3c)

Pertanyaan Owner (19 Nov 2026): admin bawaan toko baru hanya memegang izin akun/peran (F0-A), dan
F0-A melarang memberi izin yang tidak dipegang sendiri, sehingga peran kasir/gudang pertama tidak
bisa dibuat tanpa teknisi. Pilihan Owner: **"Akun Pemilik penuh"**.

- `tools/bootstrap-operations` kini juga menjalankan langkah `bootstrapOwnerAuthority`: peran sistem
  `BUSINESS_OWNER` ("Pemilik toko (semua izin kerja)") mendapat ALLOW untuk setiap izin di katalog
  yang belum dimilikinya, lalu diberikan kepada SYSTEM_ADMIN bawaan toko (akun Pemilik).
- Aturan F0-A tetap berlaku: Pemilik hanya bisa memberi izin yang ia pegang, dan maker-checker
  tetap melarang menyetujui pengajuan sendiri (`allow_self_approval=false`). Persetujuan tetap
  oleh orang lain (mis. Pemeriksa).
- Baris izin yang sengaja dipasang untuk peran ini (termasuk DENY) tidak pernah diubah. Menjalankan
  ulang hanya menambah izin yang baru masuk katalog, sehingga Pemilik tetap memegang semua izin
  setelah pembaruan aplikasi.
- Setiap perubahan dicatat di audit dan outbox, dan sesi Pemilik yang sedang aktif diakhiri
  (F0-A: perubahan peran mengakhiri sesi).
- Sama seperti bootstrap operasional, langkah ini ditolak untuk `APP_ENV=production`; pemasangan
  produksi tetap memakai seremoni produksi yang disetujui.

## SETUP-02 — Metode bayar dibuat lewat menu (DEMO-B3a)

- `POST /api/v1/payment-methods` (sesuai Lock API modul `master.payment_method`) dengan izin baru
  `master.payment_method.create` (migration 000075, hanya menambah katalog, tanpa grant otomatis;
  Pemilik mendapatkannya lewat SETUP-03).
- Jenis yang bisa dibuat sesuai NEXT-04: **Tunai** (`CASH`), **Transfer bank** (`BANK_TRANSFER`),
  **QRIS statis** (`QRIS`), **Kredit/tempo** (`RECEIVABLE`). Transfer dan QRIS wajib nomor
  referensi; kredit/tempo menjadi piutang.
- Pembuatan langsung (tanpa persetujuan) seperti master lain, karena metode bayar belum bisa dipakai
  di loket sebelum konteks kas loket disetujui Pemeriksa. Jika toko memasang aturan persetujuan
  untuk tindakan ini, jalur langsung ditolak (tidak dilewati).
- Kode tidak boleh ganda; pengulangan dengan kunci idempotensi yang sama tidak membuat dua kali;
  audit dan outbox dalam satu transaksi.
- Menerima pembayaran transfer/QRIS/kredit di kasir adalah tahap berikutnya ("Pembayaran
  non-tunai").
- Seed demo membuat metode Tunai lewat API ini; tidak ada lagi SQL untuk metode bayar atau
  penomoran.
