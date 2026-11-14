# Panduan review klien di komputer pengguna

Status sampai 13 Oktober 2026: katalog publik, publikasi produk/SKU/cabang, admin baca/pratinjau/terbitkan/tarik situs non-price dan persetujuan publikasi PUB-APR-001..009 telah diuji secara terisolasi. DEMO impor Product/SKU sampai CSV privat juga telah diuji bertahap. Produk dan transaksi demo bersifat sintetis. Kontak, alamat dan jam buka demo mengikuti konfigurasi yang disetujui owner, hanya dalam lingkungan Data contoh; UAT/produksi tidak diubah. Estimasi lokal terbaru 49,25% (rentang penilaian 45-51%): 100 poin/42 paket tetap, 43,5 poin selesai diuji. Perubahan kebijakan harga, gambar canonical, harga numerik dan transaksi kasir masih belum diterima. Rincian hitung lokal: `.local/PENUTUPAN_PROGRES_DEMO_2026-10-13.md`.

## Urutan review singkat tanpa server

Review ini dapat selesai sekitar 5-10 menit. Buka gambar/galeri existing di komputer operator atau lewat berbagi layar manual. Pilih satu ukuran utama 1280, lalu periksa 360 untuk ponsel; 820 tersedia untuk tablet. Tidak perlu menjalankan perintah build, Docker, scanner, browser E2E, login atau membuat transaksi untuk meninjau bukti yang sudah ada.

| Tahap | Berkas yang dibuka dari folder `.local` | Hal yang dijelaskan dan batasnya |
|---|---|---|
| 1. Katalog | `review-klien-mandiri.html` | Beranda, pencarian/detail, lokasi/kontak; harga Hubungi toko, stok Konfirmasi ke toko. Tombol dalam gambar tidak menjalankan aplikasi. |
| 2. Persetujuan situs | `review-site-approval-mandiri.html` | Pembuat dan pemeriksa berbeda, perubahan versi ditolak; situs non-price, bukan perubahan harga atau akun usaha. |
| 3. Impor contoh | `demo-import/20261013124353489_d6a1a0/screenshots/demo-preview-maker-1280.png`, lalu `demo-review-checker-1280.png` dan `demo-reconciled-1280.png` di folder yang sama | Product/SKU hasil pemeriksaan, checker independen, hasil MATCH. Ini data contoh, bukan impor legacy/stock/saldo awal atau penerimaan seluruh aplikasi. |
| 4. File privat | `demo-import/20261013124353489_d6a1a0/report-replay-20261013132230783/screenshots/demo-private-report-1280.png`, lalu `laporan-browser.csv` satu tingkat di atas screenshots | CSV 260 byte adalah laporan **impor Product/SKU**, bukan laporan kuantitas stok. Bukti akun tanpa izin ditolak terdapat pada report-browser.json, tidak ditunjukkan sebagai credential. |

Pada tahap 3/4, ganti akhiran `1280` dengan `360` atau `820` untuk ukuran lainnya. Total bukti impor tersedia 12 gambar: preview, checker, rekonsiliasi dan laporan pada tiga ukuran. Gate diterima secara bertahap pada batch yang sama; manifest run sumber yang gagal sebelum CSV tetap dipertahankan, lalu kelanjutan/replay berhasil. Lihat [bukti DEMO beserta batasnya](../evidence/local-completion/DEMO_IMPOR_PRODUCT_SKU_2026-10-13.md), bukan menganggap satu manifest awal sebagai PASS penuh.

Catat masukan klien dalam bentuk **halaman/gambar — masalah yang terlihat — perubahan yang diharapkan**. Utamakan navigasi, keterbacaan ponsel dan informasi toko. Untuk permintaan transaksi/pajak/retensi/saldo/akses dari perangkat lain, catat sebagai kebutuhan keputusan, jangan menampilkan seolah sudah diaktifkan.

