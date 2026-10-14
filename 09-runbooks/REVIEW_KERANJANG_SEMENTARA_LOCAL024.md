# Review keranjang sementara LOCAL-024

14 Oktober 2026. Komponen cart dari aplikasi existing dipakai pada preview offline dengan data sintetis. **Belum tersimpan sebagai Sales DRAFT**, belum dipasang pada route `/pos`, tidak terhubung ke API/database. Simpan/Hold/Confirm/Pay/Post belum tersedia. Ini tahap independen sambil menunggu penyelesaian konflik total wajib, bukan aplikasi kasir yang sudah diterima penuh.

Pada checkout `pricing-foundation`, buka `.local\review-local024-cart.html` lewat File Explorer. Tidak perlu server, akun, Docker atau internet. Pilih barang/satuan, isi jumlah, atau ketik barcode contoh `00123` lalu Enter. Kode `00456` meminta pilihan satuan; kode `123` tidak dipaksakan menjadi alias `00123`. Kuantitas menerima koma/titik desimal tanpa pemisah ribuan. Dua baris target sama membutuhkan pilihan baris sebelum scan berikutnya.

Uji jumlah tidak sah lalu perbaiki; lihat warning stok yang tidak cukup; gunakan Kosongkan keranjang dan pilih batal/setuju. Tombol Mulai sesi contoh baru membuang state lama. Tutup editor contoh menampilkan kondisi tertutup. Muat ulang mengembalikan data contoh; tidak ada penyimpanan browser atau dokumen usaha. Pengguna dapat melakukan berbagi layar manual. Jangan menganggap stock contoh sebagai saldo nyata atau pilihan satuan contoh sebagai konfigurasi usaha.

Untuk pengembang, pengujian ulang hanya bila source terkait berubah:

```powershell
node node_modules/vitest/vitest.mjs run apps/operations-web/test/pos-cart-state.test.ts apps/operations-web/test/pos-cart-editor.test.tsx --maxWorkers=1 --no-file-parallelism
node tools/local-review/verify-temporary-sales-cart.mjs
```

Runner browser Windows memakai Chromium/esbuild existing, data sintetis, file offline/CSP dan environment browser bersih. Ia memeriksa RAM Available >=6 GiB, committed memory <90%, disk C>=12 GiB/D>=10 GiB, tanpa instalasi atau perubahan OS/jaringan. Browser headless milik run ditutup; keluaran retained di `.local/local024-cart-preview/<waktu>/`. Runner tidak membuat database/akun atau menutup proses lain. Jangan membuka API/write path yang tertahan hanya agar demo bisa terlihat lengkap.

Bukti dan batas: [laporan tahap](../evidence/local-completion/LOCAL024_KERANJANG_SEMENTARA_2026-10-14.md). Pemetaan 10 klausul terhadap acuan: `.local/PENCOCOKAN_LOCAL024_DENGAN_ACUAN_2026-10-14.md`. Rancangan incomplete v0.1 tetap usulan historis yang harus dibaca bersama pemetaan terbaru; persetujuan bersyarat tidak mengesampingkan CMD-01/schema.
