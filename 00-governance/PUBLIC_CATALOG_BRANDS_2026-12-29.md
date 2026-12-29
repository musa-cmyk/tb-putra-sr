# PUB-BRAND-01 dan CATALOG-BRAND-01 — Merek di katalog publik, 2026-12-29

Status: **ACTIVE — permintaan Owner 29 Desember 2026** ("masukkan saja produk-produknya supaya publik
bisa melihat produk dan merek apa saja yang dimiliki").

## Tampilan dan API

- **PUB-API-006** `GET /api/v1/public/brands`: merek yang punya barang tampil, beserta kategorinya.
  Merek dari barang yang disembunyikan tidak ikut keluar. Tidak memuat harga, stok, atau jumlah.
- `GET /api/v1/public/products` menerima saringan `brand`; pencarian juga mencocokkan nama merek.
- Beranda katalog menampilkan "Merek yang tersedia" per kategori. Halaman Produk punya saringan merek.
- Barang tanpa foto menampilkan nama mereknya. Logo dan foto kemasan merek tidak dipakai.
- Halaman Publikasi katalog di aplikasi menampilkan merek, dan bisa dicari per merek.

## Data contoh

- `infra/demo/seed/isi-katalog.mjs` mengisi demo dengan 31 merek dan 46 barang, lalu menampilkannya
  bersama 20 barang contoh yang sudah berfoto. Hanya untuk demo.
- **Daftar merek ini dugaan**, yaitu merek yang umum di toko bangunan, bukan daftar resmi toko. Setiap
  halaman barangnya bertuliskan "Data contoh". Pemilik menyembunyikan merek yang tidak dijual; skrip
  tidak menampilkannya lagi saat diulang.
- Barang itu belum punya harga dan stok, jadi belum bisa dijual di kasir.

## Batas

Tidak ada perubahan database, izin peran, atau aturan harga.
