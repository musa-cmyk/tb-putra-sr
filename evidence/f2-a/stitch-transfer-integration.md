# Integrasi Stitch Transfer Antar Gudang

## Sumber dan batas

Desain: ZIP `stitch_tb_putra_sr_ui_ux_frontend_design (10).zip` (8 Oktober
2026), enam folder `p06_trf_01` sampai `p06_trf_06`. HTML prototipe tidak
disalin sebagai aplikasi; PNG/HTML sumber tetap lokal dan tidak ditambahkan ke
source control. Baseline sebelum perubahan: `17ad6f0cbd7eed14726177d413e9021cabf620ee`.

Otoritas: `AI_CONTEXT.md`, `INDEX.md`, PRD-TRF-001–006, PRD-INV-001–007,
BR-07.01–12, workflow Inventory, database/API lock, AC-TRF dan AC-CMD-06/07,
serta `00-governance/F2A_TRANSFER_ADDENDUM_v1.0.md` (DEC-F2A5-01–05).
Addendum F2-A mengatasi referensi approval langsung dan receiving sebelum
dispatch final dalam dokumen/prototipe lama. ID layar Stitch TRF-01–06 bukan
ID endpoint TRF-01–10 dalam registry kontrak.

Scope: presentasi dan navigasi frontend Transfer. Next/React, TanStack Query,
`@tbpsr/ui`, design tokens, AppHeader, locale, Protected, serta API/session
recovery yang sudah ada dipakai ulang. CSS Modules membatasi perubahan visual
ke Transfer. Tidak ada dependency, backend, migration, schema, API/generated
client, business rule, atau konfigurasi database yang berubah.

## Pemetaan desain → route → API → permission

Semua endpoint di bawah memakai prefix `/api/v1`. Semua workspace dokumen
memerlukan `transfer.read`; navigasi workspace tidak memberikan authority
command. Permission dan status dari server menjadi pemeriksaan awal UI; server
tetap memutuskan scope, DENY, approval, quantity, OCC, dan invariant transaksi.

| Stitch | Route | API yang digunakan | Permission command / scope |
| --- | --- | --- | --- |
| TRF-01 daftar/permintaan | `/inventory/transfers` | GET/POST `/stock-transfers`; PATCH `/{id}` di detail; POST `/{id}/request` | `transfer.create/update/request`; source company/branch/warehouse |
| TRF-02 picking/dispatch | `/inventory/transfers/{id}/dispatch` | GET `/{id}`; POST `/{id}/dispatch` | `transfer.dispatch`; source scope |
| TRF-03 detail/timeline | `/inventory/transfers/{id}` | GET `/{id}`, GET `/{id}/discrepancies`; GET `/audit-logs?entity_type=stock_transfer&entity_id={id}` | `transfer.read`; source atau destination scope; tambahan `audit.read` untuk timeline |
| TRF-04 receiving | `/inventory/transfers/{id}/receive` | GET `/{id}`; POST `/{id}/receipts` | `transfer.receive`; destination scope |
| TRF-05 discrepancy | `/inventory/transfers/{id}/discrepancy` | GET/POST `/{id}/discrepancies`; POST `/{id}/discrepancies/{discrepancyId}/resolution-requests` | `transfer.discrepancy.resolve`; source dan destination scope |
| TRF-06 completion/audit | `/inventory/transfers/{id}/complete` | GET `/{id}` dan discrepancy; GET `/inventory-reconciliation?source_type=TRANSFER&source_id={id}`; audit; POST `/{id}/complete` | `transfer.complete`; kedua scope; tambahan `inventory.ledger.read` dan `audit.read` untuk evidence terkait |

Approval transfer/resolusi tetap melalui `/approvals/{approvalId}` dengan API
F0-B `/approval-requests/{id}` dan `/{id}/actions`, permission
`approval.request.read` / `approval.action.create`, effective policy dan checker
independen dari server. Tidak dibuat direct transfer approve atau engine baru.
Cancel memakai `transfer.cancel` sebelum physical dispatch, source scope.

## Klasifikasi komponen desain

