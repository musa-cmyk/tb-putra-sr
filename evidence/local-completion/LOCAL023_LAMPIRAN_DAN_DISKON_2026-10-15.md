# LOCAL023 — batas penerimaan lampiran dan diskon beberapa baris

Checkpoint 15 Oktober 2026, HEAD `bcbb2e02062bd32e87914fe893d98ec59ae14780`, branch `feat/pricing-foundation`. Progres tetap **52,25%**, LOCAL-DENOMINATOR-v1 (100 poin/42 paket). LOCAL023 belum ditutup; tidak ada kredit penerimaan baru dari pemeriksaan statis atau audit ini.

## Hasil tahap ini

Jalur file privat existing dapat dipakai ulang sebagai fondasi, tetapi belum menerima parent Sales. Tidak perlu mengusulkan instalasi scanner: image ClamAV pinned dan volume definisi existing ditemukan. Yang belum disetujui adalah perluasan tujuan runtime privat ke lampiran harga beserta konfigurasi file demo. SB-04 tentang kewajiban alasan, ownership perusahaan/parent, pemeriksaan dan snapshot sudah disetujui; tidak diminta ulang.

Usulan siap ditinjau: [ATT-SALES-DEMO-01](../../.local/USULAN_LAMPIRAN_HARGA_DEMO_2026-10-15.md). Isinya konkret: PNG sintetis saja, ≤1 MiB, namespace `.local/demo-sales-files/<run>/objects`, parent `sales_order`, retensi sampai review tanpa auto-delete, izin attachment + parent Sales terbaru, hanya fixture disposable, serta reuse ClamAV existing dengan definisi sah ≤24 jam. Usulan mencakup refresh resmi definisi bila diperlukan, bukan instalasi/antivirus baru. Tidak ada kebijakan file yang diterapkan.

Empat skenario browser non-file ditambahkan dalam izin existing. TypeScript, ESLint, Prettier, sintaks runner dan `git diff --check` lulus. Browser belum dijalankan: preflight runner mencatat 8.137.998.336 byte / **7,58 GiB** RAM available dan menahan sebelum membuat container/API/Next/Chromium. Wrapper menganggarkan tambahan bertahap 3 GiB dan cadangan 6 GiB, sehingga membutuhkan sekitar 9 GiB sebelum rangkaian; tes mengukur lagi pada setiap tahap dan selama Next hidup. Cadangan tidak diturunkan untuk mengejar hasil lulus. Status bukti adalah `BLOCKED_CAPACITY`, bukan PASS atau kegagalan aplikasi.

## Daftar penerimaan dan keputusan yang tersisa

| Syarat | Status | Bukti dan batas |
| --- | --- | --- |
| Binding actual order/version/line UUID, scope/session/DENY, default nol dan batas nominal terkecil, riwayat | Selesai diuji pada irisan DRAFT existing | [Laporan harga manual gabungan](SALES_HARGA_MANUAL_GABUNGAN_2026-10-15.md) dan [UI batas](SALES_LIMIT_UI_2026-10-15.md). Bukti sebelumnya tidak diulang atau diubah. Pemeriksaan 117 SHA seluruh WIP existing identik. |
| Perhitungan exact allowance gabungan, line discount lebih dahulu, invoice proporsional/largest remainder, minimum sesudah diskon | Native/HTTP existing selesai diuji; bukti browser tambahan sedang dikerjakan | Empat skenario baru siap; **NOT RUN** karena preflight kapasitas. Tidak menganggap compile sebagai bukti alur nyata. |
| F0-B independen, re-evaluasi material, stale/replay/race/rollback, audit/outbox, recovery DRAFT dan config | Selesai diuji dalam irisan existing | Bukti native/browser/recovery pada laporan harga manual. Tidak ada perubahan aplikasi/schema pada tahap ini; recovery valid sebelumnya digunakan kembali. |
| Alasan/catatan wajib, ownership dan snapshot file yang diwajibkan | Aturan SB-04 sudah disetujui; pemeriksaan metadata/penolakan existing tersedia | Port runtime nyata masih unavailable. File wajib tetap ditolak; tidak dibypass melalui UI atau flag client. |
| Upload/scan/download/recovery file harga nyata dari browser | Tertahan keputusan konfigurasi **ATT-SALES-DEMO-01** | Perluasan purpose privat ke Sales dan PNG/ukuran/retensi/akses fixture belum diterapkan. Setelah keputusan, perlu bukti actual bytes + scan receipt + DB + browser + recovery; audit scanner existing saja belum memenuhi AC-GEN-021. |
| Re-evaluasi harga manual pada command konfirmasi | Dependensi implementasi LOCAL025, belum dimulai pada tahap ini | Semantik CMD-02 sudah terkunci; bukan alasan meminta ulang keputusan harga/SB-04. Saat LOCAL025 dikerjakan, harus memakai lineage manual dan menolak sumber/otoritas/alasan/config/approval yang berubah. Bukti harga saat confirm tetap terbuka; belum mengklaim penerimaan manual end-to-end. |
| Final invoice, stock issue pickup, kas/AR dan snapshot POST | LOCAL026, belum dimulai pada tahap ini | Tidak dimasukkan sebagai implementasi LOCAL023. Flag `usable_for_sale=false`, `final_authorized_price=null` tetap berlaku. Tidak ada lompatan ke LOCAL025/026. |

