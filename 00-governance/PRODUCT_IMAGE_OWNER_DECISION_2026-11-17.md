# Keputusan Owner — Foto Produk (IMG-01), 2026-11-17

Status: ACTIVE. Berlaku untuk aplikasi operasional (toko), bukan web publik.

## Keputusan

| ID | Pertanyaan | Jawaban Owner |
| --- | --- | --- |
| IMG-01a | Di mana foto disimpan? | Di database (PostgreSQL), bukan layanan penyimpanan berbayar. |
| IMG-01b | Siapa yang boleh memasang/mengganti/menghapus foto? | Gudang & Admin — pemegang izin `master.product.update` yang sudah ada. Tidak ada izin baru. |
| IMG-01c | Siapa yang boleh melihat? | Semua pemegang `master.product.read` (termasuk Kasir di layar kasir). |

## Batas yang mengikuti kontrak terkunci

- Satu foto utama per produk melalui kolom `products.image_attachment_id` yang sudah tertulis di
  Lock Database v0.1 dan TECHNICAL_CONTRACT_ADDENDUM §5.1. Galeri banyak foto tetap di luar lingkup.
- Migration `000071_product_images.sql` hanya **menambah**: kolom tersebut, tabel
  `attachment_contents` (isi file, tidak bisa diubah/dihapus), dan penjaga database agar produk
  hanya menunjuk lampiran berklasifikasi `PRODUCT_IMAGE` bertipe JPEG/PNG/WebP.
- Foto **tidak** otomatis tampil di web publik. Web publik tetap `image_url: null` sampai ada
  keputusan publikasi tersendiri (TECHNICAL_CONTRACT_ADDENDUM §5.1 "one approved primary public
  image").
- Mengganti foto membuat lampiran baru; foto lama tetap tersimpan sebagai riwayat (audit).

## Perilaku teknis singkat

- `PUT /api/v1/master/products/{id}/image` — isi badan berupa bytes foto
  (`application/octet-stream`), wajib `If-Match` versi produk dan `Idempotency-Key`.
- `DELETE /api/v1/master/products/{id}/image` — melepas foto (versi produk naik).
- `GET /api/v1/master/products/{id}/image` — mengirim foto hanya kepada pengguna yang masuk,
  dengan `X-Content-Type-Options: nosniff` dan CSP `sandbox`.
- Respons produk (daftar/detail) dan pencarian kasir hanya menambah `image_sha256` (sidik foto)
  agar layar tahu kapan foto berganti. ID lampiran internal tidak dikirim ke layar; batas F1-A
  yang melarang `image_attachment_id`, harga, biaya dan margin pada skema Product tetap berlaku.
- Tipe foto ditentukan dari isi file (tanda tangan byte), bukan nama file. SVG/HTML ditolak.
- Batas 512 KiB per foto. Browser memperkecil foto ke maksimum 1024 px dan menyimpannya ulang
  sebagai JPEG sebelum dikirim, sehingga data lokasi kamera (GPS) ikut terbuang.
- Setiap perubahan tercatat di audit (`master.product.image_set` / `master.product.image_removed`)
  dan outbox (`master.product.changed`).

## Dampak demo

- Peran demo `DEMO_GUDANG` sudah memegang `master.product.update`; `DEMO_PEMILIK` (akun admin)
  ditambah `master.product.update` agar admin juga bisa memasang foto.
- Seed demo tidak memasang foto apa pun; foto diisi lewat menu Produk.
