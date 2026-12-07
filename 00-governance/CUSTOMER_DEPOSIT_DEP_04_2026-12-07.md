# DEP-04 — Uang retur disimpan sebagai deposit, 2026-12-07

Dasar: rekomendasi deposit nomor 4 yang disetujui Owner 2026-12-06
(`CUSTOMER_DEPOSIT_DEP_01_2026-12-06.md`): uang retur boleh dimasukkan ke deposit pelanggan bila
pelanggan memilih. Kontrak: RET-06, RFD-01, BR-05.08.

## Isi

- `POST /api/v1/sales-returns/{returnId}/settle` menerima pilihan baru `refund_to`:
  `CASH` (bawaan, seperti sebelumnya) atau `DEPOSIT`.
- Dengan `DEPOSIT`, nilai retur tetap memotong piutang faktur dulu; **sisanya** masuk deposit
  pelanggan faktur itu:
  - tanpa laci kas dan tanpa transfer, juga untuk faktur yang dibayar transfer/QRIS;
  - tanpa persetujuan tambahan (uang tetap di toko; menariknya nanti lewat DEP-03 dengan
    Pemeriksa);
  - ditolak bila tidak ada uang yang dikembalikan, atau bila retur itu sudah punya pengajuan
    transfer balik yang masih berjalan;
  - sekali dan atomik: piutang, catatan penyelesaian retur (`refund_method = DEPOSIT`), buku
    deposit `RETURN_REFUND`, audit, outbox. Ulang dengan kunci yang sama aman.
- Pratinjau penyelesaian menambah `deposit_problem` (null = boleh disimpan sebagai deposit).
- Layar Penjualan → Retur → Selesaikan: tombol **Simpan sebagai deposit** bila boleh.

## Database (migration 000102, aditif)

Kolom `sales_return_settlements.deposit_posting_id`; aturan cara pengembalian ditambah `DEPOSIT`;
pemeriksaan saat commit: penyelesaian `DEPOSIT` punya tepat satu entri deposit `RETURN_REFUND`
sebesar uang kembali untuk pelanggan faktur. Entri deposit `RETURN_REFUND` tanpa penyelesaian retur
ditolak. Penyelesaian tunai yang lama tidak berubah.

## Bukti uji

- PostgreSQL: `sales-return.postgres.integration.test.ts` uji 18 (faktur dibayar transfer: tunai
  ditolak, pilihan tidak dikenal ditolak, deposit berhasil sekali, ulang aman, saldo deposit,
  piutang tetap cocok, entri liar ditolak) — 21/21 lulus.
- Web: `sales-returns.test.tsx` 2 uji baru — 11/11 lulus.
