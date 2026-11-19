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
