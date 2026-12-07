# DASH-01 — Ringkasan hari ini di beranda, 2026-12-07

Dasar: sisa pekerjaan v0.1 (roadmap, laporan "dashboard"), disampaikan ke Owner 2026-12-07.
Hanya baca; tidak mengubah data, aturan, atau izin.

## Isi

Beranda menampilkan **Ringkasan hari ini** di atas pintasan kerja. Setiap kartu hanya muncul bila
akun memiliki izinnya (server memeriksa lagi), dan membuka halaman lengkapnya:

| Kartu | Izin | Sumber |
|---|---|---|
| Penjualan bersih hari ini (+ jumlah faktur dan retur selesai) | `report.read` + `sales.order.read` | laporan penjualan yang sudah ada |
| Uang di laci kas yang buka | `cash.session.read` | daftar kas status OPEN |
| Piutang pelanggan (+ lewat jatuh tempo) | `finance.receivable.read` (akses seluruh perusahaan) | umur piutang yang sudah ada |
| Stok menipis | `inventory.balance.read` | **baru:** `GET /api/v1/low-stock` |
| Menunggu persetujuan Anda | `approval.request.read` | daftar persetujuan yang ditugaskan |

Kartu yang gagal dibaca (misalnya di luar cakupan cabang) tidak ditampilkan.

## API baru

`GET /api/v1/low-stock` (izin `inventory.balance.read`, cakupan gudang seperti stok): barang aktif
dengan stok minimum (`min_stock_default` > 0) yang stoknya di gudang yang boleh dilihat di bawah
minimum; paling banyak 20 barang, paling kritis dulu, plus jumlah seluruhnya. Tanpa migration.

Catatan: stok minimum diisi di data barang (sudah ada sejak F1-A). Barang tanpa stok minimum tidak
pernah dianggap menipis.

## Bukti uji

- PostgreSQL: `sales-return.postgres.integration.test.ts` uji 19 (tanpa izin ditolak, tanpa
  minimum tidak tampil, di bawah minimum tampil) — 22/22 lulus.
- Web: `owner-dashboard.test.tsx` 3 uji (jumlah uang dihitung tepat, kartu per izin, kartu gagal
  disembunyikan); `app-shell-navigation.test.tsx` tetap lulus.
