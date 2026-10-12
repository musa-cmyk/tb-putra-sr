# Panduan review klien di komputer pengguna

Tahap 11 Oktober 2026: katalog publik dan publikasi teks/visibilitas produk-SKU telah diuji secara terisolasi. Produk dan transaksi demo bersifat sintetis. Kontak, alamat dan jam buka demo mengikuti konfigurasi yang disetujui owner, hanya dalam lingkungan Data contoh; UAT/produksi tidak diubah. Versi toko secara keseluruhan belum selesai: admin situs/cabang, gambar canonical, harga numerik dan transaksi kasir masih belum diterima.

## Review tampilan tanpa menjalankan server

1. Buka folder proyek `D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation` melalui File Explorer.
2. Cara sederhana: tekan **Windows+E**, tempel `D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation\.local` pada kolom alamat, lalu klik dua kali **review-klien-mandiri.html**. Galeri terbaru disalin ke nama tetap ini; gambar sudah tertanam dalam satu berkas. Bukti aslinya: `.local\local-review\2026-10-11T14-45-26-655Z-d3ad1987ac\review-klien-mandiri.html`.
3. Pilih gambar beranda, katalog, detail produk, tentang toko, lokasi, dan kontak. Tersedia ukuran 360, 820, serta 1280 piksel untuk meninjau tampilan ponsel, tablet dan komputer. Klik gambar untuk ukuran penuh.
4. Catat masukan tentang tata letak, tulisan, navigasi dan kebutuhan informasi. Galeri tidak mengirim pesan. Tautan Maps owner dipertahankan persis pada demo, tetapi pin dan alamat belum dicocokkan secara independen karena browser peninjauan tidak tersedia.
5. Bila klien berada di tempat lain, pengguna dapat membuka galeri ini saat berbagi layar melalui aplikasi rapat yang biasa dipakai. Berbagi layar dilakukan oleh pengguna; proyek tidak membuat tautan internet, tunnel, atau akun klien.

Galeri berisi 18 gambar dari browser yang membaca aplikasi Next, API dan PostgreSQL sungguhan pada lingkungan sintetis terpisah. Galeri berupa gambar yang dapat diperbesar. Pencarian, navigasi dan perubahan data telah diuji pada aplikasi berjalan; tombol pada gambar tidak menjalankan aplikasi.

## Menjalankan ulang bukti lokal

Jalankan PowerShell dari folder `pricing-foundation`. Gunakan Node dan dependensi proyek yang sudah tersedia. Docker Desktop harus sudah berjalan dengan image lokal `postgres:17.9-bookworm`, dan Chromium Playwright harus sudah tersedia. Pemeriksa menolak jika prasyarat tidak tersedia; tidak memasang perangkat lunak atau mengunduh image otomatis.

```powershell
Set-Location -LiteralPath 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
$env:LOCAL_REVIEW_DOCKER = 'C:\Users\LENOVO\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe'
pnpm.cmd --filter @tbpsr/public-web build
node tools/local-review/verify-local.mjs --public
node tools/local-review/make-gallery.mjs
```

Perintah build hanya menyiapkan aplikasi. Perintah `--public` membuat tiga database kosong dengan nama khusus, menerapkan migrasi pada database baru tersebut, mengisi fixture sintetis, menjalankan 38 tes termasuk browser pada tiga ukuran, lalu melakukan backup dan pemulihan ke tiga database baru lagi. Server hanya mendengarkan `127.0.0.1` dan ditutup setelah tes. Container serta volume uji dibersihkan setelah identitasnya diperiksa. Arsip sintetis, laporan dan gambar disimpan di `.local/local-review/<nama-run>/`.

Untuk menguji admin produk/SKU juga, build API dan operations-web lebih dahulu, lalu jalankan `node tools/local-review/verify-local.mjs --publication`. Run yang diterima pada checkpoint di atas lulus 62 tes tanpa skip; browser masuk melalui API sungguhan, bukan fixture respons UI. Galeri mandiri dibuat dengan `node tools/local-review/make-gallery.mjs --standalone`; keluaran run tetap dipertahankan untuk bukti.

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
- Data awal dibuat oleh fixture di database uji. Publish/unpublish produk-SKU kemudian telah diuji dari browser admin nyata; admin situs/cabang dan gambar canonical belum diterima.
- Pemeriksaan aksesibilitas otomatis merupakan bukti tambahan. Peninjauan klien dan pemeriksaan manual dengan teknologi bantu tetap diperlukan.
- Pengujian pemulihan adalah pemulihan logis data sintetis. Pemulihan mesin penuh, target waktu pemulihan usaha, dan latihan pemulihan UAT belum dilakukan.

## Jika kelak diperlukan akses dari perangkat lain

Akses melalui jaringan lokal masih berupa rencana. Siapkan dahulu alamat komputer, port, perangkat yang diizinkan, kebutuhan perubahan listen/firewall dan cara menutup akses, lalu minta persetujuan spesifik. Pada tahap ini tidak ada perubahan jaringan, hosting, domain, akses internet, atau penerbitan GitHub.

Lihat [bukti katalog](../evidence/local-completion/public-read-verification.md), [daftar penerimaan](../evidence/local-completion/acceptance-inventory.md), dan [keputusan lanjutan](../evidence/local-completion/keputusan-lanjutan.md).
