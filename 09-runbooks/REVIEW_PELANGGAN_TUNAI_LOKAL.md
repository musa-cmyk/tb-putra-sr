# Review pelanggan terdaftar untuk pesanan tunai

Khusus data sintetis lokal LOCAL025 bagian5. CASH tidak memerlukan profil kredit. Harga memakai sumber canonical dengan urutan kontrak pelanggan, segmen, cabang lalu global; kandidat setara yang ambigu ditolak. Kredit tetap memerlukan profil/term/limit, exposure dan aturan yang belum lengkap.

## Meninjau tampilan

Buka `.local/REVIEW_PELANGGAN_TUNAI_2026-10-15.html` langsung di browser komputer ini atau tampilkan lewat berbagi layar. Galeri berisi lima layar hasil browser nyata run `20261015183301285_8fec78`, termasuk pilihan yang belum disimpan, harga kontrak tersimpan, tampilan ponsel, konfirmasi dan muat ulang. Empat titik alur serta lima pemeriksaan Axe dan lebar tampilan lulus. Laporan `evidence/local-completion/LOCAL025_BAGIAN_5_2026-10-15.md` menjelaskan batas yang masih belum selesai. Galeri delivery bagian 4 tetap tersedia sebagai bukti versi sebelumnya.

Urutan demo: kasir memuat UUID draf, mencari pelanggan aktif minimal dua karakter, memilih pelanggan, lalu menyimpan hitung ulang. Pemilihan layar yang belum disimpan menutup tombol konfirmasi. Setelah disimpan, nama pelanggan dan total dibaca ulang dari server. Konfirmasi CASH menambah status/versi dan witness; pembayaran tetap NOT_STARTED. Delivery mencadangkan stok hanya dengan kebijakan efektif yang sudah disetujui; tanpa kedaluwarsa otomatis, pelepasan melalui pembatalan resmi. Pelanggan yang menjadi nonaktif menahan konfirmasi baru, tetapi tidak menghalangi pembatalan untuk melepas stok.

Pencarian hanya mengembalikan nomor/nama/ID maksimal25 pelanggan aktif dalam perusahaan yang sama. Tidak membuka kontak, saldo, profil kredit, harga minimum, cost atau izin master. CASH bukan bukti uang diterima. Tidak ada invoice, POST atau pengeluaran fisik pada irisan ini.

## Mengulang pengujian

Dari checkout `pricing-foundation`, gunakan Node dan Docker Desktop yang sudah tersedia. Jangan memasukkan URL database atau kredensial usaha. Launcher membuat database baru dengan identitas milik run di127.0.0.1, menjalankan fixture sintetis, menyimpan bukti, lalu menghentikan container. Volume/bukti dipertahankan.

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs native
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs http
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs regression
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs http-regression
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs upgrade
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs browser
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-sales-registered-recovery.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-registered-cash.mjs recovery
```

Jalankan berurutan, satu kampanye berat pada satu waktu. Docker yang sudah aktif sudah terhitung dalam Available. Estimasi tambahan saat engine siap adalah PG/API/margin 2 GiB ditambah cadangan 1 GiB; engine belum siap tetap 4+1 GiB. Sesudah PG/API siap, Next memerlukan tambahan 2+1 GiB, lalu Chromium 1+1 GiB. Committed harus di bawah 90%; cadangan aktif minimal 1 GiB. Scanner mempertahankan guard terpisah. Rincian ada di `00-governance/LOCAL025_PHASE_RESOURCE_PLAN_2026-10-15.md`. Pertumbuhan kumulatif D maksimal 7 GiB dari baseline owner yang sama, C 5 GiB dengan koreksi pemulihan pengguna yang sudah dicatat; free D minimal 10 GiB dan free C 12 GiB. Build produksi salinan terisolasi memakai `tools/local-review/verify-sales-registered-cash-build.mjs`.

Hasil di `.local/local024-native/<run>/`. Percobaan gagal atau preflight ditolak tetap disimpan dan tidak dijumlahkan sebagai kasus lulus. Worker recovery memakai manifest sumber baru; bukti bagian4 tetap historis. PG restart/proses mati tidak sama dengan uji backup/restore penuh.

Browser otomatis menutup seluruh server miliknya. Presentasi dapat memakai galeri atau berbagi layar dari komputer ini. Demo interaktif baru perlu sesi khusus dengan kredensial sintetis yang dikelola untuk sesi itu; jangan mencari password pada container lama. Tidak membuka hosting, domain, tunnel, firewall atau akses perangkat lain. Rencana akses LAN memerlukan persetujuan tersendiri bila mengubah konfigurasi jaringan.