Prioritas lanjut LOCAL023: jalankan empat skenario saat kapasitas cukup; tinjau usulan lampiran dan, bila disetujui, implementasikan adapter Sales terisolasi serta bukti negatif/recovery. Dua blocker nyata saat ini adalah kapasitas browser dan konfigurasi lampiran Sales. Integrasi confirm dicatat sebagai dependensi lintas paket, bukan keputusan usaha baru yang dibuat-buat atau syarat seluruh pembayaran/delivery harus selesai dahulu.

## Empat skenario browser yang siap dijalankan

1. Dua basis sama 10,01, diskon invoice 0,03: alokasi 0,02/0,01 mengikuti nomor baris. Cocokkan respons, snapshot, baris/header dan reload.
2. Harga 9,50/10,01, diskon baris 0,10/0,00, invoice 0,03: basis setelah diskon 9,40/10,01 menghasilkan alokasi 0,01/0,02, net 9,39/9,99, total diskon 0,13. Rekonsiliasi pajak/rounding memakai profil fixture existing.
3. Harga 9,50, diskon baris 0,30 per baris, invoice 0,50: net 8,95 di bawah minimum sintetis 9,00 meskipun harga input di atas minimum. Maker tidak bisa apply; browser checker independen meninjau payload dan menerapkan melalui F0-B.
4. Harga 8,00, diskon baris 2,00 dan invoice 3,00: pemakaian batas gabungan 5,51 per baris melebihi allowance sintetis 5,00. Harus 403 tanpa proposal/aplikasi/perubahan order; tidak dapat mengajukan checker untuk melewati allowance biasa.

Semua nilai di atas hanya data uji sintetis, bukan harga/limit/pajak usaha. Setiap alur mencocokkan order versi 1→2 dan UUID asli, split baris/invoice immutable serta pembacaan ulang dari browser. Tabel keuangan/stok/reservation/balance dibandingkan sebelum/sesudah, bukan hanya tampilan nominal. Axe desktop/ponsel dan overflow baru dinilai jika runtime benar-benar berjalan. Tidak ada screenshot baru atau nilai Axe baru yang diklaim pada checkpoint tertahan ini.

## Pemakaian ulang jalur privat