| Komponen | Klasifikasi dan implementasi |
| --- | --- |
| Green palette, cards, panel samping, navigasi workspace | Diintegrasikan melalui tokens dan CSS Modules; AppHeader bersama dipertahankan agar modul lain tidak berubah |
| Daftar, draft editor, filter status, pagination | Dipakai ulang dan ditata ulang; KPI berlabel **halaman ini**, bukan agregat perusahaan yang tidak tersedia |
| Picking, dispatch quantity | Adaptasi: quantity base kanonis per baris; tidak mengarang picked quantity atau command picking terpisah |
| Summary/status, matrix quantity, lokasi/UOM | Nilai API aktual; ID ditampilkan saat nama master tidak tersedia. Tidak menjumlahkan quantity lintas SKU |
| Timeline dan audit | Audit aktual, permission gated, document scoped dan cursor pagination. Bukan timeline/trip/timestamp/aktor sintetis |
| Receiving dan quarantine | Accepted/damaged/rejected/shortage/overage dari command yang ada; quarantine ditentukan server |
| Resolusi discrepancy | Enam kategori dan tiga resolution code kontrak, proposal F0-B dan tautan approval; tidak langsung mengaktifkan stok |
| Checklist completion | Turunan data server dengan label belum diverifikasi bila evidence belum berhasil dibaca; bukan capability server baru |
| Receiving saat SHIPPED/dispatch belum final | **Bertentangan** dengan F2-A; jalur ini dihentikan/read-only. Receiving hanya IN_TRANSIT/PARTIAL_RECEIVED |
| Receiving otomatis completion | **Bertentangan**; completion tetap command eksplisit setelah rekonsiliasi |
| GPS/geofence, armada/driver/trip/capacity, weighbridge, PDF surat jalan | Tidak didukung kontrak Transfer; tidak diimplementasikan |
| GL, nominal kerugian, klaim asuransi, threshold/level checker tetap, sertifikasi/hash palsu | Tidak didukung/di luar scope; tidak diimplementasikan |
| Priority/planned date, attachment proof, scanner yang mengubah qty, persist receipt draft | Tidak ada kontrak command/evidence Transfer untuk perilaku desain tersebut; tidak dibuat simulasi |
| Picker nama warehouse/location/reason/SKU untuk draft | Kontrak Transfer belum menyediakan opsi master lengkap. Input ID yang sudah ada dipertahankan dengan petunjuk; tidak menyimpulkan master dari saldo atau memberi permission baru |

## State, transaksi, keamanan

- DRAFT atau REQUESTED + effective RETURNED: edit/resubmit sesuai permission.
  REQUESTED/PENDING menaut ke F0-B. REJECT/EXPIRED tidak diubah menjadi sukses.
- APPROVED/PICKING/SHIPPED: dispatch. SHIPPED tidak dapat receiving/cancel.
- IN_TRANSIT/PARTIAL_RECEIVED: receiving; discrepancy juga dapat dicatat pada
  RECEIVED. Resolusi memakai version discrepancy, bukan version transfer.
- RECEIVED: completion hanya ditawarkan setelah discrepancy berhasil dibaca,
  semuanya RESOLVED, sisa kirim/transit nol, dan permission tersedia. Server
  masih memeriksa ledger, reservation, approval, OCC dan kedua warehouse.
- COMPLETED/CANCELLED: read-only. Route langsung tidak membuka form ilegal.
  Form yang sudah terbuka turut ditutup dari render bila state/permission berubah.
- Dispatch/receipt tetap memakai exact decimal string, event identity,
  idempotency dan If-Match melalui API helper yang ada. Tidak ada floating point
  quantity, optimistic ledger mutation, timer/alert sukses, atau direct balance edit.
- Approval reserve sumber; dispatch source → custody; receipt custody → tujuan/
  quarantine; completion tidak memindahkan stok. Semua efek tetap transaksi
  backend F2-A dengan audit/outbox yang tidak diubah.
- Timeline hanya dimount setelah detail lolos akses dan hanya fetch dengan
  `audit.read`. Saat command berhasil, audit di-invalidate bersama read-model.
  Navigasi antar workspace menyegarkan read-model kanonis karena cached route
  tree dapat tetap mounted; tersedia juga tombol muat ulang. Bukti ledger
  tersembunyi bila izin baca dicabut, walaupun data masih ada dalam cache.
  Provider yang ada tetap membersihkan query cache saat auth/context berubah;
  bindApiSession dan single-flight refresh dipertahankan.

## Verifikasi

Hasil akhir:

