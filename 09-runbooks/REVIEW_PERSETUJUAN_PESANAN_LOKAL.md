# Review persetujuan dan pemulihan pesanan lokal

Untuk klien, buka `.local/REVIEW_PERSETUJUAN_PESANAN_2026-10-16.html` langsung di browser komputer ini, atau tampilkan melalui berbagi layar. Galeri menyimpan delapan tangkapan layar browser nyata dengan data sintetis. Galeri bekerja tanpa internet, Docker, akun atau password. Pilihan layar hanya mengganti gambar; perubahan pesanan tetap dilakukan aplikasi saat pengujian, bukan melalui galeri.

Urutan peninjauan: harga manual diajukan bersama konfirmasi pesanan sehingga pesanan menjadi PENDING; checker independen dapat mengembalikan untuk diperbaiki. Setelah request benar-benar REJECTED, CANCELLED atau EXPIRED menurut server, petugas berizin dapat memilih revisi atau pembatalan dengan catatan wajib. Pembatalan juga memerlukan alasan canonical. Request pemeriksaan lama tidak ditulis ulang. Versi pesanan yang sudah berubah ditolak dan harus dimuat ulang; aplikasi tidak mengulang perintah diam-diam.

Untuk delivery ON_CONFIRM pada jalur yang membutuhkan pemeriksaan ini, PENDING belum merupakan konfirmasi efektif dan belum mencadangkan stok. Persetujuan terakhir mencatat konfirmasi efektif, APPROVED dan reservasi dalam satu transaksi. Langkah persetujuan antara tetap IN_REVIEW tanpa reservasi. Pengulangan perintah tidak membuat reservasi kedua. Demo yang disetujui tidak memakai expiry otomatis: stok dilepas melalui pembatalan pesanan resmi. Ini bukan penetapan kebijakan expiry usaha.

Galeri memakai run `20261016041128999_848066` untuk tujuh layar dan run tambahan `20261016041813764_f83053` untuk layar APPROVED yang sudah selesai memuat konteks pembatalan. Semua gambar berasal dari aplikasi lokal dengan bundle produksi; tidak ada gambar buatan atau data pelanggan usaha. Delapan pemeriksaan Axe pada alur utama serta satu pemeriksaan tambahan tidak menemukan pelanggaran; lebar halaman tidak melampaui layar yang diuji.

Konfirmasi tunai belum berarti menerima uang. Irisan ini belum membuat invoice, POST, piutang, pembayaran atau pengeluaran fisik. Pemulihan G2 sudah diuji lokal; seluruh LOCAL025 dan seluruh toko belum selesai. Kredit, perhitungan exposure, aturan tunggakan dan override kredit tetap membutuhkan kontrak serta keputusan owner. Lampiran pada alasan pemulihan tertentu juga belum didukung. Batas rinci dan bukti ada di `evidence/local-completion/LOCAL025_BAGIAN_7_2026-10-16.md`.

## Menjalankan ulang secara teknis

Dari root checkout `pricing-foundation`, gunakan Node dan Docker Desktop yang sudah tersedia. Jangan memasukkan URL database, akun atau kredensial usaha. Launcher membuat database baru milik run pada loopback, memakai fixture sintetis, menyimpan bukti, lalu menghentikan layanan miliknya. Bukti, dump, database dan volume lama dipertahankan. Jangan menjalankan ulang pengujian yang sudah sah tanpa perubahan atau kegagalan yang memerlukannya.

```powershell
# Hanya bila source UI berubah: buat salinan build produksi terisolasi.
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-sales-approval-web.mjs
# Browser memakai pointer build khusus G2, bukan pointer demo lama.
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-order-approval.mjs browser

# Untuk perubahan API/domain yang memerlukan pengujian ulang terkait.
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-order-approval.mjs native
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-order-approval.mjs http

# Build worker baru sebelum kampanye recovery, tidak memakai bundle historis.
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-sales-approval-recovery.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-order-approval.mjs recovery
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-order-approval.mjs upgrade
```

Mode terarah `race`, `quorum`, `lineage`, `assignment`, `recovery-submit` dan `browser-approved` tersedia untuk kasus terdampak saja. Jalankan berurutan, satu kampanye berat setiap saat. Estimasi tambahan saat Docker sudah aktif ialah PG/API/margin 2 GiB + cadangan 1 GiB; engine dingin 4+1 GiB. Next 2+1 GiB, Chromium 1+1 GiB, dan build produksi 3+1 GiB. Committed wajib di bawah 90%, cadangan aktif minimal 1 GiB. Guard scanner lama tidak dilonggarkan. Rencana fase: `00-governance/LOCAL025_PHASE_RESOURCE_PLAN_2026-10-15.md`.

Pertumbuhan D kumulatif tetap maksimal 7 GiB dari baseline owner 19.466.752.000 byte; free D minimal 10 GiB. C maksimal 5 GiB dengan koreksi pemulihan pengguna yang telah dicatat dan free C minimal 12 GiB. Jangan mengubah baseline atau menghapus bukti agar preflight lolos. Hasil ada di `.local/local024-native/<run>/`; percobaan gagal tetap disimpan sebagai gagal. Bukti gabungan dan pengujian ulang terarah dijelaskan terbuka dalam laporan.

Recovery membunuh worker sebelum commit dan setelah commit sebelum respons untuk SUBMIT, RETURN, APPROVE, REVISE dan CANCEL, lalu mengulang dengan proses baru. Selain restart PostgreSQL, dump benar-benar dipulihkan ke database baru milik pengujian dan hash seluruh 97 tabel dibandingkan. Database sumber dan UAT tidak dipulihkan atau ditimpa.

Demo interaktif baru memerlukan sesi lokal khusus dengan kredensial sintetis untuk sesi tersebut; jangan mencari password container lama. Galeri dan berbagi layar tidak membuka akses perangkat lain. Akses LAN hanya opsi rencana, dan perubahan jaringan memerlukan persetujuan tersendiri. Tidak ada hosting, domain, tunnel, firewall, publikasi GitHub, merge atau deploy pada tahap ini.
