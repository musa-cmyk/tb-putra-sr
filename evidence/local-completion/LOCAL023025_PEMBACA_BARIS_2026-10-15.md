# LOCAL023/025 — prasyarat pembacaan baris Sales

15 Oktober 2026. **Selesai diuji untuk pembaca internal DRAFT saja: 16/16 kasus native lulus.** Penerapan harga manual, approval Sales dan keseluruhan LOCAL023/025 belum diterima. Tidak menambah nilai progres.

Progres keseluruhan tetap **52,25%**, denominator 100 poin/42 paket dan rubrik LOCAL-DENOMINATOR-v1 tetap. Angka tersebut berasal dari penerimaan paket LOCAL024 cart/scan/DRAFT/hold DEMO, bukan dari irisan ini. Lihat [matriks LOCAL024](LOCAL024_ACCEPTANCE_2026-10-15.md).

## Kontrak dan implementasi

Dasar: PRD-SAL-004; BR-00.05/07/09, BR-01.01/03/04, BR-03.01/05/06, BR-04.09; AC-GEN-003/004/005/007/008/011 dan persiapan AC-CMD-02-02/03. Keputusan K-PRC-02 serta batas WR/LKP tetap berlaku. Ini belum menerima CMD-02 secara penuh.

`SalesDraftLineReadService` membaca header dan UUID baris yang benar-benar tersimpan, di transaksi pemanggil. Ia menggunakan authorizer DRAFT existing: sesi/epoch/konteks terbaru, izin Sales read+update, DENY, scope seluruh order, marker LOCAL024, walk-in/pickup dan runtime sintetis terverifikasi. Header/baris/lokasi dikunci shared. Versi CAS yang digunakan bernama `observed_order_version`, sesuai kolom header sebenarnya; tabel item belum mempunyai versi sendiri.

Hasil beku mencakup fakta kuantitas, konversi dan nominal DRAFT tersimpan. Harga minimum dan biaya tidak dibaca atau dikembalikan. Token internal hanya berlaku pada instance pembaca, transaksi dan identitas sesi yang sama; JSON token tidak dapat digunakan. Pembacaan berikutnya mengulang otorisasi dan query, kemudian membandingkan fingerprint. Fingerprint ini menjaga kesamaan pembacaan, bukan memberi izin harga manual.

Semua hasil tetap `usable_for_sale=false`, `final_authorized_price=null`, `can_apply_override=false`, `manual_authority_available=false`, `discounts_verified=false`, dan `line_version_mapping=UNRESOLVED`. Service tidak dihubungkan ke endpoint, UI, module produksi atau evaluator harga manual. Evaluator existing tetap memiliki binding `UNVERIFIED` dan provider unavailable.

## Bukti dan status penerimaan

| Bagian | Status | Bukti/batas |
|---|---|---|
| Pembacaan canonical tanpa write dan tanpa data minimum/biaya; snapshot beku/hash stabil | Selesai diuji | Native PASS |
| UUID baris milik order lain, baris hilang, order hilang | Selesai diuji | Tiga kasus ditolak |
| Versi order stale dan versi aktual; perubahan melalui writer canonical | Selesai diuji | Konflik versi lama, qty aktual 2.0000, fingerprint berubah |
| Token palsu/hasil JSON, aktor/epoch berbeda, transaksi berbeda | Selesai diuji | Ditolak; token asli dapat dibaca pada transaksi yang sama |
| Fakta material berubah dengan versi header tetap | Selesai diuji | Pembacaan ulang menolak; fault sintetis di-rollback |
| Izin read/update menjadi DENY setelah mint, scope DENY, sesi dicabut | Selesai diuji | Ditolak setelah revalidasi; fault sintetis di-rollback |
| Company/konteks palsu, DRAFT lama tanpa marker, runtime default | Selesai diuji | Ditolak tanpa perubahan database |
| Input tambahan harga/aktor/waktu/versi line/total | Selesai diuji | Schema strict menolak |
| Binding evaluator manual ke lifecycle Sales dan provider nyata | Tertahan kontrak | Lima kelompok keputusan K-PRC-02 belum diputuskan |
| Endpoint/UI harga manual, approval bawah minimum, diskon dan transaksi final | Belum dimulai pada irisan ini | Tidak diaktifkan oleh pembaca ini |
| Transisi non-DRAFT melalui lifecycle nyata, browser harga manual, pemulihan alur harga manual | Belum teruji | Belum ada endpoint/lifecycle yang diaktifkan; bukan klaim penerimaan |

