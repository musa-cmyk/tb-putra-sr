# Laporan kuantitas stok CSV DEMO: bukti lokal

14 Oktober 2026. Basis HEAD `be50514bf18701786604cf2b8d2b80cbd54abcb7`, branch `feat/pricing-foundation`. Source tahap stok masih lokal, belum commit/push/CI. [Keputusan additive owner](../../00-governance/STOCK_DEMO_REPORT_ADDENDUM_v1.0.md): DEC-RPT-STK-DEMO-001, owner **oke setuju** melalui parent, Sentinel_511d8f09d8bc81919d0118bc8c1dee66.

## Hasil dan batas

RPT-STK-AC-001..019 dijalankan pada PostgreSQL 17.9 disposable dengan data sintetis. 17 kasus native unik lulus secara komposit: 001..010 pada run awal valid, 011..017 dilanjutkan pada fixture yang sama setelah memperbaiki alasan/lineage fixture. Source dan bukti valid tidak diberi nama ulang sebagai tes baru. Gate 018 browser dan gate 019 recovery lulus. Ini penerimaan irisan CSV quantity-only DEMO, bukan seluruh laporan/keuangan/stok usaha.

Implementasi: formatter exact decimal/quoting/formula protection; filter whitelist; snapshot immutable repeatable-read; fresh identity/role/source lokasi pada request/worker/replay/status/download; actor-only output stok; idempotensi/concurrency/rollback; dispatcher CTL existing; guard 000034 untuk tepat kode impor/stok; private runtime terisolasi default unavailable; UI RPT-01. Tidak mengubah ledger/saldo saat membuat laporan atau menambah permission/grant usaha. Migrasi hanya pada disposable, tidak UAT.

| Bukti | Hasil |
| --- | --- |
| Pure schema/CSV | 4 PASS: whitelist, metadata nol DATA, decimal/anomaly, formula, duplicate/tamper, 100/101 DATA, tepat 1 MiB vs satu byte lebih |
| Native 001..010 | 10 PASS termasuk oracle ordered set >25, source posting berubah setelah capture, worker baru dan scan ClamAV nyata |
| Native 011..017 | 7 PASS pada fixture retained: nol/anomali/transit, replay bersamaan, rollback audit/outbox, metadata, privacy/file tamper, unavailable scan, 100/101 DATA |
| Browser 018 komposit/replay | PASS: login/katalog, receipt lama -> worker restart -> bytes unduh; parser independen/set/decimal/metadata/hash; 3 Axe/layout; revoke lokasi/status/file ditolak; client company ditolak; actor tanpa izin ditolak; 8 tabel domain tetap sama |
| Browser 018 kontinu baru | PASS, 8 pemeriksaan: request baru tanpa replay -> polling sampai COMPLETED -> unduh CSV aktual; menguji timing saat scan berjalan, tanpa build atau migrasi ulang |
| Recovery 019 | PASS: 87 tabel dan 34 migrasi cocok, 3 file cocok, source tetap utuh; restored bytes/hash sah, sesi tidak valid dan lokasi dicabut menolak download |
| Build/kontrak | API/client dan salinan Operations build PASS; OpenAPI lint/generate PASS; TypeScript API/UI dan lint scope terkait PASS pada pemeriksaan valid |
| Regresi terdampak | 19 PASS: inventaris migrasi lama (batas F2 tidak berubah) dan 5 isolasi runtime impor. Angka ini bukan 19 gate stok |

Pemeriksaan tambahan protokol scanner yang sempat terputus sudah ditutup: **8 PASS, 0 FAIL, 0 SKIP** pada source final. Tujuh kasus memisahkan stale/future/engine/verification/infected/skipped/timeout; satu kasus menolak target import/UAT/production/remote. Kondisi waktu pada setiap kasus dipisahkan agar satu cacat tidak menutupi cacat lainnya. Ini protokol unit negatif, bukan scanner failure nyata; tidak memakai CLEAN mock untuk menerima output. Scan positif native/browser memakai engine/provider/definition/bytes nyata. Lint scope terkait, TypeScript API final, typecheck khusus berkas tes dan format berkas final PASS. Bukti `.local/stock-scanner-final-unit.json`; penutupan ini tidak mengulang 19 gate, build, scan nyata atau recovery.

## Acuan bukti lokal

Publikasi source/tes/dokumentasi tahap ini kemudian mendapat persetujuan owner terpisah melalui Sentinel_01267dacb47c8191993a3c8bd54ca93f / Sentinel_17afb0cdf69081918a07a59085a9d6e6. Hasil CI harus dinilai pada SHA publikasi, bukan diasumsikan dari bukti lokal ini. Dump, volume, gambar/galeri, konfigurasi/credential dan `.local` tidak termasuk commit. Helper pemeriksaan target pemulihan disertakan sebagai `tools/local-review/verify-stock-restored.mjs`; perpindahan import/caller mempertahankan pemeriksaan asli tanpa mengulang recovery. Browser/galeri retained tetap untuk review komputer pengembangan seperti runbook.

