# Bukti tahap katalog baca lokal — 11 Oktober 2026

Status bagian ini: **alur katalog baca berhasil diuji**. Status seluruh modul public dan seluruh versi lokal tetap **sedang dikerjakan**. Hasil ini tidak menerima penerbitan admin, harga numerik, gambar produk, transaksi penjualan atau seluruh kriteria PRD.

Checkout `pricing-foundation`, branch `feat/pricing-foundation`, HEAD `a65f74356aa2b2abc66d54c45f5b94789ba8907e`. Perubahan belum disimpan ke commit atau dipublikasikan. Database UAT yang dipertahankan tidak dimigrasikan, dipulihkan, atau diubah.

## Perubahan aplikasi yang dapat ditinjau

- Migrasi `000029_public_catalog_visibility.sql` menambah atribut publik pada produk, SKU dan cabang, dengan default belum publik. Slug unik per perusahaan; slug yang pernah diterbitkan tidak dapat diganti tanpa jalur migrasi/redirect yang disetujui. Migrasi 26–29 hanya diterapkan pada database uji baru dalam tahap ini.
- Modul API `public-catalog` menyediakan `PUB-API-001` sampai `PUB-API-005`: profil situs, daftar produk, detail produk, kategori dan cabang publik. Data dibaca dari PostgreSQL canonical dan dipilih melalui hostname PUBLIC yang aktif serta terverifikasi.
- Respons memakai daftar kolom yang diizinkan. Data pelanggan, UUID master, harga minimum, kontrak pelanggan, jumlah stok, catatan internal dan kredensial tidak dikirim ke pengunjung. Cursor ditandatangani dan terikat pada filter serta perusahaan. Pembacaan mengulang pemeriksaan hostname canonical agar pencabutan tidak tertutupi cache resolver.
- Aplikasi public-web kini mempunyai beranda, katalog, detail produk, tentang, lokasi dan kontak. Enam rute memakai data API sebenarnya, pencarian serta navigasi. Halaman yang tidak sah menghasilkan 404. Harga tetap kontak/sembunyi dan stok tetap konfirmasi toko saat integrasi kebijakan belum tersedia.
- OpenAPI dan client yang dihasilkan diperbarui. Metadata izin dan idempotensi pada lima mutasi Pricing diselaraskan dengan kontrak yang sudah ada; aturan bisnis serta hak akses Pricing tidak diganti.

## Bukti pengujian katalog

Run terbaru dengan label demo bahasa Indonesia:

`.local/local-review/2026-10-11T13-42-56-671Z-186ebe6f22/evidence.json`

| Pemeriksaan | Hasil | Batas bukti |
|---|---|---|
| Kebijakan publik serta integrasi | 37 lulus, 0 gagal, 0 dilewati | 12 tes kebijakan dan 25 tes integrasi, termasuk 3 skenario browser |
| Browser → Next → API → PostgreSQL | Lulus pada 360, 820, 1280 px | Tidak menggunakan intersepsi API atau respons API palsu |
| Enam rute dan detail tidak ditemukan | Lulus | Beranda, katalog, detail, tentang, lokasi, kontak; slug tidak sah 404 |
| Data canonical berubah | Pembacaan berikutnya mengikuti perubahan | Tidak membuktikan perintah penerbitan admin |
| Pengujian negatif | Lulus | Produk/SKU tersembunyi, produk nonaktif/bukan jual, context perusahaan palsu, hostname dicabut, cursor rusak/filter berbeda, query tidak sah, situs tidak diterbitkan |
| Jam buka dan kontak | Lulus | Zona waktu, batas tutup, hari libur, jadwal tidak sah, nomor tidak sah; tidak mengirim pesan |
| Aksesibilitas otomatis | Tidak ada pelanggaran pada layar yang diperiksa | Beranda/katalog/detail pada tiga ukuran; bukan sertifikasi aksesibilitas penuh |
| Pembacaan tidak memutasi transaksi | Jumlah pelanggan, reservasi, ledger, audit, outbox dan idempotensi tetap | Berlaku untuk rangkaian pembacaan yang diuji |
| Cadangan dan pemulihan | Tiga database dipulihkan ke tiga database baru | Seluruh 77 tabel cocok jumlah dan SHA256 isi; 29 migrasi dan ekstensi `btree_gist` terverifikasi pada setiap hasil |
| Isolasi dan pembersihan | Lulus | Sumber sintetis tetap, fingerprint sumber kode tetap, container/volume uji dibersihkan dengan pemeriksaan identitas |