| Pemeriksaan | Hasil | Evidence lokal di `.local/stitch-transfer-20261008/` |
| --- | --- | --- |
| `pnpm exec vitest run --maxWorkers=1 --no-file-parallelism apps/operations-web/test` | **203 PASS, 0 FAIL**, 18 suite; termasuk 29 tes Transfer, API client dan session renewal | `logs/ui-final.log` |
| `pnpm exec vitest run --maxWorkers=1 --no-file-parallelism apps/api/test/security/stock-transfer.integration.test.ts packages/database/test/transfer-discrepancy-immutability.migrations.test.ts` | **8 PASS, 0 FAIL**, 2 suite | `logs/transfer-backend-01.log` |
| `pnpm exec playwright test e2e/inventory-transfer-ui.spec.ts --workers=1 --output=.local/stitch-transfer-20261008/playwright-final` | **10 PASS, 0 FAIL** | `logs/browser-final.log`, `playwright-final/` |
| `pnpm --filter @tbpsr/operations-web typecheck` | **PASS** | `logs/typecheck-final.log` |
| ESLint hanya file TS/TSX berubah | **PASS** | `logs/lint-final.log` |
| Prettier check hanya file berubah | **PASS** | `logs/prettier-final.log`, pemeriksaan ulang setelah finalisasi laporan |
| `git diff --check` | **PASS**, hanya peringatan normal LF/CRLF Windows | `logs/diff-check-final.log` |
| Inspeksi secret terhadap 13 file perubahan | **0 temuan**, tidak ada file environment | `secret-review.json` |

Browser menguji workflow command dispatch → receiving → proposal resolusi,
If-Match/idempotency/company headers, SHIPPED yang tidak dapat receiving,
direct workspace, completion yang terblokir dan terminal read-only. Ketiga
viewport 1280/820/390 diuji pada kedua proyek; regresi mobile juga memakai
viewport 360. Ada 48 pemeriksaan Axe/overflow beserta screenshot dari keenam
desain dan kondisi blocked. Pemeriksaan visual lokal dilakukan terhadap
layout desktop dan mobile, termasuk form, tabel quantity dan completion.

Regresi baru turut menguji permission-only reads, audit pagination/company
filter, forbidden tanpa audit fetch, discrepancy evidence yang gagal dibaca,
sisa transit, refresh eksternal, konflik versi yang membuat form menjadi
read-only, dan pencabutan izin baca ledger terhadap data cache.

Kegagalan awal dipertahankan dalam log/trace yang berbeda: dua kesalahan
typecheck pada kode/test baru serta locator tes diperbaiki; browser awal juga
menemukan navigasi tes yang belum selesai dan stale read-model ketika kembali
ke cached workspace. Perbaikan mencakup penantian navigasi pada harness,
invalidation kanonis saat perpindahan workspace dan tombol refresh. Tidak ada
assertion/permission/backend invariant yang dilemahkan.

Tidak ada active TBPSR mutation, ceremony, deploy, commit atau push dalam slice
ini. Stash dan F2-A tag dipertahankan.

HEAD tetap `17ad6f0cbd7eed14726177d413e9021cabf620ee`; stash tetap
`2074f7feed1232d9838ceccd1f513037e68db8f6`; tag F2-A tetap menunjuk
`4300d8fded5a2d6315e156f6839abdd3d45c9adb`. Working tree memuat tujuh file
modified dan enam file untracked yang seluruhnya termasuk slice ini.

## File perubahan

Tujuh file yang sudah ada:

- `apps/operations-web/app/inventory/transfers/page.tsx`: daftar, ringkasan
  halaman dan draft panel.
- `apps/operations-web/app/inventory/transfers/[transferId]/page.tsx`: workspace,
  matriks quantity, command gates, refresh dan evidence.
- `apps/operations-web/app/inventory/transfers/[transferId]/receive/page.tsx`:
  reset editor saat identitas transfer berubah.
- `apps/operations-web/app/inventory/transfers/transfer-forms.tsx`: identitas
  SKU/lokasi di samping quantity dispatch/receiving.
- `apps/operations-web/app/inventory/transfers/transfer-i18n.ts`: teks ID/EN.
- `apps/operations-web/test/inventory-transfer-ui.test.tsx`: regresi unit UI.
- `e2e/inventory-transfer-ui.spec.ts`: workflow dan responsive/a11y browser.

Enam file baru:

