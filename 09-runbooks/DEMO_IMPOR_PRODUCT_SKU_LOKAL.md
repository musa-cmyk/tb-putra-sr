# Meninjau demo impor Product/SKU di komputer lokal

Demo memakai data sintetis, bukan database UAT atau data toko. Lingkupnya JSON Product/SKU, pemeriksaan file privat, persetujuan orang kedua, penyimpanan atomik dan rekonsiliasi. Harga, stok, saldo awal, cutover dan publikasi internet tidak termasuk demo ini.

## Persiapan operator

Gunakan checkout `pricing-foundation` yang sudah ada. Node, dependensi proyek, Chromium, PostgreSQL 17.9 dan image ClamAV resmi yang dipin harus sudah tersedia. Jangan menjalankan instalasi otomatis, mengambil `.env` bisnis, mengganti akun/grant nyata atau menghubungkan database UAT. Launcher menolak target database dari luar dan membuat database sintetis baru dengan port loopback.

Sebelum build atau pengujian berat, pastikan RAM tersedia sedikitnya 6 GiB, ruang kosong C sedikitnya 12 GiB dan D sedikitnya 10 GiB. Pertumbuhan kumulatif tetap dibatasi C 5 GiB/D 6 GiB terhadap baseline yang dicatat dalam addendum, dengan ruang yang dibebaskan pengguna dicatat terpisah. Browser dan server mengonsumsi RAM tambahan; syarat 6 GiB diperiksa kembali tepat sebelum scan. Jalankan satu tahap berat dalam satu waktu.

Angka RAM 6 GiB adalah guard konservatif dari rencana teknis, bukan batas kerusakan hardware atau angka eksplisit yang ditetapkan owner. Guard membaca Available RAM saat itu; footprint proses yang sudah berjalan tidak dikurangi lagi. Perkiraan awal 7,5–8 GiB sebelum startup belum membuktikan kebutuhan puncak: pengukuran run 12:21Z menunjukkan Available RAM 8,77 → 6,29 GiB selama startup PostgreSQL/lingkungan, 6,06 saat fixture siap, dan 5,77 setelah API/web/browser siap. Ini selisih total host, bukan atribusi tunggal ke PostgreSQL. Scan ditolak; jangan menurunkan guard atau mengulang scan hanya untuk mengukur.

Definisi ClamAV harus terverifikasi dan berumur paling lama 24 jam. Jika belum memenuhi, demo menolak pemeriksaan. Pembaruan definisi merupakan langkah resmi tersendiri; jangan mematikan antivirus host atau mengurangi pemeriksaan. Launcher tidak mengunduh image atau definisi sendiri.

Setelah kapasitas cukup, dari root checkout jalankan berurutan dengan dependensi yang sudah terpasang:

```powershell
node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json
node apps/operations-web/node_modules/next/dist/bin/next build apps/operations-web
node tools/local-review/verify-demo-import.mjs
node tools/local-review/verify-demo-import.mjs --browser
```

Regresi fondasi yang terpengaruh dapat dijalankan terpisah dengan `node tools/local-review/verify-demo-import.mjs --foundation`. Ini membuat fixture baru, tidak mengulang scan DEMO, dan tetap mempertahankan container/volume. Jangan menggantinya dengan launcher lama yang mempunyai penghapusan otomatis.

Launcher Windows memakai Docker context lokal `desktop-linux`, fixture baru dan akun acak yang hanya hidup dalam pengujian. Password, cookie, capability unduhan dan kunci fixture tidak perlu disalin atau diberikan kepada klien. Server pengujian berhenti setelah run; ini belum menyediakan layanan demo yang selalu menyala.

Jalur `--browser` menjalankan persiapan pada proses tersendiri dengan pool maksimum dua koneksi. Setelah pool ditutup dan proses selesai, runner mengirim fixture melalui IPC privat ke proses Playwright mandiri. Tidak ada worker Vitest yang ditahan selama browser. PostgreSQL fixture browser memakai `shared_buffers=32MB` dan `max_connections=20`; API memakai `DB_POOL_MAX=4`. Persiapan memeriksa PostgreSQL 17.9, target database, serta `fsync`, `full_page_writes` dan `synchronous_commit` tetap aktif. Pembuat, pemeriksa independen, lalu pembuat kembali memakai context berurutan dan login nyata. Manifest `fixtureResult` hanya menyatakan persiapan berhasil; penerimaan alur memerlukan `browser=PASS`.

