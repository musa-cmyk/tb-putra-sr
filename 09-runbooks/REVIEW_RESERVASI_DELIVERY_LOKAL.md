# Review reservasi delivery dan pembatalan lokal

Seluruh contoh memakai data sintetis. Keputusan L025-RSV-01/02: cadangan dibuat saat konfirmasi delivery ON_CONFIRM; tidak ada kedaluwarsa otomatis. Cadangan dilepas melalui pembatalan pesanan resmi sebelum pembayaran, posting atau pemenuhan. Ini bukan default usaha.

## Review tanpa menjalankan layanan

Buka `.local/REVIEW_RESERVASI_DELIVERY_2026-10-15.html` di browser komputer ini, atau tampilkan melalui berbagi layar. Galeri memuat enam layar hasil browser Operations nyata, termasuk penolakan konfigurasi kosong, cadangan aktif dan pembatalan. Tidak memuat password/token. Bukti rinci: `evidence/local-completion/LOCAL025_BAGIAN_4_2026-10-15.md`.

## Mengulang demo terisolasi

Jalankan dari checkout `pricing-foundation` dengan Node yang sudah terpasang. Docker Desktop harus tersedia. Jangan mengganti target dengan UAT atau menambahkan kredensial usaha. Runner membuat database, volume, akun dan hostname localhost sintetis miliknya sendiri; menyimpan bukti, lalu menghentikan layanan. Tidak meminta instalasi atau menjalankan CI.

```powershell
& 'C:\nvm4w\nodejs\node.exe' node_modules/typescript/bin/tsc -p packages/api-client/tsconfig.json --incremental false
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-delivery.mjs browser
```

Lakukan satu kampanye pada satu waktu. Sebelum memulai, periksa batas kumulatif ruang disk proyek dan RAM. Startup PostgreSQL dingin memerlukan estimasi tambahan 4 GiB plus cadangan 1 GiB; setelah API/PG siap, Next memerlukan tambahan 2 GiB plus cadangan 1 GiB; Chromium tambahan 1 GiB plus cadangan 1 GiB. Guard scanner lama tetap terpisah dan tidak dilonggarkan. Jangan menghapus arsip/volume otomatis ketika kapasitas kurang.

Untuk tes API, native, kompatibilitas migrasi atau pemulihan, ganti tahap `browser` dengan `http-delta`, `native`, `upgrade-race` atau `recovery`. Tahap recovery memerlukan bundle worker baru yang cocok hash sumber:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-sales-delivery-recovery.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-delivery.mjs recovery
```

Hasil berada di `.local/local024-native/<run>/`. Jangan menggabungkan jumlah percobaan gagal dan pengulangan menjadi jumlah kasus unik. Membaca halaman galeri tidak memerlukan Docker.

## Urutan yang diperlihatkan

1. Kasir memuat draf tunai, memilih Diantar, lalu menyimpan perhitungan dan versi baru. Pilihan belum disimpan tidak dapat dikonfirmasi.
2. Konfirmasi tanpa kebijakan efektif ditolak; tidak ada cadangan parsial.
3. Fixture mengajukan konfigurasi sintetis MANUAL_RELEASE melalui alur maker–checker independen. Langkah konfigurasi ini ditata oleh fixture, bukan diklik dari formulir konfigurasi di browser.
4. Kasir mengonfirmasi. Reservasi aktif mengurangi stok tersedia; stok fisik, pembayaran dan ledger belum berubah.
5. Reviewer Inventory dengan company scope yang sudah sesuai melihat sumber Pesanan penjualan. Akun kasir scope cabang tetap ditolak oleh endpoint Inventory existing.
6. Kasir memilih alasan aktif dan menulis catatan, meninjau pembatalan, lalu menekan Ya, batalkan pesanan ini. Status dibaca ulang menjadi CANCELLED dan stok tersedia kembali. Histori cadangan tetap tersimpan.

Pengujian browser berjalan otomatis dan kredensial sintetis tidak ditampilkan. Untuk presentasi langsung yang dapat diklik klien, diperlukan sesi demo baru yang disiapkan khusus dan ditutup setelah selesai; jangan mengambil password dari container atau membuka layanan tes yang sudah dihentikan.

Belum termasuk kredit/exposure, pembayaran, invoice, POST, delivery fisik, retur dan backup/restore penuh. Tidak membuka tunnel, hosting, domain atau firewall. Akses dari perangkat lain pada jaringan lokal merupakan opsi rencana yang memerlukan persetujuan tersendiri bila konfigurasi jaringan diubah.
