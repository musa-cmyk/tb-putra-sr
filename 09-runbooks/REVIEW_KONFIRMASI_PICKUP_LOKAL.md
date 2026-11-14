# Review konfirmasi pickup contoh — LOCAL025 bagian 1

## Untuk pengguna dan klien

Buka `.local/REVIEW_KONFIRMASI_PICKUP_2026-10-15.html` pada browser komputer ini. Galeri memuat empat tangkapan layar hasil browser nyata: draf, penolakan stok gabungan, berhasil pada ponsel, dan hasil sesudah layanan dijalankan ulang. Semua angka dan identitas adalah sintetis. Galeri dapat ditinjau saat berbagi layar; tidak mengirim data, membuat akun, atau membuka aplikasi ke luar komputer.

Bagian ini membuktikan perubahan DRAFT → CONFIRMED untuk pickup walk-in harga standar, bukan penjualan lunas. Kasir belum menerima uang atau mengeluarkan stok; invoice/POST adalah LOCAL026. Harga manual, pelanggan terdaftar/kredit dan delivery belum dibuka pada command konfirmasi ini. Pesan penolakan dan status tersimpan terlihat pada layar.

Untuk demo manual pada lingkungan sintetis terverifikasi yang disiapkan pengembang: login kasir contoh, pilih cabang/gudang/counter, buat dan simpan draf di `/pos`, lalu buka `/sales/confirm`. Masukkan UUID order tersimpan, klik **Muat order**, tinjau, lalu **Konfirmasi order contoh**. Halaman detail/galeri menunjukkan nomor dokumen; UUID hanya diperlukan pada halaman review bagian ini. Jangan menggunakan akun/data usaha nyata atau mengaktifkan runtime ke UAT untuk mencoba panduan ini.

Layanan pengujian otomatis berhenti sesudah selesai. Tidak ada URL demo permanen atau akun/password klien yang dibagikan. Permintaan akses LAN perlu rencana dan persetujuan terpisah jika mengubah konfigurasi jaringan; jangan menambah tunnel, firewall rule, hosting/domain.

## Mengulang bukti oleh pengembang

Dari root checkout `pricing-foundation`, gunakan Node yang sudah terpasang. Jalankan berat satu per satu. Perintah membuat PostgreSQL demo baru dan mempertahankan volume/log/bukti setelah container dihentikan:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm.mjs native
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm.mjs http
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm.mjs browser
```

Runner menolak UAT/target luar: loopback, nama DB, marker, label, image dan volume harus sesuai run sendiri. Browser memerlukan salinan source dev dengan hash halaman yang sama; runner memeriksanya sebelum membuat DB. Tidak membaca `.env` usaha, tidak memasang dependency, dan tidak mengubah grant usaha. Guard RAM memakai tambahan beban per fase ditambah reserve 1 GiB; batas scanner 6 GiB tidak digunakan untuk browser ini karena tidak ada scan file. Migration 000040 hanya diterapkan pada DB sintetis ini.

Hasil ada di `.local/local024-native/<run>/`; nama lama LOCAL024 dipertahankan agar guard ownership existing tetap kompatibel, sedangkan `local025Part` mengidentifikasi tahap baru. Bukti browser yang diterima: `20261015135921910_1c5258`, `sales-confirm-browser-proof.json` dan `runner.json`. Jangan menghapus volume atau bukti tanpa izin cleanup yang spesifik.

Pemeriksaan statis dapat diulang melalui `.local/local025-static.mjs`; build API diarahkan ke `.local/local025-api-build-20261015`. Build Operations dilakukan pada salinan source oleh `prepare-pos-operations.mjs`, sehingga WIP generated file app asli tetap terlindungi.

## Batas penerimaan

13 uji native, 7 uji HTTP dan satu cerita browser dengan lima checkpoint merupakan bukti bagian pertama. Tiga pemeriksaan Axe menghasilkan nol pelanggaran, tiga pemeriksaan overflow lulus, dan empat screenshot tersedia. Restart Next/server API benar-benar dijalankan; rekonsiliasi terpisah juga membaca hasil setelah PostgreSQL stop/start. Ini bukan kill proses API di tengah transaksi atau restore backup. Hasil lain harus dibaca pada laporan LOCAL025, termasuk yang masih harus diuji. Progres global tetap 53% pada rubric 42 paket; LOCAL025 belum diterima seluruhnya.
