# Kegagalan pemuatan publik — 26 Oktober 2026

Status: source dan tes offline selesai; bukan kelulusan browser/runtime. Progres tetap 56,50%. Perubahan sorting sebelumnya dipertahankan dan tujuh tesnya tidak diulang.

## Kebutuhan dan cacat yang terbukti

PRD §15.2 mewajibkan keadaan error/offline dan pemulihan yang aman; NFR-03/05 mensyaratkan kegagalan dependency yang aman. Public Web Addendum §9.3 mewajibkan redaksi error, §13 dan `PUB-AC-015` mengatur aksesibilitas, sedangkan `PUB-AC-004/012` mempertahankan privasi dan tenant boundary. Cakupan read tetap `PUB-API-001..005`.

Sebelum patch, `catalog()` memanggil `notFound()` pada fetch yang gagal dan seluruh respons HTTP non-OK, sehingga gangguan jaringan, timeout, 429 dan 5xx diperlakukan sama seperti resource hilang. Parse JSON berada di luar penanganan error yang tersanitasi. Temuan ini berbasis source yang sah di D:, bukan dugaan dari startup Next.

## Perubahan

- `apps/public-web/app/catalog-api.ts`: gangguan fetch, 429/5xx dan parse JSON gagal menghasilkan error tetap `PUBLIC_CATALOG_UNAVAILABLE`, tanpa meneruskan pesan, cause atau payload upstream. HTTP 4xx selain 429 tetap memakai not-found seperti sebelumnya. Konfigurasi/host tidak sah tetap gagal sebelum fetch.
- `apps/public-web/app/error.tsx`: pesan Indonesia, heading/alert berlabel dan tombol `Coba lagi`. Error, digest dan stack tidak ditampilkan atau dicatat oleh komponen. Tidak ada effect atau retry saat mount/rerender.
- `apps/public-web/test/catalog-failure.test.ts`: 14 kasus transport sintetis.
- `apps/public-web/test/public-error.test.ts`: dua kasus komponen jsdom.

Komponen menggunakan prop `retry()` sesuai panduan error.js pada versi Next terpasang, dibaca dari dokumentasi D: yang diizinkan. Tidak membaca kode vendor shutdown yang ditolak. Komponen ini menangani subtree halaman publik; tidak menambah global-error atau mekanisme lain yang tidak diperlukan.

Tetap anonim dengan hostname server sebagai tenant authority. Tidak ada endpoint, permission, assignment, data state, migration, ledger, audit/outbox write atau command bisnis baru. Tombol meminta framework memuat ulang read setelah tindakan pengguna; tidak melakukan resend command atau retry otomatis. Fetch tetap no-store dan timeout lima detik. Perubahan tidak mengubah source API, Auth, guard, allowlist atau job limits.

## Verifikasi selesai

- Vitest terarah: **17 PASS, 2 SKIP**, tiga file. Terdiri dari 16 kasus baru serta satu regresi root fail-closed existing yang langsung bergantung pada helper berubah. Dua tes health statis yang tidak terdampak sengaja tidak dijalankan. Durasi runner 4,89 detik, exit 0.
- ESLint awal menemukan satu unsafe assignment dari matcher di file tes. Assertion itu diganti pemeriksaan argumen fetch bertipe. **Satu tes yang berubah diuji ulang dan PASS**; 13 kasus transport lain tidak diulang, evidence awal tetap valid. Durasi runner ulang 367 ms, exit 0.
- ESLint final: **PASS**. Tiga file lain lulus pada pemeriksaan awal; file tes yang diperbaiki lulus pemeriksaan ulang.
- Typecheck public-web final: **PASS**, `--noEmit --incremental false`, exit 0.
- Prettier empat file dengan konfigurasi repo eksplisit: **PASS**, exit 0.
- Review React terarah: komponen tidak menambah dependency, state/effect, serialisasi data bisnis atau fetch client; pemulihan hanya di event handler dan memakai kontrol berlabel/focus CSS existing.

Kasus menguji keberhasilan dengan hostname dan no-store tetap; 400/401/403/404; 429/500/503; gangguan jaringan/timeout; JSON tidak terbaca; host/config tidak sah; pesan aman; serta retry hanya setelah klik. Canary sintetis tidak muncul di message/cause atau UI. Tidak ada fetch jaringan nyata.

## Pin perubahan

| File | SHA256 |
| --- | --- |
| `apps/public-web/app/catalog-api.ts` | `c43f4e5459c557bb8847a16b84535cf97f3980c54b7850b1b7a7eddf186101c8` |
| `apps/public-web/app/error.tsx` | `dc013a3f2b58be8611182dba9fc39b8ee7128c4dc4c9e56d6d87be7bcea7a968` |
| `apps/public-web/test/catalog-failure.test.ts` | `22109bc299698572f6ef6a1da4fdfb8ae08a71e38fcfcdd976c1cc8e63012d1e` |
| `apps/public-web/test/public-error.test.ts` | `5b7ca7cf6574d300703198984ac3b41462fdd27755d7236a4b381981d0c0e7dd` |

## Batas penerimaan dan kelanjutan

Tidak ada Next startup/import server, server HTTP, database, Auth, akun/token, browser native, PDF, instalasi, build atau publikasi. Tes menggunakan fake fetch dan jsdom in-process. Status HTTP dan fallback UI aplikasi yang benar-benar berjalan, navigasi pemulihan, serta aksesibilitas browser masih perlu bukti integrasi yang sah. Tidak ada klaim PUB-AC atau acceptance menyeluruh selesai karena mock saja.

Semua proses verifikasi telah selesai. Salinan F: dan evidence lama tidak diubah, tidak ada target/runtime baru atau cleanup ulang. Blocker akses tiga file vendor Next dan izin verifikasi startup–shutdown yang belum terpakai tetap terpisah. Source baru berada di D:, belum diadopsi ke salinan runtime F:.

Pekerjaan independen berikut yang didukung PRD §15.2 adalah fallback loading halaman publik. Saat runtime sah tersedia, verifikasi terpadu perlu mencakup sorting, error dan pemulihan melalui browser tanpa mengulang native evidence lama yang tetap valid.