Runner baru: `node tools/local-review/verify-sales-line-read.mjs` dari root checkout. Memerlukan runtime Node dan image PostgreSQL lokal yang sudah tersedia, Docker desktop-linux serta kapasitas yang lolos guard. Runner menolak target eksternal, membuat database sintetis loopback baru, memeriksa ownership sebelum migration, memakai image existing tanpa pull, menjalankan satu berkas tes secara berurutan, lalu menghentikan container miliknya. Volume/bukti dipertahankan. Tidak memakai database UAT atau akun/grant usaha.

Bukti utama: `.local/local024-native/20261015005409198_c1be58/tests.json` (**16 passed, 0 failed**), `sales-line-read-proof.json` (**16 catatan: 15 kasus database dengan perbandingan seluruh 87 tabel, satu kasus syntax murni**) dan `runner.json` (**PASS, stopped=true**). Perbandingan mencakup isi, bukan hanya jumlah baris. Data setup writer dibuat sebelum baseline pembacaan. Lint tiga berkas baru, TypeScript API `--noEmit`, dan format tiga berkas lulus. Tidak ada perubahan UI/HTTP sehingga kampanye browser LOCAL024 yang sudah sah tidak diulang.

Percobaan awal `.local/local024-native/20261015005230688_bbd979/` dipertahankan: 13 lulus/3 gagal karena fixture mencoba revoke sesi tidak lengkap, mutasi audit append-only, dan transisi status yang diblokir guard Sales. Fixture dikoreksi tanpa mengubah constraint/trigger: revoke sah, legacy DRAFT existing, dan edit melalui writer canonical. Berkas tes baru diuji ulang; tidak mengulang kampanye modul lama. Transisi status final tetap dicatat belum teruji.

## Integritas dan peninjauan

Seluruh **30 berkas terlindungi** (22 precision/closure dan 8 WIP lama) tetap cocok SHA-256 dengan `.local/LOCAL023025_BINDING_BEFORE_2026-10-15.json`. Head tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, staging kosong. Tidak ada commit/push, merge, deploy, migrasi baru atau perubahan UAT pada irisan ini. Runner canonical terlindungi hanya dibaca; adapter membuat salinan sementara dengan pilihan berkas tes dan marker bukti berbeda, guard tetap identik, lalu menghapus hanya salinan miliknya.

Tiga berkas implementasi baru: `apps/api/src/modules/sales/sales-draft-line-read.service.ts`, `apps/api/test/security/sales-draft-line-read.postgres.integration.test.ts`, `tools/local-review/verify-sales-line-read.mjs`. Laporan ini dan ringkasan JSON mendampinginya merupakan bukti tambahan, terpisah dari 30 berkas sebelumnya.

Untuk review klien tampilan, gunakan panduan LOCAL024 existing di `09-runbooks/REVIEW_LOCAL024_SELESAI_2026-10-15.md` dan galeri lokal `.local/review-local024-acceptance.html`; irisan pembaca ini belum menambah tampilan. Tidak ada akses eksternal/tunnel atau layanan demo yang dibiarkan berjalan.

## Batas yang memerlukan review kontrak

[K-PRC-02](../../00-governance/PRICING_MANUAL_AUTHORITY_OWNER_DECISION_2026-10-11.md), bagian “Technical delta pending owner contract review”, menyatakan: **“Affected live paths remain closed rather than choosing them”**. Karena itu implementasi provider/adapter hidup belum dilanjutkan. Ini persyaratan eksplisit sumber owner, bukan permintaan ulang terhadap aturan harga manual yang sudah disetujui.

Usulan pilihan terbatas dan dampaknya tersedia pada `.local/USULAN_KONTRAK_BINDING_SALES_MANUAL_2026-10-15.md`. Tidak mengusulkan nilai harga/limit nyata atau siapa pemberi persetujuan. Setelah kontrak diputuskan, tahap berikut ialah provider konfigurasi/reason yang terkunci, binding versi yang disepakati, kalkulasi diskon canonical, lalu adapter F0-B existing dengan checker independen dan pengujian alur nyata.