18 gambar tersedia di folder `browser/` pada run yang sama. Galeri `review-klien.html` dapat dibuka di komputer pengguna atau ditinjau lewat berbagi layar. Tampilan beranda komputer dan detail ponsel juga diperiksa secara visual; tidak ada teks terpotong pada contoh yang diperiksa.

Tes kontrak, migrasi dan public-web health setelah perbaikan kontrak: **48 lulus, 0 gagal**. Pemeriksaan tipe API/database/public-web serta build public-web lulus; keenam rute data publik adalah rute dinamis. Build sendiri bukan bukti penerimaan alur bisnis.

Regresi PostgreSQL seluruh slice existing dijalankan ulang setelah penambahan migrasi 29 serta perbaikan alat pemeriksaan: **340 lulus, 0 gagal, 0 dilewati**, run `.local/local-review/2026-10-11T13-31-04-713Z-ffc1be6337/evidence.json`. Tiga database dipulihkan ke tiga database baru; masing-masing 77 tabel, 29 migrasi dan ekstensi cocok, sumber tetap dan pembersihan berhasil. Pengaman isolasi juga diuji ulang: **11 lulus, 0 gagal**. Hasil-hasil ini berasal dari suite berbeda; pengulangan run lama tidak dihitung sebagai tambahan cakupan.

## Kegagalan yang dipertahankan

Run pertama katalog melewati tes integrasi karena fixture belum membuat konversi satuan dasar SKU secara canonical; fixture diperbaiki memakai layanan Product/SKU existing. Dua run berikutnya menemukan masalah konteks Axe browser dan penantian navigasi yang terlalu dini. Semuanya dipertahankan sebagai bukti dan sudah diperbaiki sebelum run lulus.

Percobaan browser Pricing/pelanggan di `.local/local-review/browser-2026-10-11T12-36-20-321Z-ab363536/` mencatat 57 skenario UI berhasil di log, tetapi proses melewati batas waktu saat penyelesaian dan run berstatus FAIL. Respons API pada percobaan ini memakai fixture; hasil tersebut **tidak dihitung sebagai penerimaan end-to-end Pricing/pelanggan**. Server uji yang tersisa dihentikan setelah identitas prosesnya diverifikasi.

Run regresi `2026-10-11T13-25-07-923Z-879160114f` menemukan satu tes Pricing yang mengunci jumlah migrasi 28, padahal katalog menambah migrasi 29. Pembanding pemulihan juga membandingkan urutan properti JSON keluaran tabel. Perbaikannya memeriksa keberadaan migrasi Pricing 26–28 dan minimal jumlah foundation, sedangkan pemeriksaan release tetap memverifikasi seluruh migrasi; urutan tabel pada snapshot dibuat deterministik. Pemeriksaan jumlah serta SHA256 isi setiap tabel tetap berlaku. Run gagal tidak dihapus dan tidak dilabeli lulus.

## Yang belum diterima

| Bagian | Pekerjaan berikutnya |
|---|---|
| Penerbitan admin | PUB-ADM-001–014, preview, izin/scope, ETag, idempotensi, audit dan outbox; saat ini fixture menyiapkan penanda publik langsung pada database uji |
| Harga dan stok publik | SHOW_PRICE dari kebijakan/daftar harga publik aktif dan scope cabang; status ketersediaan dari kebijakan canonical; sekarang tidak ada nominal atau jumlah stok yang dibuka |
| Gambar, logo, peta, promo | Pemilihan lampiran publik accepted/clean, URL peta yang diizinkan, periode promo; placeholder saat ini tidak mewakili foto produk selesai |
| Pemulihan menyeluruh | Uji pemulihan proses usaha, mesin penuh serta sasaran waktu pemulihan; belum mengubah atau memulihkan UAT |
| API publik lanjutan | Pengujian beban, kasus rate-limit 429 beserta envelope, dan pemeriksaan aksesibilitas/manual lebih luas |
| Toko keseluruhan | Sales/kasir, pembayaran, utang/piutang/kas, delivery, retur dan laporan belum selesai. Daftar penerimaan membedakan empat status dan tidak mengubahnya menjadi selesai berdasarkan build |

Publikasi admin merupakan tahap implementasi independen yang dapat dilanjutkan dalam cakupan yang disepakati. Integrasi harga manual ke penjualan memerlukan penyelesaian kontrak teknis K-PRC-02/Sales yang dicatat di [keputusan lanjutan](keputusan-lanjutan.md).

Panduan demo: [LOCAL_CLIENT_REVIEW.md](../../09-runbooks/LOCAL_CLIENT_REVIEW.md). Daftar penerimaan seluruh cakupan: [acceptance-inventory.md](acceptance-inventory.md).
