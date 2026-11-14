# Review lampiran harga demo lokal

Kontrak owner: `00-governance/ATT_SALES_DEMO_01_OWNER_DECISION_2026-10-15.md`. Semua gambar, akun, izin dan transaksi dalam demo berasal dari data sintetis terpisah. Jangan mengarahkan runner ke UAT atau data usaha.

Untuk review klien, buka galeri `.local/REVIEW_LAMPIRAN_HARGA_DEMO_2026-10-15.html` pada komputer pengguna dan tampilkan melalui berbagi layar. Baca status penerimaan di `evidence/local-completion/ATT_SALES_DEMO_01_2026-10-15.md` terlebih dahulu; gambar antrean tidak membuktikan berkas sudah lolos scan. Galeri hanya menampilkan tahap yang mempunyai bukti tersimpan.

Urutan penjelasan:

1. Pilih draf tersimpan. Alasan tertentu membutuhkan bukti, sehingga proposal belum dapat disimpan sebelum file diterima.
2. Unggah satu PNG sintetis maksimal 1 MiB. Server memeriksa ukuran, format, hash, perusahaan, parent, sesi dan izin. Status antrean berarti masih menunggu pemeriksaan lokal.
3. Operator menjalankan pemeriksaan lokal saat browser dan Next sudah berhenti. Jika RAM tidak cukup, scanner menolak berjalan. Jangan menurunkan guard atau menutup aplikasi orang lain otomatis.
4. Sesudah pemeriksaan berhasil, buka kembali tampilan. Satu UUID bukti dapat dipakai bersama pada beberapa baris draf yang sama. Unduhan privat harus cocok hash-nya dengan bukti dalam snapshot.
5. Untuk harga di bawah minimum, checker yang berbeda membuka assignment persetujuannya, membaca bukti dan mengambil keputusan. Draf yang tersimpan tetap belum merupakan penjualan final.
6. Tunjukkan hasil penolakan dan pemulihan hanya jika laporan menyatakan tahap tersebut sudah diuji. Database tanpa bytes privat belum merupakan pemulihan lengkap.

## Perintah di checkout pengembang

Jalankan dari `D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation`, satu kampanye berat pada satu waktu. Gunakan Node, dependency dan image yang sudah terpasang; tidak ada instalasi atau pull otomatis.

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-sales-files-scanner.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files-browser.mjs
```

Perintah persiapan scanner memverifikasi volume milik demo, versi engine dan tanda tangan definisi. Hanya bila definisi tidak segar, ia memperbarui definisi dari mirror resmi yang sudah disetujui. Pemeriksaan metadata tidak memindai gambar. Update dan scan tetap mempunyai guard kapasitas sendiri.

Runner browser membuat database sintetis baru, API/Next pada loopback dan akun sementara, lalu menjalankan browser, scanner dan pemulihan secara bertahap. Pemulihan membuat database tujuan baru dan namespace bytes baru; tidak memulihkan ke database sumber atau UAT. Layanan milik kampanye dihentikan setelah tes. Bytes, log, screenshot, database, volume dan cadangan dipertahankan sampai ada keputusan cleanup tersendiri.

Browser upload, worker scan dan browser review berjalan dalam proses berurutan. Worker memakai Node/tsx yang sudah terpasang dan tidak memuat Vitest/Playwright/Next. Sebelum memindai ia tetap memeriksa guard kapasitas yang sama. Saat resume, sesi browser fixture dari fase yang sudah berakhir ditutup dengan riwayat; sesi aktor rekonsiliasi dan batas sesi tidak diubah.

Pengujian terarah:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files.mjs --negative
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files.mjs --foundation
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files.mjs --independent
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files.mjs --remaining
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-files-browser.mjs --queue-only
```

Mode terarah memang melewati kasus di luar pilihannya. `--queue-only` selalu dilaporkan parsial: tidak membuktikan scan, penerimaan, unduhan checker atau pemulihan. Kegagalan scanner yang disimulasikan juga tidak sama dengan bukti deteksi malware nyata.

Jika kampanye berhenti sesudah unggah tetapi sebelum review selesai, operator dapat memakai `verify-sales-files-browser.mjs --resume=<run>` dengan ID run yang tertera pada hasil. Runner hanya menerima checkpoint browser ATT yang sudah berhenti, memverifikasi label container/volume, image, loopback dan marker database. Ia melanjutkan scan bila belum CLEAN, atau hanya review bila scan sudah valid. Password koneksi PostgreSQL sintetis milik kampanye dirotasi acak di memori; password lama tidak dibaca. Laporan attempt baru disimpan terpisah.

Resume membutuhkan sesi pembuat yang masih sah pada saat scan. Jika sesi sudah kedaluwarsa, jangan melonggarkan masa berlaku untuk memaksa scan; jalankan kampanye sintetis baru atau ikuti pembatalan intake yang diizinkan. Jangan mengulang review harga yang sudah PASS. Mode `--download-review=<run>` hanya untuk memeriksa perubahan pada jalur unduhan dari checkpoint CLEAN, tanpa mengulang scan, persetujuan harga atau restore yang sudah sah.

Belum tersedia sesi demo permanen atau akun klien untuk dibagikan. Review interaktif perlu operator mendampingi lingkungan sintetis. Hosting, domain, tunnel dan bind non-loopback tidak digunakan. Akses dari komputer lain melalui jaringan lokal hanya opsi rencana yang memerlukan izin bila mengubah konfigurasi.

## Batas penerimaan

Runtime lampiran default tertutup; hanya fixture lokal dengan identitas database terverifikasi yang dapat mengaktifkannya. Ini belum konfigurasi operasional usaha. Lampiran tidak memberikan hak mengubah harga, melewati allowance, menyetujui usulan sendiri, menjual atau mengubah stok/kas. Integrasi confirm harga/pajak/reservasi/kredit ada pada LOCAL025 dan POST final pada LOCAL026.

Intake pending/failed/rejected dapat dibatalkan pembuat yang masih berwenang, tanpa menghapus bytes. Pemulihan proses yang mati tepat saat status SCANNING belum dibuktikan dan belum mempunyai lease otomatis. Jangan mengklaim semua bentuk crash recovery sudah ditangani.
