# L024-LKP-01..04 — lookup kasir dan Operations nyata

Tahap DEMO terbatas sudah diimplementasikan dan diuji. Seluruh LOCAL-024/PRD belum diterima. Baseline penerimaan tetap 49,25%; inventory penerimaan, rubrik dan faktor parsial tidak diubah.

Owner: `Sentinel_030cc0e35f788191b17d8d52d82405a5`, 2026-10-14 12:41:42 UTC. Kontrak ACTIVE: `00-governance/LOCAL024_POS_LOOKUP_OWNER_DECISION_2026-10-14.md`. Checkout `pricing-foundation`, branch `feat/pricing-foundation`, HEAD `80353fa7c691a208106317676aa8fc81b237b14e`. Tidak ada commit/push/merge/deploy pada tahap ini.

## Hasil dan batas

| Bagian | Status | Bukti |
| --- | --- | --- |
| Lookup SKU/satuan/barcode/harga acuan/stok terikat sesi | Selesai diuji pada DEMO sintetis | GET `/api/v1/pos/items`; persona hanya Sales, scope branch |
| Resolver canonical dan writer tanpa tambahan Master/Inventory/Audit | Selesai diuji pada DEMO sintetis | Grant in-memory terikat transaksi; jalur Master tetap menolak kasir |
| `/pos` Operations nyata | Selesai diuji pada mode development terisolasi | Login, konteks, search/scan, pecahan, save/hold/resume, waktu original |
| Privasi, role/scope/DENY/epoch, hidden line dan sumber unknown/ambigu | Selesai diuji dalam kasus yang dicatat | Native dan HTTP/browser; bukan klaim seluruh variasi konfigurasi usaha |
| Build produksi Operations | Tertahan kendala teknis | 12 halaman existing mengekspor komponen tambahan yang ditolak Next.js |
| LOCAL-024 penuh: pelanggan/delivery/diskon/fee/override/final/payment | Belum selesai pada tahap ini | Jalur tersebut belum diaktifkan oleh L024-LKP; keputusan/kontrak lanjutan tetap berlaku |
| Aktivasi UAT/usaha dan penerimaan klien | Tertahan persetujuan khusus | Data/akun/izin nyata tidak diubah |

## Pengujian

- Native **41/41 PASS**: 15 lookup/otoritas dan 26 regresi writer. `.local/local024-native/20261014134955249_4f6ab6/tests.json`; `runner.json` mencatat container berhenti dan volume dipertahankan.
- Browser **1 kampanye PASS, 8 kelompok alur, 3 viewport**: `.local/local024-native/20261014135429678_222ed2/operations-pos-proof.json`. Next.js Operations asli → API/autentikasi/konteks existing → PostgreSQL native. Desktop 1280, tablet 768, ponsel 390: Axe masing-masing nol pelanggaran. Screenshot ponsel juga diperiksa secara visual.
- Unit batas halaman **7/7 PASS**: `.local/local024-lookup-pos-unit.json`.
- Kontrak API **46/46 PASS**: `.local/local024-lookup-contract.json`, termasuk generated client byte-for-byte fresh. Tes lama yang melarang seluruh writer diperbarui agar hanya menerima rujukan POST/PATCH DEMO yang sudah disetujui; proteksi GET dan larangan sumber privat dipertahankan.
- TypeScript seluruh sumber API, pemeriksaan terarah Operations/helper/native/browser, serta ESLint berkas implementasi terkait **PASS**. Lint OpenAPI **PASS**. Ini tidak menggantikan build produksi yang gagal.

Kasus mencakup read-only/update-only pada keranjang baru, spoof konteks, DENY warehouse, session/epoch dicabut, scope seluruh line, barcode leading zero/historical/multi-unit, lokasi ambigu, harga missing/ambigu, unknown stock dengan ledger tanpa balance, grant palsu/lintas transaksi, dan default provider unavailable. Satuan alternatif fixture dibuat melalui approval canonical dengan checker independen; hak kasir tetap tepat read/create/update Sales.

Di browser, harga unavailable ditampilkan sebagai unavailable, simpan ditolak 409 tanpa write parsial. Search setelah save/resume memakai `order_id` serta `order_at` original. Perubahan sumber menghilangkan pilihan nonaktif dari lookup baru sambil mempertahankan isi keranjang. Resume barang nonaktif menutup editor dan tetap menampilkan histori tersimpan. Pergantian konteks tidak membawa isi/session source lama. Pencabutan sesi menyingkirkan proyeksi dan keranjang. Save/hold tidak menambah ledger atau reservation. Tiga endpoint Master SKU/price-list/stock-balances menghasilkan 403 melalui HTTP router/guard native untuk persona kasir.

Ada percobaan gagal sebelum kampanye final; buktinya dipertahankan. Helper cookie/konteks, URL endpoint tes, context Playwright untuk Axe, dan penantian navigasi konteks diperbaiki. Tidak ada mutasi dengan hasil tidak diketahui atau runner yang masih aktif pada checkpoint ini.

Bukti aritmetika, migration 000035 dan recovery DRAFT terdahulu dipakai kembali karena tidak ada delta schema/nominal/backup pada lookup: recovery `.local/local024-native/20261014104032580_1fd63a/recovery-proof.json` tetap bukti terpisah. Tidak mengulang pemulihan database aktif atau mengklaim PITR/RPO/RTO usaha.

## Berkas dan kompatibilitas

Backend baru: `sales-draft-authority.ts`, `sales-pos-lookup.service.ts`, `sales-pos-lookup.controller.ts`. Resolver pricing existing diekstrak menjadi selector bersama tanpa mesin harga kedua; Sales module dan writer memakai grant hanya untuk walk-in/pickup. Jalur di luar batas itu tetap mengikuti kontrak existing. Tidak ada migration baru atau perubahan grant usaha.

Operations: transport header konteks, `/pos/page.tsx` dengan Suspense, workspace lookup, komponen draf, tautan resume dari detail walk-in/pickup, dan tes batas halaman. Kontrak/client: `pos-lookup.yaml`, root OpenAPI, rujukan Sales-read dan generated client. Helper/test/runner, owner record, AI_CONTEXT, panduan dan laporan diperbarui bersama. Manifest SHA lengkap ada di `.local/LOCAL024_LOOKUP_CHECKPOINT_2026-10-14.json`.

Original 25 berkas WIP dilindungi dan cocok SHA. Perubahan terhadap tahap writer/scaffold sebelumnya dibatasi pada berkas terkait keputusan LKP. Git staging/HEAD tidak diubah. UAT, konfigurasi usaha, firewall/domain, hosting dan AI Factory relay tidak disentuh.

## Review dan lanjutan

Galeri lokal: `.local/review-local024-operations.html`. Panduan/perintah ulang: `09-runbooks/REVIEW_KASIR_OPERATIONS_LOCAL024.md`. Galeri dapat dibuka di komputer pengguna dan dibagikan lewat layar secara manual, tanpa akun atau akses eksternal otomatis.

Rekomendasi tahap berikutnya: koordinasikan kepemilikan 12 halaman build yang bermasalah sebelum memisahkan komponen dari `page.tsx`; jangan mematikan typecheck. Berikutnya lanjutkan matriks PRD sesuai kontrak owner yang berlaku. Bukti ini belum merupakan penerimaan penuh POS/toko atau izin finalisasi transaksi.

Kuota terakhir: mingguan 38% terpakai / 62% tersisa; batas lima jam tidak tersedia. Tidak ada angka biaya/kredit per tahap yang dapat dibuktikan dari alat. Tidak ada instalasi, pull image, publikasi atau layanan berbayar baru.
