# AP-02 — Hutang dan pembayaran ke pemasok, 2026-12-04

Dasar: keputusan Owner 2026-12-04 nomor 2 (hutang supplier dibuat sekarang). Kontrak: Lock API
PUR-14/15, PAYB-02, AC-PAYB-01-03/05, Lock Database `supplier_payments`,
`supplier_payment_allocations`, `payable_ledger`. Lanjutan AP-01
(`SUPPLIER_PAYABLE_AP_01_2026-12-04.md`).

## Isi

- `GET /api/v1/payables` (izin `payable.payment.read`): tagihan pemasok yang sudah dibukukan dan
  masih ada sisa hutang, jatuh tempo terlama dulu, dengan jumlah hari lewat jatuh tempo dan total
  sisa hutang. Hanya cabang yang boleh dilihat.
- `POST /api/v1/supplier-payments` (izin `payable.payment.create`): draf pembayaran dengan alokasi
  ke tagihan (pemasok dan cabang sama, tidak melebihi sisa). Cara bayar **tunai** atau **transfer
  bank** (rekening toko + nomor referensi wajib). Belum ada uang/hutang bergerak.
- `POST /api/v1/supplier-payments/{id}/post` (izin `payable.payment.post`, `expected_version`):
  dibukukan sekali. Sisa hutang diperiksa ulang; buku hutang PAYMENT per alokasi, sisa tagihan
  turun; tunai keluar dari **laci kas pembayar sendiri** yang terbuka di cabang itu (uang laci
  harus cukup) sebagai gerakan kas `SUPPLIER_PAYMENT`; transfer mencatat rekening dan referensi
  (referensi sekali per rekening). Ulang dengan kunci sama aman.
- Tutup kas mengenali pembayaran pemasok tunai.
- Layar Pembelian → **Hutang & bayar pemasok**: daftar sisa hutang, tombol **Bayar** per pemasok,
  isi jumlah per tagihan, cara bayar, rekening/referensi.

## Database (migration 000097, aditif)

Izin katalog `payable.payment.read/create/post` (tanpa grant produksi), tabel
`supplier_payments` dan `supplier_payment_allocations` dengan penjaga (alokasi tidak bisa
diubah; pembayaran hanya DRAFT → POSTED/CANCELLED), dan pemeriksaan saat commit: total = jumlah
alokasi = buku hutang; tunai = satu gerakan kas sebesar total.

## Asumsi yang perlu diketahui Owner

- Pembayaran pemasok **tanpa persetujuan Pemeriksa** (kontrak tidak mewajibkan). Bila Owner
  ingin batas nilai yang perlu persetujuan, itu perubahan terpisah (BR-08.11 CONFIG).
- Orang yang sama boleh membuat dan membukukan pembayaran.
- Uang muka ke pemasok (bayar sebelum ada tagihan) belum ada.

## Demo (bukan produksi)

Peran Pemilik demo mendapat `payable.payment.read/create/post`.

## Bukti uji

- PostgreSQL `supplier-payment.postgres.integration.test.ts` 2/2: transfer dua tagihan
  (lunas + sebagian), tanpa izin ditolak, lebih bayar ditolak, referensi kosong ditolak, versi
  lama ditolak, ulang aman, tidak bisa dibukukan dua kali, sisa berubah sebelum dibukukan →
  ditolak, referensi ganda ditolak, database menolak ubah total/hapus alokasi; tunai tanpa laci
  ditolak, uang laci kurang ditolak, tunai cukup → laci berkurang, kas tetap bisa ditutup.
- Web `supplier-payables.test.tsx` 2/2, pembelian 98/98; kontrak 46/46.