- `apps/operations-web/app/inventory/transfers/transfer-workspace.tsx`:
  navigasi, metrics, stage rail, checklist dan audit timeline bersama.
- `apps/operations-web/app/inventory/transfers/transfer-workspace.module.css`:
  styles Transfer yang terisolasi, desktop/tablet/mobile.
- `apps/operations-web/app/inventory/transfers/[transferId]/dispatch/page.tsx`.
- `apps/operations-web/app/inventory/transfers/[transferId]/discrepancy/page.tsx`.
- `apps/operations-web/app/inventory/transfers/[transferId]/complete/page.tsx`.
- Dokumen pemetaan/hasil ini.

## Batas hasil dan keputusan lanjutan

- ZIP terbaru di Downloads dipakai sebagai acuan (asumsi berdasarkan versi dan
  waktu modifikasi); ZIP asli tidak diubah. Integrasi mengadaptasi workspace,
  bukan mengganti global shell seluruh aplikasi dengan sidebar prototipe.
- Jalur receiving sebelum final dispatch, completion otomatis, serta authority
  berdasarkan nominal/role/level tetap tidak diterapkan sesuai addendum.
- Selector master lengkap dan trip/document evidence membutuhkan kontrak baca
  serta scope yang jelas sebelum diperluas. Scanner simulasi yang otomatis
  mengubah quantity tidak diterapkan; lookup barcode Master yang ada bukan
  bukti dispatch/receiving. Tidak ada API/permission baru yang diasumsikan.
- GPS, GL, asuransi dan sertifikasi bukan blocker workflow kanonis F2-A;
  fitur tersebut tetap di luar scope dan memerlukan persetujuan terpisah.
- Verifikasi browser memakai fixture API terkontrol. Regresi backend memakai
  database pengujian terisolasi. Tidak diklaim sebagai live transactional smoke
  baru pada database aktif TBPSR.

## Checkpoint follow-up: readiness detail sebelum accessibility scan

Pada checkpoint P06/P07 tanggal 9 Oktober 2026, putaran browser menghasilkan
23 PASS dan 1 FAIL pada Transfer desktop 390 px (`document-title`). Log dan
trace asli dipertahankan di `.local/p06-p07-20261009/`, khususnya
`logs/checkpoint-integrated-browser.log` dan folder `playwright-checkpoint/`.

Trace membuktikan assertion heading dan title masih berjalan pada URL daftar
`/inventory/transfers`. Nomor dokumen juga merupakan `h2` pada daftar sehingga
assertion heading tanpa level lolos sebelum navigasi selesai. Axe runPartial
dimulai pada daftar dan selesai setelah URL berubah ke detail. Snapshot sesudah
navigasi memiliki title kanonis `TB Putra SR Operations`, sesuai metadata root
layout; tidak ditemukan konfigurasi title detail yang hilang secara permanen.

Tiga percobaan ulang sumber asli PASS, sesuai sifat race yang intermittent.
Perbaikan terbatas pada tes: tunggu URL detail kanonis dan heading dokumen
level 1 sebelum pemeriksaan title, overflow dan Axe. Tidak ada title sintetis,
aturan Axe yang dinonaktifkan, retry otomatis, atau perubahan aplikasi/domain.

Verifikasi baru setelah perbaikan, dengan API fixture dan database terisolasi:

| Pemeriksaan | Hasil | Log di `.local/p06-p07-20261009/` |
| --- | --- | --- |
| Transfer desktop 390 px, lima eksekusi terpisah | 5 PASS, 0 FAIL; lima trace memastikan URL detail aktif sebelum Axe | `logs/title-fix-repeat.log`, `title-fixed-trace-summary.json` |
| Seluruh Playwright P06/P07, retries=0 | 24 PASS, 0 FAIL; 120 screenshot responsive | `logs/title-fixed-full-browser.log`, `playwright-title-final/` |
| Ops UI dan regresi Purchasing/Inventory terkait | 318 PASS, 0 FAIL; 26 suite | `logs/title-fixed-regression.log` |
| Operations UI dan API typecheck | PASS | `logs/title-fixed-ui-type.log`, `logs/title-fixed-api-type.log` |
| Changed-file ESLint dan Prettier | PASS | `logs/title-fixed-lint.log`, `logs/title-fixed-format.log` |