Kelanjutan satu kali untuk checkpoint rekonsiliasi `20261013124353489_d6a1a0` tersedia sebagai `node tools/local-review/verify-demo-report-resume.mjs 20261013124353489_d6a1a0`. Perintah ini khusus gate CSV yang diizinkan: memverifikasi container/volume/loopback dan batch yang sama, menolak bila laporan sudah ada, lalu membuat laporan baru melalui UI. Tidak mengulang impor/persetujuan/Axe sebelumnya. Password sementara dua akun sintetis berada di memori dan hash lamanya dipulihkan saat selesai; sesi pengujian baru ditutup. Role, scope, policy dan izin tidak diubah. Fingerprint data/bukti lama, scan nyata, hubungan job-file-hash, unduhan berizin dan penolakan pemeriksa/anonim wajib lulus. Bukti lanjutan disimpan pada subfolder `report-resume-<waktu>`; hasil run lama tidak ditulis ulang. Jangan mengulang otomatis bila guard atau assertion gagal.

Setelah job selesai, opsi `--replay` pada perintah yang sama memverifikasi receipt yang belum kedaluwarsa, pembuat/batch/versi/hash yang sama, lalu meneruskan request UI menggunakan key sebelumnya. Bila fingerprint berbeda, request tidak dikirim. Mode ini memblokir scan baru dan mensyaratkan jumlah job/file/scanner/peristiwa migrasi tetap sama. Bukti tersimpan dalam `report-replay-<waktu>`. Ini sarana pengujian replay yang diizinkan, bukan fitur riwayat laporan bagi pengguna.

## Alur yang ditunjukkan kepada klien

1. Buka hasil tangkapan layar lokal dari `.local/demo-import/<run>/screenshots`, atau tunjukkan lewat berbagi layar pada komputer operator. Untuk batch yang diterima bertahap, cocokkan bukti tahap browser sumber dengan bukti kelanjutan/replay PASS yang disebut di bawah; manifest awal gagal tidak diubah menjadi PASS. Gunakan [urutan review 5-10 menit](LOCAL_CLIENT_REVIEW.md) tanpa menjalankan server atau tes ulang.
2. Jelaskan label **Data sintetis lokal**, batas 1 MiB dan 100 baris, lalu tunjukkan pratinjau Product/SKU setelah file lolos scan.
3. Tunjukkan akun pembuat yang tidak dapat menyetujui sendiri dan akun pemeriksa yang mempunyai peran berbeda. Pemeriksa menilai data sebelum memberi persetujuan.
4. Tunjukkan hasil penyimpanan dan rekonsiliasi. Hasil `MATCH` berarti baris sumber cocok dengan data canonical yang disimpan untuk batch itu; bukan bukti semua modul toko selesai.
5. Tunjukkan laporan CSV privat hanya pada akun berizin. Gunakan `laporan-browser.csv` dari run sukses; jangan mengirim cadangan database atau seluruh direktori `.local` kepada klien.

Paket bukti yang sudah lulus pada batch yang sama: sembilan capture preview/pemeriksa/rekonsiliasi pada `.local/demo-import/20261013124353489_d6a1a0/screenshots`, lalu tiga capture laporan dan `laporan-browser.csv` pada subfolder `report-replay-20261013132230783`. Alur diterima secara bertahap; manifest run awal yang gagal tetap dipertahankan. Tampilkan berkas ini secara lokal atau lewat berbagi layar tanpa membuka akses jaringan.

Pada ponsel, tabel dapat digeser secara horizontal di wilayah “Hasil pemeriksaan baris”. Pemeriksaan otomatis mencakup lebar 360, 820 dan 1280 piksel serta aksesibilitas dengan Axe. Status aktual dan batas pengujian terdapat pada `evidence.json` dan `native.log`; tangkapan layar parsial dari run gagal hanya boleh diperlihatkan sebagai pratinjau parsial.

## Memeriksa pemulihan

Pilih ID run yang sudah sukses mempunyai sumber, laporan dan hasil rekonsiliasi. Jalankan:

```powershell
node tools/local-review/verify-demo-recovery.mjs <run>
```

Script memverifikasi kepemilikan container/volume dan loopback, mengharuskan sumber berhenti, membuat cadangan baru, lalu memulihkan ke **database baru**. Isi seluruh tabel dan hash sumber/laporan dibandingkan; sumber juga diperiksa tetap sama sesudahnya. Bukti berada pada subfolder `recovery-<waktu>`. Semua container, volume dan bukti dipertahankan; script hanya menghentikan container milik run sendiri. Jangan mengganti argumen dengan nama database aktif.

## Batas akses dan penerimaan

Tinjauan di komputer operator atau berbagi layar tidak memerlukan hosting/domain. Akses dari perangkat lain di jaringan lokal belum diaktifkan; perubahan bind, firewall atau jaringan memerlukan persetujuan terpisah. Tidak ada tunnel publik, akun klien otomatis, atau pembagian data otomatis.

Build dan tes unit tidak cukup untuk menerima demo. Browser sampai unduh CSV, negatif otorisasi/OCC, rollback, konkurensi, scan nyata serta pemulihan harus terbukti; catat pengujian yang masih tertahan. Sisa modul dan konfigurasi usaha tetap mengikuti daftar penerimaan proyek.
