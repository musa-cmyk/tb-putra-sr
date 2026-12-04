# RET-04/05 — Penerimaan barang retur penjualan dan pemilahan kondisi, 2026-12-03

## Keputusan Owner 2026-12-03

Jawaban Owner atas dua pertanyaan di laporan pagi 3 Desember:

1. Barang retur **langsung dipilah "masih layak jual / rusak" saat diterima**. Tidak ada langkah
   karantina terpisah.
2. **Kasir juga boleh** menerima barang retur, selain petugas gudang.

Akibatnya, Lock API RET-04 (`receive`, "Record physical receipt to quarantine") dan RET-05
(`dispose`) dijalankan sebagai **satu perintah** `POST /api/v1/sales-returns/{returnId}/receive`.
Workflow 03-F tetap dihormati: stok baru masuk ketika barang fisik diterima, barang rusak tidak
pernah menjadi stok jual. Keputusan ini mengubah urutan langkah, bukan aturan nilai atau
persetujuan.

Dasar lain: RET-01..04 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`), permintaan retur
(`SALES_RETURN_REQUEST_RET_01_03_2026-12-03.md`), COST-01 / SIP-04 (modal rata-rata tertimbang).

## Isi

- `POST /api/v1/sales-returns/{returnId}/receive` (izin baru `return.sales.receive`,
  Idempotency-Key, `expected_version`):
  - hanya untuk retur yang sudah **disetujui Pemeriksa** (APPROVED) atau sebagian diterima
    (RECEIVING); faktur yang dibatalkan ditolak;
  - per barang: jumlah **layak jual** (SELLABLE) dan/atau **rusak** (DAMAGED); total paling banyak
    jumlah retur dikurangi yang sudah diterima;
  - **layak jual** kembali ke lokasi stok baris penjualan sebagai stok bebas
    (`SALES_RETURN_SELLABLE`); butuh akses ke gudang itu;
  - **rusak** masuk lokasi sistem "Barang rusak (retur)" milik cabang (`DAMAGED`, tidak dijual,
    `SALES_RETURN_DAMAGED`); dibuat otomatis sekali pada barang rusak pertama di cabang itu,
    tercatat di audit;
  - modal barang yang masuk = modal saat barang itu keluar (nilai / jumlah `SALE_ISSUE` baris
    penjualan itu, dibulatkan); bila modal keluar tidak diketahui, tetap tidak diketahui (tidak
    ditebak);
  - boleh bertahap: status **RECEIVING** sampai semua jumlah diterima, lalu **RECEIVED**;
  - **tidak ada uang yang bergerak**; pengembalian uang / potong piutang adalah tahap berikutnya.
- Rincian retur (`GET /api/v1/sales-returns/{id}`) kini memuat `id` tiap barang; kondisi baris
  bisa `MIXED` bila sebagian layak jual dan sebagian rusak.
- Migration 000091: izin katalog `return.sales.receive` (tanpa grant produksi); tabel
  `sales_return_receipts` dan `sales_return_receipt_items` (tidak bisa diubah/dihapus); penjaga
  status retur (diterima hanya lewat penerimaan di transaksi yang sama); penjaga baris retur
  (jumlah diterima hanya bertambah lewat penerimaan); pemeriksaan akhir transaksi (setiap baris
  penerimaan cocok dengan pergerakan stoknya: barang, jumlah, lokasi, jenis; jumlah diterima dan
  kondisi baris sama dengan semua penerimaannya; status RECEIVED hanya bila semua jumlah masuk).
- Layar `Penjualan → Retur`: tombol **Terima barang** pada retur yang disetujui; isian "Layak jual"
  dan "Rusak" per barang; jumlah berlebih ditolak di layar dan di server.
- Seed demo: Kasir dan Gudang mendapat `return.sales.receive`; Gudang juga `return.sales.read`
  (demo saja).

## Bukti uji

- PostgreSQL usaha `sales-return.postgres.integration.test.ts` 12/12 PASS (termasuk: tanpa izin,
  belum disetujui, jumlah lebih, versi lama ditolak; kasir menerima 2 layak jual → stok gudang
  +2 dengan modal Rp7,000000 sama dengan modal jual, ulang dengan kunci sama sama hasilnya;
  1 rusak → lokasi barang rusak cabang dibuat, tidak dijual, retur RECEIVED, kondisi MIXED;
  database menolak ubah/hapus penerimaan dan status diterima tanpa penerimaan).
- Web `sales-returns.test.tsx` 4/4; e2e `sales-returns-ui.spec.ts` 4/4 (desktop + HP 360, axe
  tanpa pelanggaran). Kontrak OpenAPI 46/46; seed demo unit 20/20.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Barang yang tidak dibawa pelanggan sama sekali (tutup retur dengan sisa, RET-07).
- Penyelesaian uang: potong piutang dulu untuk faktur kredit (RET-04 Owner), pengembalian tunai,
  transfer balik (RFD-01).
- Laporan stok barang rusak dan penghapusannya (write-off) memakai alur penyesuaian stok yang ada.