Hasil ini tidak menghapus kegagalan sebelumnya atau mengklaim active database
smoke baru. Publikasi tetap melalui branch checkpoint dan Draft PR; hasil CI
commit yang dipublikasikan dilaporkan melalui status GitHub Actions.

## Checkpoint follow-up: overflow checklist pada Chromium Linux 360 px

GitHub Actions run `37872085899` pada commit `e1f94b5` tetap dipertahankan:
61 Playwright PASS, 1 FAIL, document width 371 pada viewport 360. Kasus title
390 px lulus; kegagalan ini merupakan layout checklist, bukan navigasi/title.

Reproduksi pada Windows dan image Playwright Linux tanpa DejaVu tidak overflow.
Setelah memasang `fonts-dejavu-core` hanya di container diagnosis terisolasi,
Chromium 153.0.8010.12 mereproduksi tepat 371 px. CDP mengonfirmasi font label
DejaVu Sans. Ini membuktikan sensitivitas ukuran font; bukan alasan retry.

Elemen penyebab: `[aria-labelledby="transfer-checks-heading"] li:first-child > strong`
("Belum terpenuhi"), di `.checklist` dalam `.panel`. Ukuran sebelum perbaikan:

- Baris flex: x=33, width=294, right=327; overflow-x=visible.
- Label span: min-width=auto, width=194.375.
- Gap: 16 px. Status strong: min-width=auto, white-space=nowrap,
  computed width=127.891, x=243.375, right=371.266.
- Jumlah kebutuhan intrinsik 338.266 px melebihi baris 294 px. Flex tanpa wrap
  membuat status melampaui panel dan viewport. PageShell, metadata dan tabel
  internal bukan penyebab. Pada 390/820/1280 dokumen tetap selebar viewport.

Perbaikan aplikasi hanya `flex-wrap: wrap` pada `.checklist li` di CSS Module
Transfer. Status turun ke baris berikut jika perlu; teks tidak dipotong.
Sesudah perbaikan, dokumen 360 px dan status x=33/right=160.891. Tidak ada
penambahan body/html overflow hiding atau perubahan tabel internal.

Tes mempertahankan assertion document width dan Axe serta menambahkan batas
setiap child checklist terhadap baris. JSON diagnostik hanya geometri/style,
tanpa text/input/storage/header/network. Screenshot berasal dari fixture API
tes. CI mengunggah hanya diagnostik Transfer ini ketika gagal, retensi 7 hari.

Bukti lokal di `.local/p06-p07-20261009/`:

- Kegagalan CI lama: `logs/title-fixed-ci-failure.log`.
- Reproduksi 371: `logs/overflow-linux-dejavu-before.log`,
  `overflow/dejavu-before-dom.json`, `overflow/linux-dejavu-before-trace/`.
- Screenshot sebelum/sesudah: `overflow/dejavu-before-native-{width}.png`
  dan `overflow/dejavu-after-native-{width}.png`, width 360/390/820/1280.
- Pengukuran sesudah: `overflow/dejavu-after-dom.json`, seluruh empat viewport
  tepat selebar dokumen tanpa overflow; tabel desktop/tablet scroll internal.
- Lima pengulangan tes mobile-360 Linux: 5 PASS, 0 FAIL, retries=0;
  `logs/overflow-linux-fixed-repeat.log`.

Tidak ada perubahan backend/API/database/business rules atau mutasi DB aktif.

Verifikasi lanjutan 9 Oktober 2026: regresi Ops UI/Purchasing/Inventory 318 PASS,
0 FAIL (26 suite; `logs/overflow-regression.log`). Operations UI typecheck,
changed-file ESLint/Prettier dan diff check PASS. Seluruh P06/P07 Windows selesai
23 PASS / 1 FAIL (`logs/overflow-windows-full.log`): tes Transfer 390 px pada
project mobile-360 mencapai timeout 60 detik. Target overflow 360 px PASS.

Kampanye Linux tambahan juga menemukan timeout pada workflow Transfer 820/390 px;
publikasi dihentikan, bukan menambah retry/timeout atau mengubah assertion.
Trace 820 menunjukkan evaluasi width selesai lalu axe dimulai sekitar batas
60 detik di workspace completion; timeout terjadi saat scan berlangsung.
Ini tidak membuktikan defect state/stock atau overflow baru. Kampanye Windows
dan Linux berjalan bersamaan pada server dev lokal; pengaruh kondisi ini belum
diisolasi, sehingga hasil tidak disebut flaky atau PASS.

