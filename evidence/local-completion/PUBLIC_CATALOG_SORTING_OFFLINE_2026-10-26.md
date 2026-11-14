# Urutan katalog publik — 26 Oktober 2026

Status: implementasi dan verifikasi komponen offline selesai. Bukan penerimaan browser atau publikasi. Baseline progres tetap 56,50%.

## Kontrak dan hasil

Referensi: `PUBLIC_WEB_ADDENDUM_v1.0.md` bagian 5 (PUB-CATALOG), 9.1, 13 dan 14; `PUB-FR-002`, `PUB-API-002`, `PUB-AC-015`. Prinsip publikasi dan tenant tetap mengikuti `PUB-AC-002/012/013` serta Technical Contract Addendum. PRD mengikuti override public website pada addendum tersebut.

Halaman `/produk` sekarang menawarkan tiga urutan yang sudah didukung `publicQuerySchema` dan `PublicCatalogService.products`: `public_sort_order`, `name`, dan `-name`. Pengunjung dapat memilih urutan bawaan toko atau nama A–Z/Z–A tanpa menyunting URL.

Formulir GET mempertahankan pencarian, kategori dan konteks cabang yang sudah ada. Formulir tidak mengirim cursor lama: mengganti urutan atau filter memulai halaman pertama. Tautan pagination tetap membawa filter/urutan dan mengganti cursor tepat sekali. Tidak ada pengurutan data lokal yang menggantikan hasil server.

Cabang tetap konteks query existing, bukan klaim ketersediaan produk/stok per cabang. Review sumber menemukan bahwa backend saat ini memvalidasi cabang publik tetapi belum menyaring produk berdasarkan stok cabang. Karena itu selector cabang baru tidak ditambahkan. Hal ini tidak diubah menjadi kebijakan baru dalam batch ini.

Pengguna tetap pengunjung anonim; hostname server tetap menentukan perusahaan dan daftar publik. Tidak ada permission atau assignment baru, perubahan status bisnis, ledger, audit/outbox write, migration, idempotency command, atau perubahan concurrency. Tidak ada perubahan Auth, guard, renderer, vendor, dependency, konfigurasi runtime atau salinan F:.

## Perubahan dan integritas

| File | Perubahan | SHA256 sesudah format |
| --- | --- | --- |
| `apps/public-web/app/produk/page.tsx` | Selector berlabel `Urutkan`, tiga nilai API existing, hidden input untuk mempertahankan branch existing | `338b208b264941a990caa57d268a97730ff709677ccc7a8034148d56b294eb21` |
| `apps/public-web/test/catalog-sorting.test.ts` | Tes komponen terfokus dengan katalog dan navigasi di-mock | `999aa07f2cef542981d692d3d6d568fe32209f9bdf53e6ad27e7197b8775e0f2` |

Review perubahan terarah: tambahan kontrol memakai CSS formulir existing yang membungkus field pada layar kecil; tidak ada modifikasi markup produk, metadata, API/service, endpoint, atau state publikasi.

## Verifikasi yang selesai

- Vitest satu file `catalog-sorting.test.ts`: **7/7 PASS**, exit 0, durasi runner 27,50 detik. Lingkungan jsdom in-process, bukan browser native atau layanan Next.
- `tsc -p apps/public-web/tsconfig.json --noEmit --incremental false`: **PASS**, exit 0.
- ESLint hanya halaman dan tes yang berubah: **PASS**, exit 0.
- Prettier hanya kedua file, konfigurasi repo eksplisit: **PASS**, exit 0 setelah merapikan file tes. Perapian hanya format; tes valid tidak diulang.
- Seluruh proses pemeriksaan selesai. Tidak ada runtime aplikasi atau startup–shutdown baru.

Kasus: nilai bawaan dan label; nama A–Z/Z–A dari URL menuju API; perubahan sort membuang cursor sambil mempertahankan filter; pagination mempertahankan filter dan satu cursor; array parameter dan `company_id` tidak diteruskan; penolakan API tidak menjadi katalog parsial.

## Batas dan langkah berikutnya

Tes ini membuktikan kontrak formulir dan komponen dengan respons sintetis. Tidak mengulang bukti native, tidak menjalankan SQL/HTTP/Next/browser/PDF, dan tidak membuktikan kembali tenant enforcement pada database. Pengamatan keyboard, viewport aktual, navigasi browser dan hasil pengurutan server aktif masih memakai gate integrasi proyek yang terpisah. Tidak ada kredit acceptance integrasi tambahan.

Perubahan source ini berada di repository D:, belum diadopsi ke salinan runtime F: yang tetap dipertahankan. Tiga file sumber Next yang pernah ditolak tidak disentuh. Blocker shutdown Next tetap terpisah, penyebab resource aktif belum terbukti, dan izin satu verifikasi startup–shutdown belum digunakan.

Langkah minimum untuk alur ini berikutnya adalah memasukkan selector ini ke pengujian katalog browser ketika runtime yang sah tersedia; bukan menyalin ulang dependensi atau mengulang suite lama. Pekerjaan fitur independen dapat diteruskan dari backlog tanpa membuka blocker Next.
