# RET-02 — Penanda "boleh diretur" per produk, 2026-12-02

Dasar: keputusan Owner 2026-11-26 RET-02 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`):
barang tertentu tidak bisa diretur dan ditandai per produk lewat tambahan aditif pada master produk
(NEXT-02). BR-10.11 (pengecualian kategori retur = CONFIG). Langkah pertama retur penjualan;
dipakai oleh permintaan retur (tahap berikutnya) untuk menolak baris produk yang tidak boleh
diretur.

## Isi

- Migration 000089: kolom `products.returnable boolean NOT NULL DEFAULT true` (produk lama tetap
  boleh diretur).
- API produk: `returnable` ikut dibaca (daftar, rincian) dan boleh dikirim saat membuat/mengubah
  produk (izin dan versi sama seperti ubah produk; tercatat di audit). Bila tidak dikirim saat
  membuat: true.
- Layar rincian produk: baris "Retur pelanggan: Boleh diretur / Tidak bisa diretur" dan centang
  "Boleh diretur" di formulir ubah, dengan petunjuk barang yang biasanya tidak bisa diretur.
- Kondisi fisik tetap diperiksa per baris saat barang retur diterima (BR-10.04).

## Bukti uji

- API (PostgreSQL) `product-sku.integration.test.ts` 12/12 PASS: produk baru `returnable=true`;
  ubah ke false lalu true menaikkan versi; nilai bukan boolean ditolak.
- Web `product-detail-ui.test.tsx` 10/10 PASS: centang awal tercentang, dikirim false saat dihapus.
- Kontrak OpenAPI dan client diperbarui.

## Di luar slice ini

- Permintaan retur, persetujuan Pemeriksa, penerimaan barang, dan penyelesaian uang/piutang.
