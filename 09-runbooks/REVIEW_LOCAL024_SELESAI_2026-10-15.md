# Review klien — cart, scan, draf dan hold LOCAL024

Paket ini memakai data sintetis lokal. Draf belum menjadi penjualan; pembayaran, POST, kredit dan delivery belum dibuka. Tidak membutuhkan hosting atau domain.

## Meninjau tampilan

1. Di komputer pengguna, buka `.local/review-local024-acceptance.html` dengan browser. Galeri memuat screenshot Operations asli dan ringkasan alur yang diuji. Klik gambar untuk ukuran asli.
2. Tinjau grid barang/kategori, keranjang desktop, tampilan tablet/ponsel, pesan jumlah invalid, peringatan stok, total server, serta scan berulang dan identitas baris.
3. Bila klien berada di tempat lain, pengguna dapat membagikan layar saat membuka galeri. File galeri tidak membutuhkan akun dan tidak menjalankan transaksi. Jangan membagikan kredensial atau database.

Galeri bukti ini tidak meninggalkan API, web atau database tes dalam keadaan berjalan. Demo interaktif perlu didampingi pengembang pada fixture sintetis; jangan memakai akun/data UAT atau usaha sebagai pengganti fixture. Akses melalui jaringan lokal atau jaringan eksternal tetap merupakan rencana terpisah yang memerlukan persetujuan konfigurasi.

Stok pada galeri adalah acuan saat lookup, bukan reservasi atau janji stok. Sesudah pengambilan gambar, kalimat antarmuka diperjelas menjadi "Harga dan satuan diperiksa saat simpan. Stok acuan bukan reservasi; tampil dalam satuan dasar." Tidak ada perubahan perhitungan atau alur transaksi.

## Bukti dan pengujian ulang terarah

Matriks setiap syarat: `evidence/local-completion/LOCAL024_ACCEPTANCE_2026-10-15.md` dan versi JSON pada nama yang sama. Baca matriks sebelum menjalankan ulang; kampanye yang sudah valid tidak perlu diulang.

```powershell
Set-Location 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft-acceptance.mjs native
```

Adapter menerima tahap `native`, `native-guard`, `browser`, `browser-stock`, atau `browser-lines`, satu per satu. Untuk tahap browser, siapkan dahulu salinan aplikasi dengan `node tools/local-review/prepare-pos-operations.mjs --prepare-dev`. Adapter memverifikasi hash runner existing dan mempertahankan guard ownership/purpose, loopback, RAM/disk, redaksi password tes dan cleanup. Target database bisnis atau URL dari caller tidak diterima. Salinan runner sementara dihapus setelah proses selesai; volume/bukti tes dipertahankan.

Pengujian memakai dependency dan image existing, tanpa instalasi atau pull. Tidak ada commit/push tambahan, merge, deploy, perubahan firewall, tunnel publik, UAT atau aktivasi relay sebagai bagian review ini.
