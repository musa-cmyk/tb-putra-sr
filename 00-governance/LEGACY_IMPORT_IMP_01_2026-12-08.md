# IMP-01 — Impor data lama: pelanggan dari template CSV, 2026-12-08

Dasar: permintaan Owner 2026-12-08 ("ya buat sekarang") untuk alat impor data lama, diuji dengan
data contoh dulu; data klien menyusul setelah klien cocok dengan demo. Mengikuti
`MIGRATION_CUTOVER_ADDENDUM_v1.0.md` (MCA): staging → validasi → pratinjau → persetujuan →
commit → rekonsiliasi. Ini langkah pertama dari lima (pelanggan; lalu barang, stok awal, piutang
awal + deposit, pemasok + utang awal).

## Isi

- Menu baru **Pengaturan toko → Impor data lama** (`/admin/import`).
- **Unduh template pelanggan** (`pelanggan.csv`): kolom `kode_pelanggan*`, `nama*`,
  `jenis_pelanggan*` (kode jenis pelanggan), `alias`, `telepon`, `email`, `alamat`, `kota`,
  `provinsi`, `kode_pos`. NPWP/NIK sengaja tidak ada di template (data sensitif diisi di aplikasi).
- Isi di Excel → **Simpan sebagai "CSV UTF-8"** (pemisah `;` atau `,` dikenali otomatis) →
  **Unggah dan periksa**. Batas 700 KB / 2000 baris per file; file besar dibagi.
- Setiap baris diperiksa: kolom wajib, format telepon/email, jenis pelanggan harus sudah ada dan
  aktif, kode tidak boleh dipakai pelanggan lain, kode/nama/telepon tidak boleh berulang di file,
  dan **mirip pelanggan yang sudah ada** (nama/alias/telepon/email) ditandai — **tidak pernah
  digabung otomatis**.
- Bila ada baris salah: status "Perlu diperbaiki", tidak ada yang tersimpan. Perbaiki lalu unggah
  ulang, atau tambahkan jenis pelanggan lalu **Periksa ulang**.
- Bila semua siap: otomatis diajukan ke **Pemeriksa** (F0-B, aksi `migration.template.approve`).
  Pengunggah tidak bisa menyetujui sendiri. Pemeriksa menyetujui snapshot persis (sidik file,
  baris, jenis pelanggan); perubahan sesudahnya membatalkan keabsahan persetujuan.
- Sesudah disetujui: **Simpan ke aplikasi** — semua baris disimpan lewat layanan Master pelanggan
  dalam satu transaksi (semua atau tidak sama sekali), alamat menjadi alamat antar utama, lalu
  otomatis **dicocokkan** (rekonsiliasi jumlah + kode + nama).
- Impor ulang file yang sama tidak membuat pelanggan kedua: baris yang pernah masuk ditandai
  "Sudah ada" (identitas eksternal `TEMPLATE`).

## API dan database

- Rute MCA yang sudah ada (`/api/v1/migration-batches/*`, MIG-API-001..012) menerima
  `source_system: TEMPLATE`; daftar memakai `?source_system=TEMPLATE`. Unggah TEMPLATE mengirim
  `content_base64` (bukan presign). Baru: `GET /api/v1/migration-templates/{importType}`
  (MIG-API-013). Batch DEMO tidak berubah.
- Migration **000106** (aditif): CHECK diperluas untuk `TEMPLATE`/`CUSTOMER`/`customer`/`customers`
  dan `text/csv`; tabel `migration_file_contents` (salinan privat file, insert-only, harus cocok
  dengan sha256/ukuran file).
- Izin yang dipakai sudah ada di katalog (000033): `migration.read/manage/validate/approve/commit`,
  `reconciliation.run`, plus `master.customer.create` dan `master.customer_address.create`.
- Demo seed: Pemilik mendapat izin unggah/periksa/simpan; Pemeriksa mendapat `migration.read` +
  `migration.approve`; kebijakan persetujuan `migration.template.approve`. **Seed demo perlu
  dijalankan ulang** agar izin ini aktif di demo.

## Terbuka (saat hosting)

- Pemindaian malware: file CSV saat ini diperiksa sebagai teks murni (UTF-8 valid, tanpa karakter
  kontrol, struktur CSV, ukuran, jumlah baris, kolom template), dicatat sebagai
  `malware_scan: NOT_AVAILABLE`. Saat hosting (VPS), pasang pemindai (mis. ClamAV) sebelum
  menerima file dari luar toko.
- Untuk produksi, kebijakan persetujuan `migration.template.approve` dan pemberian izin di atas
  dibuat oleh Owner lewat menu Pengaturan (seed demo tidak boleh dijalankan di produksi).

## Bukti uji

- `apps/api/test/security/template-import.integration.test.ts` 4/4 (tanpa izin ditolak, kolom
  hilang ditolak tanpa staging, baris salah tidak diajukan, pengunggah tidak bisa menyetujui,
  Pemeriksa menyetujui, commit + replay kunci sama, alamat utama, rekonsiliasi MATCHED, impor
  ulang → 0 baru / 2 sudah ada, mirip pelanggan lama ditandai).
- Web: `template-import.test.tsx` 2/2.
