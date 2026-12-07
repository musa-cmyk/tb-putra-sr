# DEP-02 — Bayar faktur pakai deposit, 2026-12-07

Dasar: rekomendasi deposit nomor 2 yang disetujui Owner 2026-12-06
(`CUSTOMER_DEPOSIT_DEP_01_2026-12-06.md`). Kontrak: BR-05.03, BR-05.08.

## Isi

- `POST /api/v1/customers/{customerId}/deposits/applications` (izin baru `finance.deposit.apply`,
  Idempotency-Key): bayar (sebagian) faktur pelanggan yang sudah dibukukan memakai deposit.
  - Tidak boleh melebihi **sisa utang faktur** maupun **saldo deposit**.
  - Faktur pelanggan lain / di luar cabang → tidak ditemukan; faktur batal → ditolak.
  - Sekali dan atomik: buku deposit `APPLY`, piutang `DEPOSIT_APPLY`, cache faktur (dibayar/sisa,
    status bayar), audit `finance.deposit.applied`, outbox.
  - Sisa faktur tetap bisa dibayar tunai/transfer seperti biasa (digabung).
- Layar Keuangan → Umur piutang → rincian pelanggan: bagian **Bayar pakai deposit** (saldo,
  pilih faktur, jumlah). Riwayat piutang menampilkan "Dibayar pakai deposit".

## Database (migration 000100, aditif)

Izin katalog `finance.deposit.apply` (tanpa grant produksi); tabel `customer_deposit_applications`
(tidak bisa diubah/dihapus); pemeriksaan saat commit: satu `APPLY` dan satu `DEPOSIT_APPLY`
sebesar jumlah, dan cache faktur sama dengan buku piutangnya. Entri deposit `APPLY` tanpa catatan
pemakaian ditolak.

## Demo

Kasir demo mendapat `finance.deposit.apply`.

## Bukti uji

- PostgreSQL `sales-return.postgres.integration.test.ts` uji 16: tanpa izin ditolak, faktur
  pelanggan lain tidak ditemukan, melebihi saldo ditolak, bayar 60 dari 100 → sisa 40 dan saldo 20,
  ulang aman, melebihi sisa saldo ditolak, bayar 20 → saldo 0, entri deposit tanpa sumber ditolak.
  19/19.
- Web `deposit-pay.test.tsx` 2/2 (+ deposit/piutang 10/10); kontrak 46/46.
