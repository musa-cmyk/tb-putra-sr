# COST-01 — Laba kotor dan penjualan bersih di laporan penjualan, 2026-12-04

Dasar: keputusan Owner 2026-11-26 COST-01 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`),
yang menutup BR-06.11 (metode HPP: rata-rata tertimbang) dan BR-12.12 (rumus laba) untuk laporan
penjualan. BR-12.02 (dasar tanggal), BR-12.03, BR-12.05 (booked, return, COGS, margin dibedakan),
BR-12.07 (cakupan cabang), BR-12.08 (CSV membawa metadata), BR-12.10 (versi metrik). PRD §Sales:
"Cost dan aksi finance mengikuti permission".

## Isi

- `GET /api/v1/reports/sales-summary` naik ke versi metrik **SALES-SUMMARY-2**:
  - **Retur selesai** di periode (dasar tanggal: tanggal retur diselesaikan) dan **penjualan
    bersih** = penjualan tercatat − retur selesai; juga per hari.
  - **Laba kotor** (`profit`) hanya untuk pengguna dengan izin baru `report.margin.read`; tanpa
    izin itu `profit` = null dan layar menulis "Akun Anda tidak boleh melihat modal dan laba".
- Rumus laba kotor (COST-01):
  - penjualan barang = jumlah baris faktur (tanpa ongkir dan pembulatan faktur) dari faktur yang
    tercatat di periode (faktur batal tidak dihitung);
  - HPP = nilai di buku stok saat barang keluar (`SALE_ISSUE`): ambil sendiri saat faktur
    dicatat, antar saat bukti terima; nilai ini tidak berubah oleh pembelian berikutnya;
  - retur selesai di periode mengurangi penjualan sebesar nilainya dan mengurangi HPP sebesar
    nilai barang yang kembali ke stok (layak jual dan rusak);
  - laba kotor = (penjualan barang − retur) − (HPP − modal barang yang kembali); margin = laba
    kotor / penjualan barang bersih, dua desimal, dibulatkan setengah ke atas;
  - baris yang barangnya **belum semua sampai ke pelanggan** dan baris yang **modalnya belum
    diketahui** (stok lama tanpa harga) dipisahkan dan ditampilkan dengan jumlah barisnya;
    **tidak pernah dianggap modal nol**. Retur dengan modal belum diketahui juga dipisahkan.
- Migration 000093: izin katalog `report.margin.read` (sensitif, tanpa grant produksi).
- Layar Laporan penjualan: kotak "Retur selesai" dan "Penjualan bersih", bagian "Laba kotor"
  (penjualan barang, HPP, retur, HPP bersih, laba kotor, margin) dan catatan baris yang
  dipisahkan; CSV ikut memuat angka ini hanya bila boleh dilihat.
- Seed demo: Pemilik dan Pemeriksa mendapat `report.margin.read` (demo saja).

## Bukti uji

- PostgreSQL usaha `sales-return.postgres.integration.test.ts` uji 13: dua penjualan ambil
  sendiri 7 × Rp10,01 (faktur dibulatkan Rp100) dengan modal Rp7,00; retur selesai Rp30,03 dan
  Rp10,01 → penjualan Rp200,00, retur Rp40,04, penjualan bersih Rp159,96; tanpa izin modal
  `profit` null; dengan izin: penjualan barang Rp140,14, HPP Rp98,00, modal kembali Rp28,00, laba
  kotor Rp30,10, margin 30,07%.
- PostgreSQL usaha `sales-delivery-fee.postgres.integration.test.ts` uji 09: penjualan antar 7
  barang, 2 diterima (modal belum diketahui), sisa kembali ke gudang → dipisahkan sebagai "belum
  sampai ke pelanggan" Rp70,07, laba tidak dihitung dengan modal nol.
- LOCAL024 `sales-summary.postgres.integration.test.ts` 4/4 PASS.
- Web `sales-summary-report.test.tsx` 6/6; e2e `sales-report-ui.spec.ts` 2/2 (desktop + HP 360,
  axe tanpa pelanggaran). Kontrak OpenAPI 46/46; seed demo unit 20/20.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Laba per barang / per pelanggan, dashboard.
- Ongkir dan pembulatan faktur tidak masuk laba kotor barang.
