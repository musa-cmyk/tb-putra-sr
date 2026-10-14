# Review kasir Operations LOCAL-024

Gunakan data sintetis lokal. Keputusan owner L024-LKP-01..04 mengizinkan lookup serta DRAFT walk-in/pickup pada lingkungan tes yang ownership-nya terverifikasi. Provider aplikasi normal tetap unavailable. Tidak ada perubahan data UAT atau akun usaha.

## Meninjau bersama klien

1. Buka `.local/review-local024-operations.html` di Chrome pada komputer pengguna. Galeri menampilkan tangkapan layar `/pos` Operations nyata, bukan gambar rancangan. Desktop, tablet dan ponsel memakai data sintetis yang sama.
2. Jelaskan harga acuan, stok dalam satuan dasar, keranjang, serta subtotal/pajak latihan/pembulatan/total yang dihitung server. Pajak latihan 10% bukan kebijakan pajak usaha.
3. Simpan dan hold tetap berstatus DRAFT. Hold tidak menahan stok; pembayaran, confirm dan post belum tersedia. Histori menampilkan versi terakhir yang dibuka, dan tidak mengalihkan barang/satuan nonaktif ke pilihan lain.
4. Pengguna dapat berbagi layar secara manual. Galeri tidak membuka akun maupun koneksi eksternal. Review jaringan lokal memerlukan rencana dan persetujuan tersendiri jika konfigurasi harus diubah.

## Mengulang pembuktian

Jalankan dari checkout `pricing-foundation` menggunakan Node dan Docker Desktop yang sudah tersedia. Satu tahap pada satu waktu. Jangan memasukkan URL database usaha atau UAT.

```powershell
Set-Location 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs lookup
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs pos-browser
```

`lookup` memeriksa adapter baru dan regresi writer. `--prepare-dev` menyalin sumber Operations tanpa `.env`, `.next`, rahasia maupun WIP generated; dependency existing dipakai melalui junction. `pos-browser` memakai Next.js development yang sebenarnya, modul autentikasi/konteks existing, API Sales dan PostgreSQL native terpisah. Login, pemilihan konteks dan aktivitas kasir melalui browser; token tidak ditulis ke bukti. Tes berjalan otomatis/headless, lalu seluruh layanan miliknya ditutup.

Runner membuat target baru berlabel/purpose, memverifikasi ownership sebelum migration, memakai loopback dan tidak menerima target eksternal. Bukti berada di `.local/local024-native/<run>/`: `runner.json`, `tests.json`, `operations-pos-proof.json` serta tiga PNG. Container berhenti, volume/bukti dipertahankan. Jangan prune atau menghapus bukti/cadangan.

Guard kapasitas memakai estimasi beban baru dan reserve sistem 1 GiB, commit di bawah 90%, disk minimal 6 GiB, serta satu pekerja. Ini merupakan anggaran fase; bukan pengukuran peak universal. Jika runner berhenti, baca hasilnya dan jangan menjalankan runner berat lain bersamaan.

## Batas penerimaan

Build produksi Operations masih gagal pada 12 halaman existing yang mengekspor komponen tambahan dari `page.tsx`. Bukti browser memakai mode development terisolasi; jangan menyebut build produksi lulus. Perbaikan halaman tersebut perlu dikoordinasikan agar tidak menimpa pekerjaan lain.

Tahap ini membuktikan lookup dan DRAFT terbatas. Pelanggan teridentifikasi, delivery, diskon/fee positif, harga manual, transaksi final, pembayaran/AR/AP/kas, backup terenkripsi/PITR/RPO/RTO usaha, seluruh PRD dan penerimaan klien tetap di tahap lain. Recovery DRAFT terisolasi yang sudah lulus dapat dipakai sebagai bukti terpisah, bukan klaim pemulihan seluruh usaha. Indeks penerimaan dan angka baseline 49,25% tidak dinaikkan oleh panduan ini.