- Existing `DemoFilesRuntime` aktif hanya pada `NODE_ENV=test`, database loopback dan prefix/run impor atau stok yang tepat. Write-once, hash/size, penolakan path/symlink, capability actor ≤5 menit, ClamAV network-none/read-only, signature/freshness sudah tersedia.
- Existing `migration_files` dan parser JSON/CSV bukan intake gambar Sales. Download existing mengharuskan parent batch/report dan otoritas impor/laporan. Jangan memberi permission migration kepada kasir atau memalsukan parent untuk memakai jalur ini.
- `AttachmentEvidencePort` dan pembaca bukti harga sudah menyediakan seam verifikasi server: policy sah, bytes/MIME/hash cocok, scan CLEAN, same company/parent, permission `attachment.read`, serta pembacaan ulang authority sesudah I/O. Default unavailable tetap tepat sampai adapter disetujui dan dibuktikan.
- Image/volume tersedia bukan bukti definisi masih segar atau scan PNG hari ini. Tidak menjalankan scan/updater dan tidak memakai Windows Defender sebagai bukti penerimaan attachment. Tidak mengakses folder data pengguna.

## Berkas tahap ini dan verifikasi

Baru, tanpa mengubah 117 berkas checkpoint:

- `00-governance/LOCAL023_DISCOUNT_BROWSER_TEST_CONTRACT_2026-10-15.md` — kontrak bukti, peran, state, efek atomik, OCC dan batasnya.
- `apps/api/test/helpers/sales-manual-discount-browser-story.ts` — empat skenario komposisi diskon dengan DB/snapshot/reload dan pemeriksaan negatif.
- `apps/api/test/security/sales-manual-discount.browser.integration.test.ts` — browser/API nyata, fixture disposable, guard kapasitas, perbandingan tabel keuangan/stok, cleanup.
- `tools/local-review/verify-sales-manual-discount-browser.mjs` — wrapper SHA-guard pada runner existing, preflight lebih ketat sebelum layanan dan marker bukti khusus.
- Dokumen laporan ini beserta manifest JSON; usulan file dan checkpoint runtime di `.local`.

Hasil baru: TypeScript PASS; ESLint PASS; Prettier PASS; `node --check` PASS; `git diff --check` PASS. Browser/negative runtime/Axe baru **NOT RUN** karena kapasitas. Tidak ada perubahan API/UI/schema/policy/grant aplikasi, migration baru, build baru, atau pengulangan recovery; build dan recovery valid existing tetap dirujuk dalam lingkup yang benar.

Bukti lokal: `.local/LOCAL023_CLOSURE_BEFORE_2026-10-15.json`, arsip `.local/local023-closure-before-2026-10-15`, `.local/sales-manual-discount-browser-overlay-*.json` berstatus `BLOCKED_CAPACITY`, `.local/LOCAL023_CLOSURE_RUNTIME_2026-10-15.json`, dan manifest laporan. Checkpoint runtime 09:23:33Z: 0 proses Node proyek, 0 container LOCAL024 aktif, browser/scanner tidak dimulai; C sekitar 24,76 GiB/D 14,52 GiB bebas. Staging 0 dan HEAD tetap.

## Cara menjalankan ketika kapasitas cukup

Dari root checkout `pricing-foundation`, gunakan Node yang sudah terpasang:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-discount-browser.mjs
```

Salinan development sudah disiapkan pada `.local/pos-operations-build/20261015092346507` tanpa memulai layanan; perintah pertama hanya diperlukan kembali bila source atau pointer build berubah. Runner kedua menolak target eksternal, memakai PostgreSQL existing image tanpa pull, membuat DB disposable sendiri dan layanan loopback; otomatis berhenti pada guard bila kapasitas belum cukup. Container/volume bukti dipertahankan sesuai runner existing, tidak prune/hapus. Saat PASS, JSON proof, log dan screenshot berada di `.local/local024-native/<run>/`; jangan menganggap checkpoint tertahan sebagai hasil itu.

Untuk meninjau hasil tampilan yang sudah terbukti sebelumnya, gunakan [panduan review UI batas](../../09-runbooks/REVIEW_UI_BATAS_POTONGAN_LOKAL.md) dan galeri `.local/REVIEW_UI_BATAS_POTONGAN_2026-10-15.html` di komputer pengguna atau berbagi layar. Galeri tersebut adalah bukti tahap UI existing, bukan hasil empat skenario yang belum berjalan. Tidak membuka tunnel, hosting, firewall atau akses jaringan luar.