Gunakan CSV yang sudah tersedia secara lokal; jangan membagikan folder `.local`, dump, log lengkap, akun, cookie atau capability. Panduan ini tidak mengirim berkas/pesan otomatis. Instruksi teknis pengujian di bawah hanya untuk verifikasi terpisah ketika diperlukan dan diizinkan, bukan langkah review klien malam ini. [Runbook impor](DEMO_IMPOR_PRODUCT_SKU_LOKAL.md) memuat penjelasan operator dan pemulihan.

## Review tampilan tanpa menjalankan server

1. Buka folder proyek `D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation` melalui File Explorer.
2. Cara sederhana: tekan **Windows+E**, tempel `D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation\.local` pada kolom alamat, lalu klik dua kali **review-klien-mandiri.html**. Galeri terbaru disalin ke nama tetap ini; gambar sudah tertanam dalam satu berkas. Bukti aslinya: `.local\local-review\2026-10-12T12-08-27-917Z-3a8a5b4b16\review-klien-mandiri.html`.
3. Pilih gambar beranda, katalog, detail produk, tentang toko, lokasi, dan kontak. Tersedia ukuran 360, 820, serta 1280 piksel untuk meninjau tampilan ponsel, tablet dan komputer. Klik gambar untuk menyimpan PNG ukuran penuh.
4. Catat masukan tentang tata letak, tulisan, navigasi dan kebutuhan informasi. Galeri tidak mengirim pesan. Tautan Maps owner dipertahankan persis pada demo, tetapi pin dan alamat belum dicocokkan secara independen karena browser peninjauan tidak tersedia.
5. Bila klien berada di tempat lain, pengguna dapat membuka galeri ini saat berbagi layar melalui aplikasi rapat yang biasa dipakai. Berbagi layar dilakukan oleh pengguna; proyek tidak membuat tautan internet, tunnel, atau akun klien.

Galeri terbaru berisi 22 gambar: 18 halaman publik, 3 admin baca/pratinjau dan 1 penerbitan situs. Browser membaca aplikasi Next, API dan PostgreSQL sungguhan pada lingkungan sintetis terpisah. Pencarian, navigasi dan perubahan data telah diuji pada aplikasi berjalan; tombol pada gambar tidak menjalankan aplikasi.

## Menjalankan ulang bukti lokal

Review variasi formulir tema: `.local\review-theme-variants-mandiri.html` berisi 16 gambar transfer/PO/konfirmasi inline/akses pada dua tema dan ukuran 360/1280. **Frontend dengan respons API fixture; tanpa backend/database.** Delapan kasus UI komposit/dua pengaman sudah lulus; 48 axe, keyboard dan cetak simulasi diperiksa. Ini QA tampilan, tidak membuat transaksi/akun/grant. Galeri tema berbasis API/database sebelumnya tetap terpisah. [Laporan variasi tema](../evidence/local-completion/TEMA_VARIASI_FORMULIR_2026-10-12.md) menjelaskan run gagal/batas bukti. Tes terkait setelah perubahan: `node tools/local-review/verify-theme-variants.mjs`, dengan subset tetap pada laporan. Review galeri tidak memerlukan tes ulang.

Tambahan tema admin: buka `.local\review-theme-mandiri.html` untuk **16 gambar** terang/gelap dari run `2026-10-12T21-03-47-692Z-2b28703973`: **16/16 native/browser PASS**, tiga pemulihan **82 tabel/32 migrasi cocok**. Header menyediakan pilihan Tema, tersimpan pada browser. Beranda, Pelanggan, Pricing kosong, Persetujuan kosong dan daftar/detail Sales diuji; formulir/detail seluruh modul serta printer fisik belum diuji. Galeri dapat dibuka tanpa server atau akun dan dipakai untuk berbagi layar manual. Buat ulang dari bukti lulus dengan `node tools/local-review/make-theme-gallery.mjs`; review gambar tidak perlu tes ulang. [Bukti tema admin](../evidence/local-completion/TEMA_ADMIN_LOKAL_2026-10-12.md) mencatat scope, pengujian negatif dan batasnya. Galeri Sales/katalog lama tetap tersedia.