Log Linux tambahan: `logs/overflow-linux-full.log`; trace/error context di
`overflow/linux-full/`. Ringkasan trace timeout: `overflow/timeout-trace-summary.json`
dan `overflow/timeout-last-calls.json`. Eksekusi Linux tambahan dihentikan setelah
blocker ditemukan; sisa kasus tidak diklaim lulus. Tidak ada commit/push/CI baru;
Draft PR #10 tetap pada commit `e1f94b5` dengan CI lama gagal. Status publikasi
checkpoint BLOCKED sampai kegagalan timeout diverifikasi secara terpisah.

## Diagnosis terukur dan pemisahan workflow P06

Owner mengotorisasi diagnosis lanjutan setelah timeout. Kampanye browser baru
dijalankan bergantian, workers=1, retries=0. Sumber awal tes memiliki SHA-256
`0aff678d07d8a266843d5b4c7b85b66c272866625b222683e5f1ff647f87092b`; checksum harness instrumentasi dan CSS berada di
`.local/p06-p07-20261009/timing/baseline-checksum.json`. Trace kegagalan lama
tetap dipertahankan.

Skenario lama memuat delapan axe scan, delapan screenshot full-page, navigasi,
readiness dan transisi fixture dalam satu batas 60 detik. Windows 390 terisolasi
PASS dengan durasi Playwright 27.5 detik (tahap terukur 23.88); Linux DejaVu 820
terisolasi PASS 55.1 detik (tahap terukur 35.94). Axe menyumbang sekitar 60-67%
waktu terukur. Trace gagal sebelumnya berhenti pada axe completion ketika
anggaran total hampir habis, bukan bukti satu navigasi macet atau defect stok.
Pengaruh pasti scheduling/host terhadap variasi waktu tidak diasumsikan.

Durasi tahap terukur sebelum pemisahan, detik; auth dan refresh antar-workspace
tersimpan terpisah dalam JSON lengkap `timing/baseline-duration-summary.json`.

| Workspace | Windows total tahap | Windows axe | Linux total tahap | Linux axe |
| --- | ---: | ---: | ---: | ---: |
| trf-01 | 2.81 | 1.82 | 3.46 | 2.34 |
| trf-03 | 1.92 | 1.32 | 3.33 | 2.03 |
| trf-02 | 2.07 | 1.49 | 3.88 | 2.52 |
| trf-04-blocked | 1.96 | 1.35 | 4.25 | 3.13 |
| trf-04 | 3.06 | 2.18 | 4.54 | 3.01 |
| trf-05 | 2.48 | 1.92 | 3.92 | 2.86 |
| trf-06-blocked | 2.83 | 2.13 | 4.40 | 2.71 |
| trf-06 | 4.46 | 3.67 | 4.42 | 2.93 |

Perbaikan membagi workflow menjadi tiga tes independen per viewport:

- TRF-01/03/02: list/draft, detail, dispatch SHIPPED (tiga scan).
- TRF-04/05: entry dispatch, receiving blocked SHIPPED, perubahan fixture
  IN_TRANSIT, refresh melalui detail, receiving aktif, discrepancy (tiga scan).
- TRF-06: entry discrepancy, completion blocked IN_TRANSIT, perubahan fixture
  COMPLETED, refresh melalui detail, terminal immutable (dua scan).

Seluruh assertion, delapan scan, delapan screenshot, serta nav/state edges lama
dipertahankan. Fixture/state/session/page independen per tes; tidak bergantung
pada urutan atau hasil tes lain. Batas per tes tetap 60 detik. Viewport 360
ditambah ke 390/820/1280. Test command dispatch/receipt/discrepancy yang sudah
ada tidak dihapus. Perbaikan aplikasi tetap hanya flex-wrap checklist sebelumnya.

Probe mencatat navigation, readiness, title, overflow, axe dan screenshot melalui
test.step dan transfer-timing.json. File berisi checksum sumber aktual, platform,
viewport dan durasi; tidak berisi DOM text, input, storage, header atau network.
CI failure artifact memasukkan JSON timing ini bersama diagnostik geometri
dan screenshot Transfer dari fixture API. Tidak ada upload env/trace/network.

### Hasil verifikasi serial pada sumber perbaikan

