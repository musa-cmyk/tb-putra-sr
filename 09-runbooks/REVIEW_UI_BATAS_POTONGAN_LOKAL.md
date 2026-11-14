# Review UI batas potongan lokal

Buka `.local/REVIEW_UI_BATAS_POTONGAN_2026-10-15.html` pada komputer pengembang. Galeri berisi tangkapan aplikasi yang benar-benar dijalankan dengan API, login dan PostgreSQL sintetis; dapat ditampilkan kepada klien melalui berbagi layar. Tidak memerlukan hosting, domain, tunnel, akun klien atau perubahan jaringan.

Urutan demo:

1. Jelaskan tiga izin yang terpisah: pengelola batas, kasir override, dan pemeriksa bawah minimum. Mengatur batas tidak memberikan hak kasir atau hak persetujuan.
2. Pada **Batas potongan**, pilih jenis cakupan dan target dari daftar yang dibatasi server. Nominal awal kosong; tanpa konfigurasi allowance tetap nol. Masukkan nilai contoh, periode dan alasan, lalu tinjau ringkasan.
3. **Simpan belum aktif** belum mengaktifkan batas. **Ajukan aktivasi** membaca ulang detail dan membuat pengajuan F0-B; pemeriksa independen menggunakan halaman Persetujuan yang sudah ada.
4. Dalam fixture, batas perusahaan 5,00 dan cabang 3,00 menghasilkan batas efektif 3,00 setelah persetujuan dan waktu mulai. Nilai itu hanya contoh sintetis, bukan kebijakan usaha. Penurunan harga × kuantitas serta diskon baris/nota menggunakan satu allowance bersama.
5. Penonaktifan juga diajukan dan diperiksa. Konfigurasi serta riwayat tetap ada; provider menghitung ulang batas lain, atau nol bila tidak ada.
6. Tunjukkan tampilan ponsel/tema gelap, keadaan izin dicabut, dan penolakan kasir melalui URL langsung. Offline mempertahankan input untuk dipulihkan; server tetap memeriksa izin saat tersambung kembali.

Otoritas pengelolaan existing mensyaratkan cakupan perusahaan dan selected context yang sah; cakupan cabang saja tidak diberi akses baru. DENY cabang tetap menyembunyikan target/cakupan tersebut. Demo tidak menunjuk peran atau orang penyetuju usaha.

## Menjalankan pengujian terisolasi

Jalankan dari root checkout `pricing-foundation`, gunakan dependency serta image PostgreSQL yang sudah terpasang, dan jalankan kampanye berat bergantian:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-limit-ui.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-limit-ui-browser.mjs --positive-only
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-limit-ui-browser.mjs --negative-only
```

Runner menjaga ownership, loopback, kapasitas, target baru dan penghentian layanan miliknya. Next berjalan pada salinan `.local/pos-operations-build/` agar generated WIP checkout tidak ditimpa. Bukti, database dan volume dipertahankan dalam `.local/local024-native/<run>/`. Port dan akun fixture bersifat sementara; jangan membagikan kredensial atau mengarahkan runner ke database aktif/UAT. Tidak perlu mengulang bukti yang masih valid hanya untuk menampilkan galeri.

Opsi `--repair-only` pada runner native, serta `--errors-only`/`--forbidden-only` pada runner browser tersedia untuk kasus terarah ketika kegagalan memang memerlukannya. Hasil dari beberapa run harus dilaporkan sebagai checkpoint terpisah; jangan menyebut semua run sebagai satu kampanye hijau atau menjumlahkan tes berulang.

UI dan API ini tetap hanya runtime sintetis terverifikasi; aplikasi usaha default menolak. Tidak ada migrasi/grant baru pada tahap UI. Lampiran nyata belum tersedia dan memerlukan keputusan/izin terpisah sesuai SB-04. Konfirmasi stok/kredit berada di LOCAL025; posting/invoice dan uang akhir berada pada paket berikutnya. Lihat `evidence/local-completion/LOCAL023025_SYARAT_KONKRET_2026-10-15.md`.