Tambahan tahap Sales: buka `.local\review-sales-mandiri.html` untuk tiga gambar detail draf pada ukuran 360/820/1280 dari run `2026-10-12T14-02-05-814Z-b2e465dee9`, **13/13 native/browser PASS** dan tiga pemulihan 80 tabel/31 migrasi. Ini fondasi baca SAL-01/03. Dokumen dibuat langsung pada fixture berlabel Data contoh; membuat, mengonfirmasi, membayar dan memposting penjualan belum tersedia. Gambar tidak menjalankan transaksi dan tidak memberi akun klien. Bukti katalog 22 gambar di atas tetap berasal dari run publikasi tersendiri.

Lokalisasi Sales berikutnya memperbarui galeri nama tetap itu menjadi **enam gambar**, Indonesia/English pada tiga ukuran, dari run `2026-10-12T16-01-33-897Z-4a24ade3f6`: **14/14 PASS**, pemulihan 80 tabel/31 migrasi cocok. Tanggal daftar/detail menampilkan zona waktu pembaca dengan ISO asli tetap; uang/quantity ditampilkan tepat mengikuti locale. Filter status tetap kode canonical. Galeri run fondasi awal tetap tersimpan. Lihat [bukti lokalisasi Sales](../evidence/local-completion/SALES_LOKALISASI_2026-10-12.md). Review gambar tidak memerlukan tes ulang.

Tahap filter/pemulihan terbaru membuat `.local\review-sales-mandiri.html` berisi **sembilan gambar**, tiga filter Indonesia dan enam detail Indonesia/English, dari run `2026-10-12T17-33-47-460Z-bbbdb028de`: **16/16 PASS**, tiga pemulihan 80 tabel/31 migrasi cocok. Filter cabang/pelanggan sesuai izin, status canonical dan waktu UTC telah diuji lewat API/browser. Tanggal terbalik tidak mengirim request; kegagalan layanan/koneksi menyembunyikan data lama dan isian aman tetap; muat ulang memulihkan daftar/detail. Galeri adalah gambar, bukan tombol transaksi interaktif. Buka lewat Windows+E atau berbagi layar manual; tidak memerlukan server atau akun klien. [Bukti filter dan pemulihan](../evidence/local-completion/SALES_FILTER_PEMULIHAN_2026-10-12.md) mencatat batas penerimaannya.

Tahap kartu ponsel berikutnya memperbarui galeri nama tetap menjadi **12 gambar** dari run `2026-10-12T18-14-04-719Z-3e718c0ea9`: **16/16 PASS**, tiga pemulihan 80 tabel/31 migrasi cocok. Daftar dan baris detail memakai kartu berlabel pada 360–767 piksel, lalu tabel mulai 768 piksel. Kedua bahasa, fokus keyboard, batas 767/768, kegagalan/pemulihan dan pencabutan izin pada ponsel telah diuji. Nilai/ISO/ID/izin tetap; galeri lama tetap dalam folder run aslinya. [Bukti kartu ponsel](../evidence/local-completion/SALES_KARTU_PONSEL_2026-10-12.md) menjelaskan batas penerimaan. Galeri tetap dapat dibuka tanpa server atau akun.

Untuk verifikasi Sales ulang setelah build database/client/API/admin selesai, jalankan `node tools/local-review/verify-local.mjs --sales`. Seperti mode publikasi, target selalu disposable dan proses hanya mendengarkan loopback; endpoint belum terbuka bagi akun usaha tanpa katalog/grant izin yang disahkan. Tidak menjalankan migrasi pada UAT. Lihat [laporan fondasi Sales](../evidence/local-completion/SALES_BACA_LOKAL_2026-10-12.md).

Jalankan PowerShell dari folder `pricing-foundation`. Gunakan Node dan dependensi proyek yang sudah tersedia. Docker Desktop harus sudah berjalan dengan image lokal `postgres:17.9-bookworm`, dan Chromium Playwright harus sudah tersedia. Pemeriksa menolak jika prasyarat tidak tersedia; tidak memasang perangkat lunak atau mengunduh image otomatis.