Sumber final tes yang diuji memiliki SHA-256
`8044b2e0797dcb6ef59afc3c0b514534abe74400852ef7ffb63c757a75ceeed8`;
CSS `5d130600d184706f6888a5ededf4bf4e4764af007f65033f80364e3e563f9b81`.
Windows repeat awal memakai sumber sebelum perubahan whitespace Prettier
(`7d1deccf457f8b353899fcd9d7f92aa87b0d6a39cc34f2ff3f8661a01be6bfdf`).

- Windows 390/820, tiga pengulangan setiap kelompok: 18 PASS / 0 FAIL.
- Linux kasus receiving 360, tiga pengulangan: 3 PASS / 0 FAIL,
  durasi 28.2 / 26.4 / 34.3 detik.
- Seluruh P06/P07 Windows: 42 PASS / 0 FAIL, 6.4 menit.
- Seluruh P06/P07 Chromium Linux DejaVu: 42 PASS / 0 FAIL, 16.4 menit.
- Semua kampanye browser workers=1, retries=0, berjalan bergantian.
  Durasi maksimum tes workflow Transfer pada kampanye lengkap adalah
  Windows 14.0 detik dan Linux 39.4 detik; batas tetap 60 detik.

Log baru berada di `.local/p06-p07-20261009/logs/timing-*.log`;
timing per tahap dan screenshot berada di `timing/windows-full-final/`
serta `timing/linux-full-final/`. Ringkasan seluruh tahap berada di
`timing/final-duration-summary.json`. Delapan workspace/state scan per
viewport tetap lengkap, kini pada 360/390/820/1280 di kedua project.
Linux lokal memakai browser Docker menuju server Next Windows melalui proxy;
verifikasi Ubuntu penuh dilakukan oleh CI pada SHA yang dipublikasikan.

Kegagalan diagnosis tambahan tetap dipertahankan: kampanye Linux terarah awal
9 PASS / 1 FAIL (`logs/timing-linux-targeted.log`). Trace menunjukkan
`page.goto('/login')` belum selesai selama 60.6 detik; halaman HTML mendapat
200, tetapi satu chunk JavaScript Next belum menerima respons. Axe belum
berjalan pada kasus itu. Tiga pengulangan dengan observasi koneksi dan kampanye
Linux lengkap kemudian PASS tanpa perubahan login, timeout atau retry.
Observasi tiga pengulangan mencatat 23 koneksi, connect maksimum 23 ms dan
tanpa error; itu tidak membuktikan penyebab request yang sebelumnya tertahan.
Tidak ada perbaikan spekulatif pada aplikasi/proxy untuk kejadian terpisah ini.
Trace asli, `timing/login-timeout-summary.json` dan `timing/proxy-observed.json`
tetap tersedia.

Trace Linux timeout lama memulai axe completion sekitar 59.8 detik setelah
navigasi login, sehingga scan terakhir hampir tidak memiliki sisa anggaran.
CI kini menjalankan `pnpm test:e2e --workers=1 --retries=0` secara eksplisit.

Regresi baru pertama dengan parallelism default mencatat 309 PASS, 2 FAIL dan
1 worker error (26 worker spawned). Worker Windows inventory-posting keluar
dengan kode 2147483651; tes opname duplicate-line timeout pada batas 5 detik,
diikuti mismatch hitungan pada tes berikutnya. Log ini dipertahankan di
`logs/timing-regression-final.log`; penyebab exit worker tidak diasumsikan.
Tidak ada perubahan kode/timeout/assertion opname atau inventory-posting.
Kedua suite terisolasi kemudian 20 PASS / 0 FAIL, dan seluruh pilihan regresi
UI/Purchasing/Inventory dengan maxWorkers=1, retry=0 selesai 320 PASS / 0 FAIL
(26 suite, 120.01 detik; `logs/timing-regression-serial.log`). Hasil baru ini
dipisahkan dari laporan 318 PASS historis.

Operations UI typecheck, API typecheck dan changed-file ESLint baru PASS.
Pemeriksaan format hanya mencakup empat file berubah; tidak menjalankan formatter
repository-wide. Source inspection hanya menemukan empat file dalam scope dan
0 kecocokan secret lokal. Seluruh 524 entri backup awal cocok checksum; stash
dan semua tag tetap sama. Backend, API, database, migration serta business rules
tidak berubah, dan database TBPSR aktif tidak dimutasi.