Run/DB/container: `20261014030639730_bc9cd7`, `tbpsr_demo_stock_20261014030639730_bc9cd7`, `tbpsr-demo-stock-20261014030639730_bc9cd7`. Volume dan seluruh kegagalan/setup/backup tetap dipertahankan. Root `.local/demo-stock/20261014030639730_bc9cd7/`:

- `native.log`: 10 PASS lalu fixture alasan belum lengkap; kasus setelahnya belum dijalankan.
- `resume-011-017-1791947633038.log`: 7 PASS; sepuluh deselected memakai bukti sebelumnya, tidak dihitung ganda.
- `browser-1791949111477/`: bytes/parser dan tiga gambar 360/820/1280/Axe valid.
- `browser-1791949346890/`: gate browser komposit PASS, memakai gambar/CSV/hash yang sama.
- `browser-1791949877279/`: gate browser kontinu baru PASS, 8 pemeriksaan; gambar/CSV baru tersedia.
- `recovery-20261014034522202/evidence.json`: 87 tabel/34 migrasi/3 file dan restored authority PASS. Target baru dipertahankan, source tidak di-restore.

Kesalahan awal dipertahankan: fixture nama satuan ganda, SKU/UOM belum satu transaksi, alasan/lineage DEMO belum lengkap, provider Nest stok belum memakai factory, helper import/path/selector/DNS HTTP. Koreksi fixture tidak melonggarkan domain. Provider diperbaiki lalu hanya API dibuild ulang; UI valid dipakai ulang. Bukti browser yang sudah valid dipakai ulang, lalu satu alur kontinu tambahan memastikan polling selama scan. Restore pertama berhenti pada validasi label ownership sebelum start; label helper dicocokkan tepat, bukan guard dihilangkan.

## Resource, WIP dan non-scope

Satu tahap berat pada satu waktu. Scanner stok: limit 4 GiB + reserve 1 GiB dari Available yang sudah mengurangi stack aktif; profil ini khusus stok, guard impor tetap 6 GiB. Native/browser memakai monitor Available/Committed dan stop hanya proses milik run. Minimum teramati browser kontinu sekitar 4,79 GiB selama scan; bukan batas sebelum scanner atau bukti puncak instan. Tidak ada pressure stop/OOM dalam run lulus. Suhu/RPM tidak diukur. Batas disk/growth original tetap, tanpa prune, pindah cadangan atau perubahan OS.

Delapan WIP lama/tambahan tetap SHA-256 cocok pada pemeriksaan setelah browser dan sebelum recovery: dua next-env, tiga JSON inventaris/bukti, serta tiga dokumen review impor. Berkas tersebut tidak ditulis tahap stok. WIP source stok merupakan tambahan terpisah. Hash password fixture dipulihkan; browser/API/web/scanner/PG milik run ditutup. Tidak instalasi, jaringan publik, akun/grant/data usaha, UAT, push, merge, deploy atau relay.

Belum diterima: review klien, teknologi bantu/manual keyboard menyeluruh, injeksi OOM/tekanan host, scanner failure nyata untuk seluruh cabang negatif (protokol unit dibedakan), umur backup/RPO/RTO mesin, data usaha, laporan uang/laba/konsolidasi/PDF/XLSX, seluruh toko dan CI stock source final. CSV tetap salinan current snapshot, bukan saldo historis berdasarkan waktu transaksi.

Progres seluruh toko tetap **49,25% estimasi** / 43,5 poin paket selesai diuji pada laporan ini. LOCAL-034 yang sudah diterima diperkuat; belum menambah kredit LOCAL-035 penjualan/uang/laba/konsolidasi berdasarkan CSV stok saja. Parent dapat merekonsiliasi paket berikutnya menggunakan denominator tetap 100 poin/42 paket.

Pemetaan konservatif: LOCAL-034 (stok/transit/lineage scoped) sudah 1 poin x faktor 1; CSV stok memperkuat paket yang sama, delta nol. LOCAL-040 backup/restore sudah 1 x 1; 87 tabel/34 migrasi/3 file memperkuat bukti tanpa poin kedua. LOCAL-035 berbobot 3 untuk penjualan/uang/laba/konsolidasi/export/drill-down masih faktor 0: tidak ada ledger/metric/ekspor domain uang yang diterima oleh demo stok ini. LOCAL-042 importer/cutover tetap 1 x 0,25; laporan stok tidak menambah irisan impor. Infrastrukur export saja tidak diberi kredit lintas paket tanpa kemampuan domain terkait. Denominator tidak diubah atau ditambah paket baru. Perhitungan 42 paket yang dipertahankan: 43,5 poin selesai diuji + 5,75 kredit parsial = 49,25 dari 100. Jumlah tes dan berkas bukan dasar penambahan poin.