```powershell
Set-Location -LiteralPath 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
$env:LOCAL_REVIEW_DOCKER = 'C:\Users\LENOVO\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe'
node apps/public-web/node_modules/next/dist/bin/next build apps/public-web
node tools/local-review/verify-local.mjs --public
node tools/local-review/make-gallery.mjs
```

Perintah build hanya menyiapkan aplikasi. Perintah `--public` membuat tiga database kosong dengan nama khusus, menerapkan migrasi pada database baru tersebut, mengisi fixture sintetis, menjalankan 46 tes termasuk browser pada tiga ukuran, lalu melakukan backup dan pemulihan ke tiga database baru lagi. Server hanya mendengarkan `127.0.0.1` dan ditutup setelah tes. Container serta volume uji dibersihkan setelah identitasnya diperiksa. Arsip sintetis, laporan dan gambar disimpan di `.local/local-review/<nama-run>/`.

Untuk admin situs, build API dan operations-web lebih dahulu, kemudian jalankan `node tools/local-review/verify-local.mjs --site-preview`. Browser masuk melalui API sungguhan, bukan fixture respons UI. Run gabungan publikasi pada 12 Oktober lulus **118/118** tanpa skip, termasuk metadata/sitemap dan pagination lebih dari 100 produk sintetis. Gunakan `--publication` untuk gabungan publikasi produk/SKU/cabang/situs; jumlah tes mengikuti cakupan versi kode. Build dan tes berat dilakukan berurutan. Galeri mandiri dibuat dengan `node tools/local-review/make-gallery.mjs --standalone`; keluaran run tetap dipertahankan untuk bukti. Review gambar yang sudah ada tidak memerlukan build atau tes ulang.

```powershell
node node_modules/typescript/bin/tsc -p packages/api-client/tsconfig.json
node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json
node apps/operations-web/node_modules/next/dist/bin/next build apps/operations-web
node tools/local-review/verify-local.mjs --site-preview
node tools/local-review/make-gallery.mjs --standalone
```

Perintah terakhir menampilkan lokasi galeri dari pengujian katalog terbaru yang lulus. Buka lokasi itu melalui File Explorer. Jika tes gagal, galeri tidak boleh dipakai sebagai bukti kelulusan run yang gagal; galeri lama tetap berkaitan dengan run lama yang lulus.

Regresi modul existing dan pengaman isolasi dapat dijalankan terpisah:

```powershell
node tools/local-review/verify-local.mjs --native
node --test tools/local-review/test/isolation.test.mjs
```

Pemeriksa tidak menerima URL database atau target UAT. Jangan mengganti alat ini dengan perintah migrasi atau restore yang menunjuk database aktif. Jangan menyalin `.env`, akun, token atau data bisnis ke demo. Bila diminta instalasi tambahan, laporkan nama dan kebutuhan tepatnya sebelum melakukannya.

## Batas demonstrasi

- Informasi harga hanya `CONTACT_FOR_PRICE` atau `HIDDEN`. Stok hanya `CONTACT_STORE`. Tidak ada harga minimum, harga kontrak pelanggan, atau jumlah stok internal di halaman publik.
- Hanya produk, SKU dan cabang yang memenuhi penanda publik serta status aktif yang terlihat. Perusahaan dipilih dari hostname terverifikasi; masukan perusahaan dari pengunjung ditolak.
- Pencarian, filter kategori, paginasi, detail, jam buka dan tautan pertanyaan WhatsApp diuji. Tes memeriksa URL WhatsApp tanpa mengirim pesan.
- Data awal dibuat oleh fixture di database uji. Publish/unpublish produk-SKU/cabang serta baca/pratinjau/publish/unpublish situs non-price telah diuji dari browser admin nyata, termasuk konflik versi dan reload. Metadata dan sitemap dinamis telah diuji pada batas lokal; robots tetap melarang crawl. Perubahan kebijakan harga dan gambar canonical masih belum diterima. Approval situs non-price kini diuji pada PUB-APR-001..009; konfigurasi checker usaha tetap belum dibuat. Pengindeksan internet berada di luar cakupan lokal.
- Pemeriksaan aksesibilitas otomatis merupakan bukti tambahan. Peninjauan klien dan pemeriksaan manual dengan teknologi bantu tetap diperlukan.
- Pengujian pemulihan adalah pemulihan logis data sintetis. Pemulihan mesin penuh, target waktu pemulihan usaha, dan latihan pemulihan UAT belum dilakukan.

