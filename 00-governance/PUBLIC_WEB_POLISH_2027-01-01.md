# PUB-POLISH-01 — Penyempurnaan tampilan katalog publik, 2027-01-01

Status: **DRAFT — menunggu persetujuan Owner.** Dasar: permintaan Owner 1 Januari 2027
("menyempurnakan laman publik"). PUBLIC_WEB_ADDENDUM_v1.0, IMG-01 dan PUB-BRAND-01 tetap berlaku.
Hanya `apps/public-web`, ditambah alamat pembuat sistem (MAKER-01) yang harus sama di dua aplikasi; tidak ada perubahan API, database, izin, harga, atau aturan stok.

## Isi

- **Beranda (PUB-FR-001/004/005):** kotak pencarian, foto tiga jenis barang yang sudah tampil,
  daftar jenis barang beserta mereknya, WhatsApp langsung, dan cabang yang sudah diterbitkan.
  Selama belum ada foto, gambar depan memakai logo.
- **Semua halaman:** tombol WhatsApp di kepala halaman bila nomornya sudah diisi (PUB-CFG-01), menu
  menandai halaman yang sedang dibuka, dan status buka/tutup pindah ke kaki halaman.
- **Produk:** kartu ringkas (foto, nama, jenis, merek). Tautan untuk menghapus saringan. Formulir
  pencarian disembunyikan selama katalog benar-benar kosong.
- **Rincian produk:** foto lebih besar, barang lain dari jenis yang sama, dan tombol WhatsApp yang
  tetap terjangkau di HP.
- **Lokasi:** hari berurutan dari Senin, hari dengan jam yang sama digabung, WhatsApp cabang tampil.
- **Tidak ditemukan / kosong:** selalu ada jalan kembali. Halaman tetap tidak memuat data toko.
- **Tautan yang dibagikan (PUB-AC-016):** judul, deskripsi dan gambar; produk memakai fotonya.
- **Kecepatan:** `site` dibaca sekali per halaman, sebelumnya sampai tiga kali. Logo 453 KB diganti
  5 KB dari berkas yang sama; hanya tepi kosongnya yang dibuang. Aslinya tetap di
  `assets/public-web/`.
- **Kaki halaman (MAKER-01):** tautan Ruang Digital memakai alamat barunya.

## Batas

- `noindex` dan `robots.txt` tetap menolak mesin pencari sampai Owner memutuskan sebaliknya.
- Harga dan jumlah stok tetap tidak tampil.
