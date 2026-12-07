# SEC-HDR — Header keamanan browser untuk web operasional dan web publik, 2026-12-04

Dasar: roadmap modul 1 "pengamanan khusus produksi (header keamanan)"; audit keamanan bagian
Docker/infra (TLS/HTTPS, security headers). API sudah memakai helmet (`apps/api/src/app.factory.ts`);
dua aplikasi Next.js belum mengirim header keamanan apa pun.

## Isi

Setiap halaman `apps/operations-web` dan `apps/public-web` kini mengirim:

| Header | Nilai | Arti sederhana |
|---|---|---|
| X-Content-Type-Options | nosniff | Browser tidak menebak jenis file. |
| X-Frame-Options | DENY | Halaman tidak bisa dibungkus situs lain (mencegah klik tipuan). |
| Referrer-Policy | strict-origin-when-cross-origin | Alamat lengkap halaman tidak bocor ke situs lain. |
| Permissions-Policy | camera=(self), mikrofon/lokasi/pembayaran/USB mati | Fitur perangkat hanya yang perlu. |
| Strict-Transport-Security | max-age=31536000 | Di https, browser selalu memakai https (tanpa subdomain). |
| Content-Security-Policy | frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self' | Pembatasan dasar tanpa mengganggu skrip Next.js. |

Tidak ada CSP skrip penuh (Next.js memerlukan skrip inline); itu langkah terpisah bila hosting
produksi sudah dipilih.

Header ditulis langsung di `apps/*/next.config.ts` (Next.js mengompilasi berkas konfigurasi itu
sendirian dan tidak bisa memuat modul TypeScript tetangga saat berjalan).

## Bukti uji

- Unit: `apps/operations-web/test/security-headers.test.ts`, `apps/public-web/test/security-headers.test.ts`.
- E2E: `e2e/public-boundary.spec.ts` "SEC-HDR" memeriksa header pada halaman login operasional dan
  web publik yang benar-benar berjalan.
- Tidak ada iframe ke halaman sendiri, tidak ada form ke situs lain (diperiksa dengan pencarian kode).
