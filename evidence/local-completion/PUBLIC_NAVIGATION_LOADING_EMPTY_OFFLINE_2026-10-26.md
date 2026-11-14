# Loading navigasi dan katalog kosong — 26 Oktober 2026

Status: implementasi loading navigasi internal dan keadaan kosong selesai secara offline. Bukan penerimaan browser atau loading request awal. Progres tetap 56,50%.

## Requirement dan keputusan implementasi

PRD §15.2 mensyaratkan loading, empty dan filtered-empty; Public Web Addendum §13 / `PUB-AC-015` mengharuskan status yang dapat diakses dan tidak bergantung pada warna. Identitas publik dan status 404 tetap mengikuti `HOST-API-002`, `PUB-AC-003/012`.

Dokumentasi loading.js versi Next terpasang menjelaskan bahwa fallback Suspense dapat memulai respons HTTP 200 sebelum `notFound()` pada fetch selesai. Karena hostname tidak sah dan resource tersembunyi harus tetap ditolak sesuai kontrak, root `loading.tsx` tidak ditambahkan. Tidak ada perubahan guard, hostname resolution, status API atau vendor untuk mengatasi hal itu.

Loading dipasang pada navigasi internal memakai `useLinkStatus()` yang didokumentasikan untuk route dinamis tanpa loading boundary. Hook berada di descendant Link sebagaimana kontrak SDK. Indikator hanya mengikuti pending milik framework; tidak ada timer, effect, fetch atau state navigasi duplikat.

## Hasil source

- `app/public-link.tsx`: mempertahankan props dan child Link; menyediakan status `Memuat halaman` untuk screen reader serta indikator ellipsis visual selama pending. Ruang indikator tetap tersedia saat idle sehingga tidak menambah lebar ketika loading. Tidak mengubah prefetch atau mekanisme navigasi.
- `app/catalog-components.tsx`, `app/page.tsx`, `app/produk/page.tsx`, `app/produk/[slug]/page.tsx`: menggunakan Link tersebut pada navigasi, kartu produk, CTA internal, breadcrumb dan pagination. WhatsApp/Maps/telepon tetap tidak disentuh.
- `app/catalog.css`: ukuran indikator tetap dan memakai utilitas sr-only existing. Tidak menambah animasi/dependency.
- `app/produk/page.tsx`: pesan katalog tanpa filter dibedakan dari hasil pencarian/kategori yang kosong dan halaman lanjutan yang kosong. Sort atau konteks branch tidak dianggap filter produk. Formulir existing memungkinkan kembali ke halaman pertama tanpa cursor lama.
- `test/public-link.test.ts` dan `test/catalog-sorting.test.ts`: kasus baru serta penyesuaian mock link yang langsung terdampak.

Semua path pada daftar di atas relatif terhadap `apps/public-web`. Tidak ada endpoint, permission, assignment, business state, migration, audit/outbox write atau operasi ledger baru. Authority dan filtered results tetap berasal dari API existing; UI tidak menafsirkan cabang sebagai bukti stok.

## Verifikasi

1. Loading: tiga kasus baru, tujuh regresi sorting yang langsung memakai Link berubah, dan satu regresi root fail-closed: **11 PASS, 2 SKIP**, runner 5,38 detik, exit 0. Dua health statis tidak terdampak sengaja dilewati. Mock link memiliki context sendiri dan menolak useLinkStatus di luar Link. Kasus mencakup idle, pending/selesai, dan pergantian tautan pending.
2. Empty: lima kasus baru sempat gagal akibat hook fixture yang mengembalikan fungsi mock; Vitest memperlakukannya sebagai cleanup dan memanggilnya tanpa argumen. Hook dibetulkan menjadi block tanpa return. Pengulangan hanya lima kasus tersebut: **5 PASS, 7 SKIP**, runner 2,23 detik, exit 0. Tujuh regresi sorting tidak diulang pada langkah ini karena logika form/pagination tidak berubah.
3. Typecheck public-web final: **PASS**, `--noEmit --incremental false`, exit 0.
4. ESLint perubahan: **PASS**. File tes yang hook-nya dibetulkan diperiksa ulang dan PASS; source lain tetap memakai hasil valid.
5. Prettier dengan konfigurasi repo eksplisit: **PASS**.
6. Review source: komponen status terpisah, tidak inline, tanpa hooks tambahan, request data baru, storage klien atau serialization data usaha. CSS sr-only existing terkonfirmasi tersedia.

Ada delapan kasus baru pada batch ini dan delapan regresi yang langsung terdampak. Bukti sorting/error terdahulu dipertahankan, tidak menjalankan suite umum. Semua proses pemeriksaan sudah selesai.

## SHA256 source akhir

| File | SHA256 |
| --- | --- |
| `app/public-link.tsx` | `7e2fb8b1b762c4daed8c4b71b0c9b2907bb30811be801e8edd179fd74e9ac2eb` |
| `app/catalog-components.tsx` | `f8d46ba0715a6ac2bd7cbab30718353b5172f58bfde2b91e3ecd0a4d7f4d3271` |
| `app/page.tsx` | `82cbea372070950d11fd2bd7dd4ccc84ddebd4d73b1a2422909f31c95469d44c` |
| `app/produk/page.tsx` | `6ecf303ce622f3f6363d19114b6693aeccce93c4a2e01084df530ffec92298e0` |
| `app/produk/[slug]/page.tsx` | `2b42a28c05b36afb50247eedfc53350e91b69dd895332338b8ad883860784fe5` |
| `app/catalog.css` | `73266c97c2faef7368025478c4e4c6f2cc76d875e88925f15b1ecde630c4cd70` |
| `test/catalog-sorting.test.ts` | `6767aa2a12de42d81ad39bb0eb8c8f5af4e1add754efc09794fb67822810322e` |
| `test/public-link.test.ts` | `4d056fafb09edffed06664e316eae11839d508283a68bf4d25f90dd12fd33e61` |

## Batas bukti dan sisa pekerjaan

Tidak ada layanan/Next startup, DB/Auth, akun/token, browser native, PDF, instalasi, build atau publikasi. Tes memakai mock dan jsdom in-process. Tidak mengklaim native tree tersandbox, browser acceptance, actual first paint, atau status HTTP nyata sudah dibuktikan. Tidak ada pembacaan ulang tiga file Next yang ditolak atau jalur alternatif ke kontennya. Salinan F: dan evidence lama tetap utuh; perubahan source hanya di D:.

Sisa khusus loading publik:

- Loading request awal belum diimplementasikan. Perlu rancangan penempatan validasi sebelum streaming yang dibuktikan tetap memenuhi hostname/resource 404, tanpa mengubah kontrol keamanan. Tidak mengasumsikan root loading.tsx aman.
- Formulir pencarian GET native belum memiliki indikator pending tersendiri; Link indicator hanya mencakup navigasi Link internal. Tidak mengklaim seluruh jenis pemuatan tercakup.
- Navigasi/prefetch/rapid click, layout pada 360 px, pengumuman screen reader, hasil akhir dan error recovery perlu verifikasi browser saat runtime yang sah tersedia.

Backlog proyek tidak habis: LOCAL-006 (aset), LOCAL-014/029/030 (AP/AR), LOCAL-032/033 (delivery/return), LOCAL-035 (laporan uang) dan sisa acceptance lintas transaksi masih tercatat pada tracker. Mereka bukan diselesaikan atau dianggap terblokir hanya oleh tiga file Next. Pemilihan slice berikut harus tetap berdasarkan kontrak domain/config-nya dan tanpa menjalankan akses atau layanan yang tidak diizinkan.
