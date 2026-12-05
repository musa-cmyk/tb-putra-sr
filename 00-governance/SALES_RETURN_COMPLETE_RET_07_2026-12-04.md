# RET-07 — Barang retur harus dibawa lengkap; retur yang barangnya tidak dibawa dibatalkan, 2026-12-04

Dasar: keputusan Owner 2026-12-04 nomor 1 (`OWNER_DECISION_2026-12-04.md`): "pelanggan harus
membawa semua barangnya, jika tidak maka tidak diterima". Mengubah perilaku penerimaan barang
retur dari `SALES_RETURN_RECEIVE_RET_04_05_2026-12-03.md` (yang sebelumnya boleh bertahap).

## Isi

- `POST /api/v1/sales-returns/{id}/receive`: satu penerimaan harus mencakup **seluruh jumlah**
  setiap barang retur (layak jual + rusak = jumlah retur). Bila ada barang yang kurang, ditolak
  `422 RETURN_INCOMPLETE` dengan pesan barang mana yang kurang. Retur langsung **RECEIVED**.
- `POST /api/v1/sales-returns/{id}/cancel` (izin `return.sales.create`, Idempotency-Key,
  `expected_version`, **catatan wajib**): retur yang sudah disetujui tetapi barangnya tidak
  dibawa semua dibatalkan. Belum ada barang diterima, jadi **stok dan uang tidak bergerak**;
  jumlahnya bebas untuk pengajuan baru. Audit `sales.return.cancelled`.
- Migration 000094: penerimaan baru selalu berstatus akhir RECEIVED (`NOT VALID`, baris lama
  tetap terbaca); penjaga status retur menambah transisi APPROVED → CANCELLED hanya bila belum
  ada penerimaan.
- Layar Penjualan → Retur: petunjuk "pelanggan harus membawa semua barang retur"; jumlah kurang
  ditolak di layar; tombol **Batalkan** pada retur yang disetujui, dengan alasan wajib.

## Bukti uji

- PostgreSQL usaha `sales-return.postgres.integration.test.ts`: terima 2 dari 3 ditolak; terima
  2 layak jual + 1 rusak sekaligus → RECEIVED, stok gudang +2, barang rusak di lokasi barang rusak
  cabang, modal Rp7,00; retur yang masih menunggu Pemeriksa tidak bisa dibatalkan; tanpa izin
  ditolak; versi lama ditolak; batal → CANCELLED, ulang dengan kunci sama sama hasilnya, stok
  tidak berubah, terima setelah batal ditolak; database menolak membatalkan retur yang sudah
  diterima. Hasil lengkap dicatat di badan PR.
- Web `sales-returns.test.tsx` 7/7.