## Jika kelak diperlukan akses dari perangkat lain

Akses melalui jaringan lokal masih berupa rencana. Siapkan dahulu alamat komputer, port, perangkat yang diizinkan, kebutuhan perubahan listen/firewall dan cara menutup akses, lalu minta persetujuan spesifik. Tidak ada perubahan jaringan, hosting, domain atau tunnel publik. Izin commit/push branch kerja diberikan terpisah pada 12 Oktober; galeri/arsip/akun/data lokal tidak termasuk bahan push.

Lihat [bukti katalog](../evidence/local-completion/public-read-verification.md), [daftar penerimaan](../evidence/local-completion/acceptance-inventory.md), dan [keputusan lanjutan](../evidence/local-completion/keputusan-lanjutan.md).

## Review persetujuan publikasi 13 Oktober

Buka `.local\review-site-approval-mandiri.html` lewat File Explorer. Galeri memuat 21 gambar dari API/DB/browser sintetis pada ukuran 360/820/1280: maker pending, checker, approval, drift ditolak, stale RETURN, request pengganti dan approval pengganti. Galeri mandiri tanpa akun, server atau internet; berbagi layar dilakukan manual. Review gambar tidak membutuhkan tes ulang.

Run PUB-APR-001..009 lulus 60/60 tanpa skip, dengan tiga pemulihan 82 tabel/32 migrasi. Ini publish/unpublish non-price pada situs terkonfigurasi positif; policy/checker usaha belum dibuat, harga/asset/promo/analytics dan approval pertama versi 0 tetap tertutup. Lihat [laporan dan batas](../evidence/local-completion/PERSETUJUAN_PUBLIKASI_LOKAL_2026-10-13.md).

Jika source berubah dan perlu verifikasi ulang, pakai dependensi/Docker/Chromium yang sudah terpasang, dari folder pricing-foundation:

```powershell
node node_modules/typescript/bin/tsc -p packages/api-client/tsconfig.json
node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json
node apps/operations-web/node_modules/next/dist/bin/next build apps/operations-web
node tools/local-review/verify-local.mjs --site-approval
node tools/local-review/make-site-approval-gallery.mjs
```

Pemeriksa selalu membuat database disposable sendiri, tidak menerima URL UAT, mendengarkan loopback dan menutup proses milik run. Akses dari perangkat lain tetap rencana yang perlu persetujuan jaringan tersendiri. Tidak memberi akun/checker atau membagikan data secara otomatis.

## Review Purchasing 14 Oktober

Buka `.local\review-purchasing-ux-mandiri.html` dari File Explorer. Galeri mandiri memuat 11 gambar sintetis: pemilih pada lebar 360/820/1280, serta detail PO/GR dengan persetujuan dibatalkan/kedaluwarsa pada 360/1280. Klik **Perbesar** untuk membaca gambar lengkap. Tidak memerlukan server, akun atau internet; berbagi layar dilakukan manual oleh Bos.

Verifikasi lokal UX-01/UX-02 lulus 21 pemeriksaan browser/API/PostgreSQL, termasuk pilihan halaman kedua, Enter pencarian, respons lama, penolakan scope/command, draft tersimpan dan Axe/layout. Source masih sama dengan build dan bukti unit yang valid. State persetujuan terminal memakai fixture; worker kedaluwarsa/cancel tidak diuji ulang. Lihat [bukti verifikasi UX-01/UX-02](../evidence/f4/UX01_UX02_PURCHASING_2026-10-14.md) untuk hasil dan batasnya. Peninjauan klien, teknologi bantu manual dan penerimaan seluruh toko tetap terpisah.
