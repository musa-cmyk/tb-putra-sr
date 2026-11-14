# Admin situs: baca dan pratinjau lokal

PUB-ADM-001/002 selesai diuji pada batas di bawah. Progres keseluruhan tetap **48,75% atau sekitar 49% (45–51%)**: denominator tetap 100 poin/42 paket/12 kelompok; 43,5 poin selesai diuji. Paket admin publik masih parsial karena penerbitan situs belum tersedia. Tidak menaikkan faktor berdasarkan jumlah tes.

## Perubahan dan batas kontrak

Sumber: PRD, Public Web Addendum, Technical Contract Addendum bagian 5 dan TECH-AC-PUB-001/005. GET pengaturan mengembalikan sembilan key publik yang diizinkan, versi efektif, ringkasan hostname tanpa token/hash, serta status penerbitan. POST preview memakai izin terpisah, proyeksi anonim bersama dan transaksi PostgreSQL read-only/repeatable-read. Tidak menulis setting, idempotency, outbox atau ledger. Penolakan izin HTTP tetap dapat membuat audit keamanan sesuai fondasi existing; itu bukan perubahan publikasi.

Company scope dan permission diperiksa pada HTTP dan service; DENY mengalahkan ALLOW. Referensi cabang/produk diperiksa pada perusahaan, cakupan dan status yang benar. Teks profil/pembuka kosong atau markup, input ekstra, referensi tidak sah, hostname tidak tepercaya, gambar dan SHOW_PRICE yang belum memenuhi prasyarat ditolak. Preview no-store; halaman operasi mewarisi noindex/nofollow. Tidak ada draft tersimpan, URL berbagi, hosting, domain, role bisnis, konfigurasi UAT atau migrasi baru.

UI `/admin/publication/site` menampilkan nama/profil, bagian pembuka, kontak, mode harga aman, dan preview yang belum disimpan. Perubahan isian membersihkan preview; revisi lokal mencegah respons terlambat muncul kembali, termasuk mengubah isian lalu mengembalikannya. Muat ulang mengambil keadaan canonical. Izin read-only menyembunyikan tombol preview; DENY menyembunyikan halaman. SEO dan CTA khusus belum menjadi kontrol aktif; gambar, promo/analitik, serta price/availability lengkap tetap tercatat belum diterima.

## Bukti pengujian

| Pemeriksaan | Hasil |
|---|---|
| Typecheck API/UI dan build client | Lulus |
| Lint kode berubah dan OpenAPI | Lulus |
| Kontrak/generated client dan kebijakan publik | 51/51 lulus |
| Pengaman isolasi | 13/13 lulus |
| Build API kemudian operations-web (worker satu) | Lulus |
| Native API/PostgreSQL dan browser nyata | 53/53 lulus; 0 gagal/skip |
| Pemulihan tiga database sintetis | Masing-masing 77 tabel cocok, 30 migration, sumber tidak berubah |
| Pembersihan | Container dan volume uji milik run dihapus setelah pemeriksaan identitas |

Bukti utama: `.local/local-review/2026-10-12T05-07-28-186Z-96fc224980/evidence.json`; hasil mesin `.local/site-preview-checks/static-results.json` dan `build-results.json`. Native terdiri dari 15 kasus situs baru, 25 regresi katalog yang menggunakan proyeksi bersama, dan 13 kebijakan publik. Browser masuk melalui aplikasi/API compiled dan PostgreSQL sintetis; tidak memakai interception respons API. Tiga ukuran 360/820/1280 px tidak overflow dan axe mendapati nol pelanggaran. Uji mencakup company spoof, branch-only scope, role/branch DENY, invalid input/referensi, host revoked, site belum terbit, proyeksi anonim yang sama, footprint setting/audit/outbox/ledger, respons tertunda, reload, serta UI read-only/DENY.

Source mismatch nol pada akhir native run. Deklarasi `apps/operations-web/next-env.d.ts` yang dibuat ulang oleh build dikecualikan sebagai keluaran otomatis, tidak di-reset dan tidak dimasukkan commit. Tiga JSON inventaris WIP sebelumnya juga dipertahankan dan tidak dimasukkan commit. Tidak mengulang coverage/E2E atau CI c8dabdd yang sudah sah; regresi katalog dipilih karena dependensi proyeksinya berubah.

## Review klien dan kelanjutan

Jalankan `node tools/local-review/make-gallery.mjs --standalone` untuk galeri run lulus terbaru. Nama tetap `.local/review-klien-mandiri.html` kini berisi 21 gambar, termasuk admin situs. Buka dengan klik dua kali atau tampilkan lewat berbagi layar oleh pengguna. Galeri tidak menjalankan tombol aplikasi atau mengirim pesan. Gambar/HTML/arsip database tetap lokal dan tidak dipush.

Untuk mereproduksi potongan ini setelah build API/UI tersedia: `node tools/local-review/verify-local.mjs --site-preview`. Alat menolak URL/target existing dan menggunakan image/dependensi lokal yang sudah tersedia. Bukti sebelumnya tetap dipertahankan; tidak perlu menjalankan ulang untuk review tampilan.

Langkah berikut: PUB-ADM-003/004 publish/unpublish setting canonical, kontrol versi/idempotency, audit/outbox dan rollback; kemudian aset aman, demo penyiapan, Sales dan modul uang sesuai dependency. Keputusan bisnis nyata serta penerimaan perangkat/pemulihan penuh tetap terbuka. Source control mengikuti izin 12 Oktober: commit/push branch kerja setelah hijau, verifikasi SHA remote dan CI; merge/main/hosting tidak termasuk. Kuota saat mulai bagian ini tersisa 82%, kredit tambahan 0; biaya per bagian tidak tersedia.
