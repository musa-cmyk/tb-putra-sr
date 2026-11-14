# Perbaikan isolasi fixture browser situs

Progres tetap **sekitar 49% (45–51%)** dengan denominator tetap 100 poin/42 paket; 43,5 poin selesai diuji. Ini perbaikan keandalan pengujian, bukan penambahan fungsi atau kredit penerimaan.

## Kegagalan dan penyebab

Commit `51fc33d70deb2bc49c68ab4d83efb6715acba3a6` berhasil dipush ke branch kerja; main tetap `a65f74356aa2b2abc66d54c45f5b94789ba8907e`. CI [38207655844](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38207655844), job 114674613939, gagal pada verifikasi publikasi: 89 lulus/1 gagal/0 skip. E2E dan runtime berikutnya tidak berjalan karena langkah itu gagal. PostgreSQL, kontrak/generated client, format, lint, typecheck, coverage, audit dan build sebelumnya sukses. Tidak mengklaim CI keseluruhan hijau.

Run lokal gabungan mereproduksi 89/1 pada `.local/local-review/2026-10-12T05-39-36-068Z-170ff96848/evidence.json`. Detail: `duplicate key value violates unique constraint company_hostnames_hostname_uq` saat fixture browser produk mendaftarkan `localhost`. Fixture situs baru dan fixture produk menggunakan hostname sama untuk perusahaan sintetis berbeda; urutan file menentukan fixture yang tertolak. Database benar menolak konflik; tidak ada kegagalan fungsi API situs atau perubahan aturan tenant.

Percobaan menggunakan IP loopback literal kemudian ditolak validasi hostname aplikasi dan tetap berada pada login. Bukti gagal disimpan di run `2026-10-12T05-43-46-509Z-ea034341d5`. Validasi IP tidak dilonggarkan. Koreksi final memakai `site-review-<UUID>.localhost`, unik per fixture dan otomatis menuju loopback di Chromium. Pemeriksaan kesiapan server memakai alamat loopback langsung tanpa login/akses tenant. Tidak ada perubahan DNS, hosts, firewall, binding publik atau konfigurasi daya.

## Hasil final lokal

- Gabungan seluruh publikasi: **90/90 lulus, 0 gagal/skip** pada `.local/local-review/2026-10-12T05-47-51-278Z-283fc5b49b/evidence.json`.
- Browser nyata produk/SKU/cabang dan situs berjalan dalam database yang sama dengan fixture terpisah; tidak memakai interception respons API.
- Pemulihan ketiga database sintetis: masing-masing 77 tabel cocok dan 30 migration; sumber tidak berubah, source mismatch nol.
- Container/volume milik run dibersihkan setelah identitas diperiksa. Arsip run gagal tetap dipertahankan lokal.
- Lint dua berkas berubah dan pemeriksaan isolasi 13/13 lulus. Build API/UI tidak diulang karena implementasi aplikasi tidak berubah.

Harness kini mencetak judul kasus gagal serta baris galat pertama yang dibatasi/diredaksi. Detail sensitif tidak ditampilkan; log lengkap, JSON, gambar dan arsip tetap berada dalam lingkungan sintetis. Ini membuat kegagalan CI berikutnya dapat didiagnosis tanpa mengunggah database atau arsip lokal.

Koreksi commit hanya helper browser situs, diagnostik harness, dan laporan ini. Tidak memasukkan tiga JSON WIP sebelumnya, next-env otomatis, galeri, arsip atau rahasia. Push normal dan verifikasi SHA/CI dilakukan sesuai izin yang sudah diberikan; tidak merge/main/hosting. Fitur berikutnya menunggu CI koreksi hijau. Kuota terakhir 81% tersisa; kredit tambahan 0 dan biaya per bagian tidak tersedia.
