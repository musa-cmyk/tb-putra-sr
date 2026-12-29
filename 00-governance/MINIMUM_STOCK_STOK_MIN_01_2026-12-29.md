# STOK-MIN-01 — Stok minimum bisa diisi, 2026-12-29

Status: **ACTIVE — melengkapi INV-06 (P0), dikerjakan atas urutan Owner 29 Desember 2026.**

## Masalah

Tanda "Stok menipis" (DASH-01) membaca `product_skus.min_stock_default`, tetapi tidak ada tempat
mengisinya di aplikasi maupun API. Catatan di `OWNER_DASHBOARD_DASH_01_2026-12-07.md` bahwa stok
minimum "diisi di data barang" keliru. Akibatnya tanda itu tidak pernah menyala.

## Yang berlaku

- Menu **Gudang, Stok minimum**: semua barang aktif, stok sekarang, dan batasnya. Yang menipis paling
  atas. Beberapa barang bisa diisi lalu disimpan sekaligus. Kosong atau 0 berarti tidak dipantau.
- Angka stok adalah jumlah di semua lokasi yang boleh dilihat akun itu, sama dengan DASH-01.
- Kartu di Beranda dan lonceng sekarang membuka halaman ini.
- Impor `barang.csv` menerima kolom tambahan `stok_minimum` (boleh tidak ada).
- API: `GET /api/v1/stock-minimums` (izin `inventory.balance.read`), dan `min_stock_default` di
  perintah SKU yang sudah ada (izin `master.sku.create` / `master.sku.update`, versi diperiksa,
  tercatat di Audit). Semuanya tambahan; tidak ada migration atau izin baru.

## Batas

- Batas berlaku **per barang**, sesuai kolom di database LOCKED. INV-06 juga menyebut batas per
  gudang; itu butuh tabel baru dan belum dibuat (GAP).
- Tidak ada pesanan pembelian otomatis.
