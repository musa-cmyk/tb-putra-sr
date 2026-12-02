# DLV-02a — Posting penjualan antar, 2026-11-26

Dasar: NEXT-01 tahap 4 (pengiriman); keputusan Owner 2026-11-26 (COST-01, DLV-01..03; dokumen
`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`) dan persetujuan Owner memulai "pengiriman tahap 1"
(2026-11-26 10.28 WIB). Lock API SAL-07: "Post pickup sale or finalize financial document".
BR-09.03 (barang tetap direservasi sampai dispatch), BR-09.04 (dispatch = titik stok keluar).

## Isi

- Pesanan **DELIVERY** yang sudah CONFIRMED/APPROVED (semua baris direservasi saat konfirmasi)
  kini dapat diposting lewat `POST /api/v1/sales-orders/{orderId}/post`: faktur POSTED + baris,
  piutang awal di `receivable_ledger`, saksi `sales_order_postings`, audit + outbox — sama seperti
  ambil sendiri.
- **Stok tidak keluar** saat posting antar: tidak ada `inventory_postings`, setiap baris tetap
  memegang reservasi penuhnya (ACTIVE, belum terpakai). `inventory_posting_id` dan
  `cost_of_goods_sold` pada respons bernilai null; HPP dicatat saat barang diberangkatkan
  (COST-01).
- **Kredit + antar** diizinkan (CR-01..04 tidak membatasi cara penyerahan): batas kredit dan
  faktur telat diperiksa ulang saat posting seperti CRD-01b; jatuh tempo = tanggal faktur + tempo.
- Penjaga database (migration 000082): status POSTED untuk DELIVERY hanya bila saksi posting tanpa
  posting stok dan setiap baris punya tepat satu reservasi ACTIVE penuh yang belum terpakai;
  PICKUP tetap wajib punya posting stok dan tanpa reservasi. Reservasi antar boleh untuk CASH
  dan CREDIT. Rekonsiliasi kredit menerima DELIVERY.
- Tanpa izin, grant, seed, atau kebijakan baru.

## Di luar slice ini

- Ongkir di penjualan (DLV-02): `fee_total` tetap 0 sampai slice ongkir.
- Surat jalan (DLV-02/DLV-04, kirim sebagian), berangkat + stok keluar (DLV-07), bukti terima
  dengan foto (DLV-09), gagal kirim/kembali ke gudang.
- Batal penjualan antar yang sudah diposting: tetap ditolak (`NOT_PICKUP`) sampai alur batal
  sebelum berangkat tersedia.
