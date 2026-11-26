# DLV-02b — Surat jalan dari faktur (kirim sebagian), 2026-11-26

Dasar: NEXT-01 tahap 4 (pengiriman); keputusan Owner 2026-11-26 DLV-03 (kirim sebagian boleh;
`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`) dan persetujuan Owner "pengiriman barang tahap 1:
surat jalan dari faktur, termasuk kirim sebagian". Lock DB status pengiriman (WAITING …
CANCELLED). NEXT-02 mengizinkan API/tabel tambahan (aditif) lewat PR. Bergantung pada DLV-02a
(`DELIVERY_POSTING_DLV_02A_2026-11-26.md`).

## Isi

- `GET /api/v1/sales-orders/{orderId}/delivery-plan`: per baris, jumlah terjual, jumlah yang
  sudah ada surat jalannya (tidak termasuk yang dibatalkan), dan sisa. Juga alamat aktif
  pelanggan, penerima utama, dan daftar surat jalan penjualan itu.
- `POST /api/v1/delivery-orders` (Idempotency-Key wajib): membuat surat jalan **WAITING** dari
  penjualan antar yang sudah POSTED. Jumlah per baris tidak boleh melebihi sisa
  (`QTY_EXCEEDS_REMAINING`); satu gudang per surat jalan; alamat harus milik pelanggan dan aktif;
  tanggal kirim tidak boleh lampau (WIB). Nomor `SJ/{CABANG}/{YYYYMM}/{0001}` per cabang per bulan.
  Penerima, telepon, dan teks alamat dibekukan di catatan pembuatan (snapshot + hash).
- `GET /api/v1/delivery-orders/{id}/document`: isi surat jalan untuk layar; alasan batal ikut
  dikirim hanya bila status WAITING dan pengguna punya izin ubah.
- `POST /api/v1/delivery-orders/{id}/cancel` (`expected_version`, alasan modul `delivery.cancel`,
  catatan bila diwajibkan): WAITING → CANCELLED. Jumlahnya kembali menjadi sisa.
- **Stok tidak bergerak** di slice ini: reservasi dari DLV-02a tetap utuh sampai berangkat
  (BR-09.03/BR-09.04).
- Izin baru `delivery.order.create`, `delivery.order.update` (katalog saja; tanpa grant
  produksi). Seed demo: DEMO_GUDANG (baca/buat/ubah), DEMO_KASIR (baca/buat), dua alasan batal
  demo. Seed demo tidak pernah jalan di produksi.
- Penjaga database (migration 000083): INSERT hanya WAITING versi 1 dengan saksi pembuatan di
  transaksi yang sama; perubahan hanya WAITING → CANCELLED dengan saksi batal; lompatan status
  lain dan DELETE/TRUNCATE ditolak. Pemeriksaan di akhir transaksi: penjualan POSTED DELIVERY
  dengan faktur, cabang dan pelanggan sama, alamat cocok versinya, gudang cocok, total jumlah
  surat jalan aktif ≤ jumlah baris, minimal satu baris, tanpa baris ganda.
- Layar: tautan "Buat surat jalan" di penjualan antar yang sudah diposting; halaman
  `/delivery/new?order=…`; panel surat jalan di rincian pengiriman dengan tombol batal.

## Bukti uji

- PostgreSQL: `delivery-orders.postgres.integration.test.ts` 5/5 PASS (kirim sebagian 1 dari 3,
  sisa, ulang aman/idempoten, lebih dari sisa ditolak, batal + versi lama + batal ulang ditolak,
  hanya dari penjualan antar yang diposting, tanpa izin ditolak, jalan pintas database ditolak).
- Web unit: `delivery-orders.test.tsx` 3/3 PASS; `delivery-read.test.tsx` disesuaikan karena
  rincian kini juga memuat panel surat jalan.
- E2E: `delivery-orders-ui.spec.ts` desktop + HP 360 PASS, axe tanpa pelanggaran.
- Kontrak OpenAPI: lint bersih, contract test PASS, client diperbarui.

## Di luar slice ini

- Cetak surat jalan A5 (DLV-02c).
- Ongkir di penjualan (DLV-02): `fee_total` tetap 0.
- Siapkan/berangkat + stok keluar ke in-transit (DLV-07), bukti terima nama + jam server + 1 foto
  (DLV-09, DLV-01), gagal kirim dan kembali ke gudang.
- Batal penjualan antar yang sudah diposting.
