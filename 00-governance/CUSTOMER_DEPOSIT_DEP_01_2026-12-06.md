# DEP-01 — Setoran deposit pelanggan, 2026-12-06

Dasar: keputusan Owner 2026-12-04 nomor 3 ("deposit perlu") dan 2026-12-06 (rekomendasi deposit
disetujui). Kontrak: BR-05.03, BR-05.08, Lock API PAY-09, Lock Database `customer_deposit_ledger`
(sudah ada sejak 000059 dengan penjaga saldo tidak minus dan tidak bisa diubah).

## Rekomendasi yang disetujui Owner

1. Setor deposit di kasir, hanya pelanggan terdaftar; tunai (masuk laci) atau transfer/QRIS
   dengan nomor referensi. **← DEP-01 (ini)**
2. Pakai deposit sebagai cara bayar di kasir, bisa digabung tunai, saldo tidak boleh minus.
   (DEP-02, berikutnya)
3. Tarik deposit wajib disetujui Pemeriksa; tunai dari laci atau transfer balik. (DEP-03)
4. Uang retur boleh dimasukkan ke deposit bila pelanggan memilih. (DEP-04)
5. Tanpa bunga/kedaluwarsa; saldo tidak bisa diedit, koreksi hanya lewat persetujuan.

## Isi DEP-01

- `GET /api/v1/customers/{customerId}/deposits` (izin `finance.deposit.read`): saldo dan 50
  riwayat terakhir.
- `POST /api/v1/customers/{customerId}/deposits/topups` (izin `finance.deposit.topup`,
  Idempotency-Key): di loket terpilih, dengan cara bayar yang **aktif di loket itu** (CASH,
  BANK_TRANSFER, QRIS). Tunai masuk **laci kas kasir sendiri** di loket itu (gerakan kas
  `DEPOSIT_TOPUP`); non-tunai wajib nomor referensi (sekali per cara bayar). Sekali dan atomik:
  catatan setoran, buku deposit `TOPUP`, kas, audit `finance.deposit.topped_up`, outbox.
- **Tutup kas mengenali setoran deposit tunai.**
- Layar Master → Pelanggan → rincian: bagian **Deposit (uang titipan)** dengan saldo, riwayat dan
  form **Simpan setoran**.

## Database (migration 000099, aditif)

Izin katalog `finance.deposit.read` dan `finance.deposit.topup` (tanpa grant produksi); tabel
`customer_deposit_topups` (tidak bisa diubah/dihapus); pemeriksaan saat commit: satu entri `TOPUP`
sebesar setoran, dan untuk tunai satu gerakan kas sebesar setoran; entri `TOPUP` wajib punya
catatan setorannya.

## Demo (bukan produksi)

Kasir demo: `finance.deposit.read/topup`; Pemilik demo: `finance.deposit.read`.

## Bukti uji

- PostgreSQL `sales-return.postgres.integration.test.ts` uji 15: tanpa izin ditolak; tunai tanpa
  laci ditolak; tunai → saldo dan laci bertambah, ulang aman; transfer tanpa referensi ditolak,
  referensi ganda ditolak; database menolak saldo minus dan mengubah riwayat; kas tetap bisa
  ditutup. 18/18.
- Web `customer-deposit.test.tsx` 2/2; kontrak 46/46.
