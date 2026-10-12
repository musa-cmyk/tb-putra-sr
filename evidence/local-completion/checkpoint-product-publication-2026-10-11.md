# Publikasi produk/SKU dan demo — checkpoint 14.47 UTC

Proyek TB. Putra SR. Subbagian PUB-ADM-005..010: alur teks, slug, visibilitas produk/SKU teruji. Admin situs/cabang dan gambar canonical masih belum diterima; seluruh versi lokal belum selesai.

Bukti: `.local/local-review/2026-10-11T14-45-26-655Z-d3ad1987ac/evidence.json` PASS, 62 pengujian lulus, 0 gagal, 0 dilewati. Terdiri dari 24 pengujian publikasi produk/SKU, 25 katalog API/browser dan 13 validasi kontak/jadwal/peta. Browser masuk melalui autentikasi API nyata dan proxy Next lokal, tanpa interception API; menampilkan SKU, mempratinjau, membatalkan preview setelah perubahan isian, menerbitkan produk, menyembunyikan SKU dan menarik produk. Axe pada admin dan tiga halaman katalog di setiap ukuran: 0 pelanggaran. Katalog diuji 360/820/1280 piksel; admin baru 1280 piksel.

Negatif: tanpa sesi/izin, perusahaan lain, hanya cakupan cabang, DENY mengalahkan ALLOW, master nonaktif, SKU tak layak jual, slug bentrok/historis, versi lama, payload ekstra, idempotency konflik, perlombaan dua perintah dan rollback ketika outbox gagal. Retry hanya menyimpan satu efek. Pembacaan/preview dan publikasi tidak membuat ledger stok, reservasi atau pelanggan.

Pemulihan tiga database sintetis ke target baru cocok pada 77 tabel dan 30 migration, termasuk extension btree_gist. Database sumber tidak berubah karena pemulihan; fingerprint sumber pengujian tidak berubah selama run. Container dan volume uji milik run dibersihkan. Database UAT, pengguna/izin nyata dan jaringan tidak disentuh.

Build API, operations-web dan public-web lulus. Kontrak OpenAPI lint dan pembuatan ulang klien lulus; 47 pemeriksaan kontrak/migrasi lulus. Pemeriksaan lint terarah dan 11 pemeriksaan isolasi lulus. Bukti 340 regresi native terdahulu tetap berlaku untuk cakupan saat diuji; tidak digabung menjadi klaim seluruh v0.1.

Run gagal dipertahankan: 14.41 (bentrok hostname fixture, konteks Axe dan fixture company-scope), 14.43 (setup fixture mengacu kolom versi yang tidak tersedia). Keduanya tidak dihitung sebagai penerimaan; perbaikan tercakup run PASS di atas.

Perubahan utama: migration 000030 menambah katalog 11 permission yang sudah tercantum addendum, tanpa grant/peran bisnis; service/controller publikasi produk dan SKU; kontrak publication-products.yaml dan generated client; UI `/admin/publication/products`; runner `--publication` dan fixture/native/browser tests. Logo asli disalin tanpa perubahan ke public-web/public/brand; tema publik navy/merah. Informasi toko owner hanya diterapkan pada fixture demo Data contoh. Tautan Maps persis dipertahankan, tetapi browser peninjauan tidak tersedia sehingga pin/alamat belum dicocokkan secara independen.

Kuota resmi 14.44.46 UTC: 14% terpakai, 86% tersisa pada jendela mingguan yang tersedia; jendela lain tidak tersedia. Biaya kredit per bagian tidak tersedia. Langkah berikut: PUB-ADM-011..014 (cabang), kemudian pengaturan situs dan demonstrasi penyiapan bisnis dengan nilai fiktif/Simulasi.

Jalankan lokal terisolasi: `node tools/local-review/verify-local.mjs --publication` setelah build API dan kedua web. Perintah membuat database sendiri, menolak URL/target existing, menyimpan bukti/pemulihan dan membersihkan sumber daya milik run. Galeri mandiri: `node tools/local-review/make-gallery.mjs --standalone`; buka berkas HTML keluaran pada laptop atau tinjau melalui berbagi layar. Tidak ada hosting/tunnel/akses LAN diaktifkan.
