# DEP-03 — Tarik deposit dengan persetujuan Pemeriksa, 2026-12-07

Dasar: rekomendasi deposit nomor 3 yang disetujui Owner 2026-12-06
(`CUSTOMER_DEPOSIT_DEP_01_2026-12-06.md`): uang deposit boleh diambil kembali, selalu dengan
persetujuan Pemeriksa; tunai dari laci kas atau transfer balik. Kontrak: BR-05.08 (saldo tidak
pernah minus), F0-B maker-checker.

## Alur

1. **Ajukan** — `POST /api/v1/customers/{customerId}/deposits/withdrawals` (izin baru
   `finance.deposit.withdraw`, Idempotency-Key): cara (tunai/transfer), jumlah, alasan. Belum ada
   uang atau saldo yang berubah. Jumlah tidak boleh melebihi saldo dikurangi penarikan lain yang
   belum selesai. Otomatis membuat permintaan persetujuan F0-B (subjek
   `customer.deposit.withdrawal`, tindakan `finance.deposit.withdraw`, modul `finance`).
2. **Pemeriksa menyetujui/menolak** di menu Persetujuan (tidak bisa menyetujui permintaan sendiri).
3. **Bayarkan sekali** — `POST /api/v1/customers/deposits/withdrawals/{id}/pay`:
   - tunai: keluar dari laci kas pembayar sendiri yang terbuka di cabang itu (gerakan kas
     `DEPOSIT_WITHDRAW`), ditolak bila uang di laci tidak cukup;
   - transfer: wajib rekening toko aktif dan nomor referensi (unik per rekening);
   - saldo diperiksa ulang; buku deposit `WITHDRAW`, audit `finance.deposit.withdrawn`, outbox —
     semua atomik. Ulang dengan kunci yang sama aman.
4. **Batalkan** — `POST .../{id}/cancel`: hanya yang ditolak Pemeriksa, atau disetujui tetapi belum
   dibayar.
- `GET /api/v1/customers/{customerId}/deposits/withdrawals`: 20 penarikan terakhir.
- Tutup kas mengenali penarikan deposit tunai.
- Layar Master → Pelanggan → Deposit: bagian **Tarik deposit** (ajukan, status, bayarkan,
  batalkan).

## Database (migration 000101, aditif)

Izin katalog `finance.deposit.withdraw` (tanpa grant produksi); tabel
`customer_deposit_withdrawals` (status REQUESTED → APPROVED → PAID, atau CANCELLED; fakta tidak
bisa diubah, riwayat tidak bisa dihapus); pemeriksaan saat commit: penarikan yang dibayar punya
tepat satu entri `WITHDRAW` sebesar jumlah dan, untuk tunai, satu gerakan kas. Entri deposit
`WITHDRAW` tanpa penarikan yang dibayar ditolak.

## Demo

Kasir demo mendapat `finance.deposit.withdraw`; aturan persetujuan demo
`finance / finance.deposit.withdraw` → Pemeriksa.

## Bukti uji

- PostgreSQL: `sales-return.postgres.integration.test.ts` uji 17 (izin, saldo, penahanan
  penarikan tertunda, belum disetujui, versi lama, laci kas, ulang aman, tolak+batal, transfer
  wajib rekening/referensi, entri liar ditolak, tutup kas).
- Web: `customer-deposit-withdraw.test.tsx` (3 uji).

## Belum termasuk

DEP-04 (uang retur masuk deposit) menyusul sebagai PR terpisah.
