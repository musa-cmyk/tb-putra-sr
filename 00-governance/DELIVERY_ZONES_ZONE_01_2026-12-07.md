# ZONE-01 — Ongkir per zona, 2026-12-07

Dasar: jawaban **sementara** Owner 2026-12-07 (Z-1 di `claude/TBPSR_CLIENT_QUESTIONS.md`): ongkir
per zona disetujui sementara. Angka dan daftar zona diatur di layar, sehingga mudah diganti setelah
klien memberi keterangan. Penjualan tanpa zona tetap seperti sebelumnya (ongkir diketik, DLV-02).

## Isi

- **Pengaturan toko → Zona ongkir** (`/master/delivery-zones`): Pemilik membuat/mengubah zona:
  nama (unik), desa/kecamatan yang masuk zona (teks bebas), tarif, aktif/nonaktif. Zona tidak
  pernah dihapus, hanya dinonaktifkan.
- **Kasir** (Konfirmasi pesanan, penyerahan "Diantar"): pilihan **Zona ongkir**. Memilih zona
  mengisi ongkir dengan tarif zona; tarif zona disimpan bersama pesanan (perubahan tarif zona
  kemudian tidak mengubah pesanan lama).
- **Menaikkan** ongkir boleh. **Menurunkan di bawah tarif zona** hanya untuk akun dengan izin
  `sales.delivery_fee.below_zone` (Pemeriksa/Pemilik); kasir lain ditolak dengan pesan "perlu
  Pemeriksa". Diperiksa hanya saat ongkir atau zona berubah, jadi ubahan barang sesudahnya tidak
  membatalkan ongkir yang sudah diizinkan.
- Zona hanya untuk "Diantar"; beralih ke "Diambil" menghapus zona dan ongkir.

Penyederhanaan yang perlu dikonfirmasi klien: penurunan ongkir memakai izin Pemeriksa di kasir
(Pemeriksa yang menyimpan), bukan alur permintaan-persetujuan terpisah. Zona dipilih kasir, belum
otomatis dari alamat pelanggan.

## API dan database

- `GET/POST /api/v1/delivery-zones`, `PATCH /api/v1/delivery-zones/{id}` (izin
  `master.delivery_zone.read` / `master.delivery_zone.manage`, Idempotency-Key, versi).
- Draf penjualan menerima `delivery_zone_id`; detail penjualan mengembalikan `delivery_zone_id`
  dan `delivery_zone_fee`.
- Migration **000103** (aditif): tiga izin katalog (tanpa grant produksi), tabel `delivery_zones`
  (tanpa hapus, versi naik satu), kolom `sales_orders.delivery_zone_id/delivery_zone_fee` dengan
  aturan bentuk (keduanya ada atau tidak ada; hanya DELIVERY).
- Demo: Kasir lihat zona; Pemeriksa lihat + ongkir di bawah zona; Pemilik lihat + atur.

## Bukti uji

- PostgreSQL: `sales-delivery-fee.postgres.integration.test.ts` uji 10 — 10/10 lulus.
- Web: `delivery-zones.test.tsx` 3/3; demo seed 21/21.
