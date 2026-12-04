# RFD-01 — Uang retur faktur transfer/QRIS dikembalikan lewat transfer balik, 2026-12-04

Dasar: keputusan Owner 2026-11-26 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`, RFD-01):
uang yang dibayar transfer/QRIS dikembalikan **lewat transfer** oleh Pemilik/Keuangan,
**disetujui Pemeriksa**, dengan nomor referensi transfer dicatat; **tidak dari laci kas**.
Melengkapi RET-06 (`SALES_RETURN_SETTLE_RET_06_2026-12-03.md`), yang menolak faktur non-tunai.

## Alur

1. **Kasir mengajukan** (`POST /api/v1/sales-returns/{id}/refund-transfer-request`, izin
   `return.sales.settle`, Idempotency-Key, `expected_version`): untuk retur yang semua barangnya
   sudah diterima (RECEIVED) dari faktur yang dibayar (sebagian) transfer/QRIS. Potong utang dulu
   (RET-04) lalu sisa uang yang ditransfer dihitung server dan **dikunci saat pengajuan**.
   Persetujuan F0-B: subject `sales.return.refund`, action `return.sales.refund_transfer`.
   Satu pengajuan hidup per retur; bila ditolak/dikembalikan Pemeriksa boleh diajukan lagi.
2. **Pemeriksa menyetujui** di kotak persetujuan. Ringkasan berbahasa sederhana: nilai retur,
   potong utang, jumlah transfer. Disetujui → status APPROVED; belum ada uang yang bergerak.
3. **Pemilik/Keuangan mencatat** (`POST /api/v1/sales-returns/{id}/refund-transfer`, izin baru
   `return.sales.refund_transfer`, **bukan orang yang mengajukan**): rekening toko aktif di cabang
   itu dan nomor referensi transfer (sekali per rekening). Dalam satu transaksi: piutang
   RETURN_CREDIT/RETURN_REFUND seperti RET-06, potong utang faktur bila ada, penyelesaian retur
   bertanda TRANSFER tanpa laci kas, transfer PAID, retur SETTLED, audit `sales.return.settled`
   dan outbox. Bila sisa utang faktur berubah sejak disetujui, ditolak dan harus diajukan ulang.
   `GET .../refund-transfer` memberi pratinjau yang sama untuk Pemilik/Keuangan.

## Database (migration 000095, aditif)

- Izin katalog `return.sales.refund_transfer` (sensitif), **tanpa grant produksi**.
- Tabel `sales_return_refund_transfers` (REQUESTED → APPROVED → PAID, atau REJECTED/CANCELLED
  setelah persetujuan berakhir); penjaga menolak lompatan status, perubahan fakta, hapus dan
  truncate; PAID hanya bersama penyelesaian di transaksi yang sama.
- `sales_return_settlements`: kolom `refund_method` (CASH/TRANSFER) dan `refund_transfer_id`;
  pemeriksaan saat commit mencocokkan transfer (PAID, jumlah sama, pencatat = pelaku,
  persetujuan APPROVED). Penyelesaian tunai RET-06 tidak berubah.

## Asumsi yang perlu diketahui Owner

- Faktur yang dibayar **campuran** (sebagian tunai, sebagian transfer/QRIS) dianggap faktur
  transfer: seluruh uang retur dikembalikan lewat transfer balik. Bila Owner ingin dibagi
  (tunai dari laci + sisanya transfer), itu perubahan terpisah.
- Transfer balik tidak mengurangi saldo rekening di sistem (belum ada buku bank); bukti adalah
  nomor referensi transfer.

## Demo (bukan produksi)

`infra/demo/seed/accounts.mjs`: peran Pemilik demo mendapat `return.sales.read` dan
`return.sales.refund_transfer`; kebijakan persetujuan `('sales','return.sales.refund_transfer')`
→ Pemeriksa. Produksi tetap mulai bersih tanpa seed demo.

## Bukti uji

- PostgreSQL `sales-return.postgres.integration.test.ts` uji 14: pratinjau rute TRANSFER; retur
  tunai ditolak; catat sebelum diajukan/disetujui ditolak; ajukan, ulang sama hasilnya, ajukan
  kedua ditolak; disetujui Pemeriksa tanpa uang bergerak; kasir tanpa izin ditolak, rekening
  nonaktif ditolak; dicatat → SETTLED, TRANSFER, tanpa gerakan laci, piutang nol; ulang sama
  hasilnya; database menolak mengubah atau menghapus transfer yang sudah dibayar. 17/17.
- Web `sales-returns.test.tsx` 9/9 (ajukan transfer balik; menunggu Pemeriksa; catat rekening
  dan referensi).
