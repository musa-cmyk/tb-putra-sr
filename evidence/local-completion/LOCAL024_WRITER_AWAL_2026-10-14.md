# LOCAL-024 — bukti writer awal DRAFT DEMO

Status: **tahap awal terbukti; LOCAL-024/PRD penuh belum diterima**. Base HEAD `80353fa7c691a208106317676aa8fc81b237b14e`, branch `feat/pricing-foundation`. Owner menyetujui L024-WR-01..03 dan batas awal melalui `Sentinel_5c4b152fb7488191b472f030e2cf12ff` pada 14 Oktober 2026 09:42:57 UTC.

## Hasil

- Migration baru 000035 menambahkan rounding_adjustment signed NOT NULL DEFAULT0 dan invariant total baru, tanpa menulis ulang migration 000031 atau nominal historis. Guard status, identitas dan histori tetap.
- Kalkulasi gross per baris HALF_UP dua desimal, tax latihan10% per baris, tagihan HALF_UP rupiah dan delta terpisah; DRAFT baru NOT_STARTED. Input hasil/perubahan status client ditolak.
- Writer terisolasi create/edit atomik: fresh session/epoch/context/permission/DENY, canonical SKU/UOM/price reference, satu sumber lokasi sah, UUID line stabil, sequence company DEMO dengan padding6, idempotensi scoped SHA-256 base64url, digest header, CAS, audit dan event create existing. Provider default unavailable, hanya factory target fixture yang ownership-nya terverifikasi. Tidak membuka transaksi final.
- Komponen baru draft-workspace memakai util cart yang sudah diuji; save/hold/resume melalui API nyata. Komponen lama dan seluruh25 WIP awal tidak diubah. Komponen baru belum dipasang pada `/pos` Operations; demo UI memakai walk-in/pickup dan proyeksi fixture canonical.

## Pengujian dan lokasi bukti

| Tahap | Hasil | Bukti |
|---|---|---|
| Aritmetika approved | 23 PASS,0 FAIL,0 SKIP | `.local/local024-draft-calculation-approved-unit.json` |
| SQL native migration/compatibility | 7 PASS | `.local/local024-native/20261014095529418_a583a4/tests.json` |
| Writer native | 26 PASS | Suite writer dalam `.local/local024-native/20261014103220805_86d8de/tests.json`; kampanye gabungan saat itu FAIL karena Axe harness, bukan suite writer |
| Browser → API → PG | 1 kampanye PASS,5 kelompok alur; 3 viewport tanpa pelanggaran Axe/overflow | `.local/local024-native/20261014103541431_f9b4f1/browser-proof.json` |
| Backup/restore target baru | 1 kampanye PASS; 87 tabel cocok, receipt/retry pulih, sumber utuh | `.local/local024-native/20261014104032580_1fd63a/recovery-proof.json` |
| Regresi reader native | 15 PASS,0 FAIL; 1 kampanye browser lama dikecualikan | `.local/local024-native/20261014105609192_29cf08/tests.json` |

Bukti sebelumnya dipakai kembali: 94 unit dan9 browser cart offline, karena25 berkas terkait tetap cocok SHA-256. Tidak dihitung ulang sebagai tes baru. Kegagalan awal dan volume tetap disimpan: readiness TCP PostgreSQL, tanggal efektif fixture yang melanggar larangan backdate, field epoch yang keliru, encoding scope melebihi varchar64, fixture revocation tanpa reason, serta context Axe. Perbaikan mengikuti schema/kontrak; tidak melonggarkan validasi usaha.

Browser membuktikan POST201, PATCH200, GET200 dan stale PATCH409; perubahan layar tidak hilang. Clear meminta konfirmasi dan tidak menghapus draf server. UUID/nomor/line tetap, stock reservation tidak dibuat, field min/cost tidak terekspos, endpoint confirm/post tidak dibuka. Screenshot1024/820/360 ada dalam folder browser di atas. Browser/API/PG milik setiap run berhenti, volume dipertahankan.

Pemulihan memakai pg_dump custom data sintetis, pg_restore ke database baru, filter metadata DATABASE agar tidak menyentuh sumber, verify migration, fingerprint87 tabel dan replay tanpa nomor/event baru. SHA-256 dump: `91984d4fcea9d508b5004108e260f648b50add7dd4c826c5c30aca86913aaef3`. Ini tidak menerima backup terenkripsi/PITR/RPO/RTO usaha.

## Kompatibilitas dan batas yang belum dibuktikan

API/read model/client menambah selisih bertanda; client types dibangun ulang. Nominal lama delta0 tidak berubah. Code baru memerlukan schema000035; hanya harness sintetis yang dijalankan, UAT tidak dimigrasi atau direstart. Create yang sebelumnya404 kini routeDRAFT berpagar; akun read-only ditolak403, confirm/post tetap404. Regresi disesuaikan untuk memeriksa batas itu.

Belum diterima: pricing final/manual binding, diskon/fee positif dan pembagian residu, alur customer/delivery dari UI, lookup/proyeksi POS bagi kasir nyata, route Operations terintegrasi, kampanye semua variasi UOM/dependency bersamaan/seluruh line hidden/TTL lebih luas, serta keamanan dan pemulihan operasional penuh. Full build/E2E semua modul tidak diulang untuk tahap ini. LOCAL-024 tidak diberi faktor penuh atau kenaikan parsial; persentase tetap49,25% sesuai baseline, bukan73 tes sebagai skor selesai.

Laporan kualitas dan manifest akhir dicatat pada `.local/LOCAL024_WRITER_AWAL_CHECKPOINT_2026-10-14.json`. Panduan: `09-runbooks/REVIEW_DRAFT_TERSIMPAN_LOCAL024.md`. Tidak ada commit/push/merge/deploy, perubahan izin/data bisnis nyata, tunnel, scanner, atau pengaktifan AI Factory relay.
