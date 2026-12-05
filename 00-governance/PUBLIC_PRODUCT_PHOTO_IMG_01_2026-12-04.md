# IMG-01 — Foto produk tampil di web publik, gambar pengganti berlogo, 2026-12-04

Dasar: keputusan Owner 2026-11-26 IMG-01 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`):
produk yang dipublikasikan tetap tampil walau belum berfoto; foto produk yang diunggah pengguna
berizin adalah foto publik yang disetujui dan tampil otomatis; produk tanpa foto memakai gambar
pengganti berlogo TB Putra SR. Foto disimpan per produk sejak migration 000071 (satu foto utama,
JPEG/PNG/WebP, paling besar 512 KiB). PUBLIC_WEB_ADDENDUM v1.0 tetap berlaku: katalog hanya
baca, tanpa harga nominal, stok, atau data internal.

## Isi

- `GET /api/v1/public/products/{slug}/image` (anonim, hanya GET, `PUB-API-003-IMG`): foto produk
  yang **dipublikasikan di host itu**. Produk tanpa foto, tidak dipublikasikan, tidak dikenal,
  atau foto yang isinya tidak cocok dengan sidik (SHA-256) dan jenis yang tercatat → `404` polos.
  Header: jenis gambar asli, `ETag` = sidik, `Cache-Control: public, max-age=300`,
  `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`;
  `If-None-Match` → `304`. Batas 600 permintaan per menit.
- `image_url` di daftar dan rincian produk publik (dan pratinjau publikasi): alamat foto di host
  publik dengan versi dari sidik foto (`/produk/{slug}/foto?v=…`), sehingga foto baru langsung
  tampil; `null` bila belum berfoto.
- Web publik: route `/produk/{slug}/foto` meneruskan foto dari API untuk host itu, hanya
  JPEG/PNG/WebP; kartu produk dan halaman rincian menampilkan foto, atau gambar pengganti berlogo
  dengan tulisan "Foto belum tersedia".
- Tanpa migration. Kontrak publik bertambah satu alamat (uji kunci kontrak diperbarui: enam
  alamat anonim, semuanya GET).

## Bukti uji

- `public-catalog.postgres.integration.test.ts` (database sekali pakai + web publik nyata) 34/34
  PASS, termasuk IMG-01: hanya produk berfoto mendapat `image_url` berversi; foto disajikan utuh
  sebagai PNG dengan `nosniff` dan `ETag`; `If-None-Match` → 304; produk tanpa foto / tidak
  dikenal / belum terbit → 404 tanpa detail; foto hilang saat produk ditarik.
- Web publik unit 57/57 (termasuk route foto: diteruskan untuk host ini; slug aneh, SVG, atau
  API menolak → 404).
- Kontrak OpenAPI 46/46.

## Di luar slice ini

- Galeri banyak foto per produk; pengubahan ukuran otomatis di server.
