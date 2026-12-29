# PUB-EASY-01 dan PUB-FIRST-01 — Katalog publik bisa diisi, 2026-12-29

Status: **ACTIVE — permintaan Owner 29 Desember 2026** ("katalog publik juga belum dibuat, setidaknya
sudah ada"). Melengkapi PUBLIC_WEB_ADDENDUM_v1.0 dan DEMO-PUB-1 (9 Desember 2026).

## Temuan

- Situs katalog sudah terpasang, tetapi 0 dari 30 barang tampil dan situsnya belum pernah terbit.
- **PUB-FIRST-01 (P1, katalog):** toko yang belum pernah menerbitkan situs selalu ditolak (409),
  karena server meminta kebijakan harga lama yang memang belum ada. Tidak ada jalan lain di aplikasi.
- Barang harus ditampilkan satu per satu, dan alamat halamannya diketik sendiri.

## Keputusan teknis

- **Penerbitan pertama** tanpa kebijakan harga tersimpan dianggap memakai nilai bawaan PUB-CFG-02
  (`CONTACT_FOR_PRICE`, tanpa daftar harga dan cabang). Penerbitan yang memakai nilai itu diterima.
  Kebijakan lain tetap memerlukan izin `public.price_policy.manage` dan jalur persetujuan, dan
  `SHOW_PRICE` tetap belum dibuka.
- **PUB-ADM-019** `GET /api/v1/publication/products` (izin `public.product.read`): daftar barang dan
  status tampilnya. Tidak memuat harga, modal, atau stok.
- **PUB-ADM-020** `POST /api/v1/publication/products/bulk` (izin `public.product.publish`; menampilkan
  juga perlu `public.sku.publish`): paling banyak 25 barang per permintaan. Tanpa daftar barang,
  server mengambil 25 berikutnya. Audit dan event dicatat per barang, sama dengan penerbitan satuan.
  Barang nonaktif atau tanpa SKU jual dilewati dengan alasannya. Alamat halaman dibuat dari nama
  barang; bila bentrok, ditambah kode barang. Alamat yang pernah terbit tidak berubah.
- Tampilan katalog mengikuti aplikasi toko (hitam, merah, huruf Archivo). Foto barang tidak lagi
  terpotong.

## Batas

Harga dan jumlah stok tetap tidak tampil di katalog. Tidak ada perubahan database atau izin peran.
