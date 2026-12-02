# RET-01/02/03 — Permintaan retur penjualan dan persetujuan Pemeriksa, 2026-12-03

Dasar: keputusan Owner 2026-11-26 RET-01..04 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`)
dan persetujuan Owner 2026-12-02 ("ya" untuk mulai retur penjualan). BR-10.01..10.03, BR-10.06
(LOCKED); Lock API RET-01 (cari) dan RET-02 (ajukan dari faktur); Lock Database `sales_returns`,
`sales_return_items`; workflow 03-F §6–§9. Bergantung pada penanda "boleh diretur" (RET-02,
`PRODUCT_RETURNABLE_RET_02_2026-12-02.md`) dan rangkaian pengiriman (bukti terima DLV-09).

## Isi

- `GET /api/v1/sales-returns/eligibility?invoice_no=` (`return.sales.create`): baris faktur yang
  bisa diretur sekarang, dengan alasan bila tidak bisa, dan daftar alasan retur (modul
  `return.sales`).
- `POST /api/v1/sales-returns` (`return.sales.create`, Idempotency-Key): ajukan retur dari baris
  faktur. Server menolak bila:
  - faktur atau penjualannya sudah dibatalkan;
  - lewat **7 hari kalender** sejak barang sampai (RET-01): tanggal faktur untuk ambil sendiri,
    tanggal bukti terima terakhir baris itu untuk antar; hari ke-7 masih boleh;
  - produk bertanda **tidak boleh diretur** (RET-02);
  - jumlah melebihi yang sampai ke pelanggan (faktur untuk ambil sendiri, diterima untuk antar)
    dikurangi retur lain yang masih hidup (BR-10.03);
  - alasan tidak aktif, atau alasan meminta catatan tetapi catatan kosong.
- Nilai retur dari baris faktur, bukan harga hari ini (BR-10.06): proporsional dibulatkan ke sen,
  dan bagian terakhir sebuah baris bernilai tepat sisa nilai baris itu (tidak pernah lebih dari
  faktur). Ongkir dan pembulatan faktur tidak ikut dikembalikan.
- **Semua retur menunggu Pemeriksa** (RET-03) lewat persetujuan F0-B (subject `sales.return`,
  action `return.sales.create`, tanpa persetujuan diri sendiri). Pemeriksa melihat ringkasan:
  nomor retur, faktur, pelanggan, barang + nilai + alasan, total, catatan.
- Retur yang ditolak/dikembalikan/dibatalkan/kedaluwarsa oleh Pemeriksa tidak lagi mengurangi
  sisa; ditutup (REJECTED/CANCELLED) saat ada pengajuan baru untuk faktur yang sama.
- Pengajuan dan persetujuan **tidak menggerakkan stok atau uang** (BR-10.01).
- `GET /api/v1/sales-returns`, `GET /api/v1/sales-returns/{id}` (`return.sales.read`); cakupan
  cabang faktur.
- Migration 000090: izin katalog `return.sales.read`, `return.sales.create` (tanpa grant
  produksi); tabel `sales_returns`, `sales_return_items`; nomor `RTJ/{cabang}/{YYYYMM}/{0001}`;
  penjaga (lahir REQUESTED, ikat persetujuan sekali, disetujui hanya oleh pemeriksa lain di
  transaksi persetujuan, riwayat tidak bisa dihapus); pemeriksaan akhir transaksi (baris milik
  faktur, produk boleh diretur, jumlah dan nilai tidak melebihi yang sampai/faktur).
- Layar `Penjualan → Retur`: cari faktur, isi jumlah dan alasan per barang, ajukan; daftar retur
  terbaru dengan status bahasa sehari-hari.
- Seed demo: Kasir dapat izin retur, Pemeriksa dapat baca retur, aturan persetujuan
  `return.sales.create` ke Pemeriksa, tiga alasan contoh (demo saja).

## Asumsi yang perlu dicek Owner

- Untuk penjualan antar yang dikirim bertahap, 7 hari dihitung dari **bukti terima terakhir**
  baris itu (bukan per pengiriman).
- Ongkir tidak ikut dikembalikan lewat retur barang.

## Bukti uji

- PostgreSQL mode usaha `sales-return.postgres.integration.test.ts` 7/7 PASS (jendela 7 hari;
  cari faktur; tolak jumlah lebih, alasan salah, catatan wajib, produk tidak boleh diretur; ajukan
  3 dari 7 bernilai Rp30,03 dari baris Rp70,07, stok tidak berubah, ulang dengan kunci sama sama
  hasilnya, peminta tidak bisa menyetujui sendiri, database menolak ubah status/jumlah/hapus;
  Pemeriksa menyetujui; sisa 4 bernilai tepat Rp40,04; ditolak lalu jumlah bebas lagi; database
  menolak retur melebihi yang diterima).
- Web `sales-returns.test.tsx` 3/3; navigasi 8/8; e2e `sales-returns-ui.spec.ts` 2/2 (desktop +
  HP 360, axe tanpa pelanggaran). Kontrak OpenAPI 46/46; seed demo unit 20/20.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Penerimaan barang retur di gudang dan pemeriksaan kondisi (Lock API RET-04/05).
- Penyelesaian: potong piutang dulu untuk faktur kredit (RET-04), pengembalian tunai, transfer
  balik (RFD-01). Tutup retur (RET-07).
