# Addendum teknis DEMO Product/SKU v1.0

Status: additive terhadap MCA-v1.0/Lock API/Database, lingkup DEMO lokal disetujui owner 13 Oktober 2026 melalui induk `01a120d9-c36a-7346-890f-47d074c9f0f1`; bukti persetujuan tersimpan pada `.local/PERSETUJUAN_OWNER_PAKET_DEMO_FILE_IMPORT_2026-10-13.json` dan delegasi lanjut bersyarat `Sentinel_44317013680c819197b7bc299e2a6c28`. Ini tidak menetapkan config/retensi usaha, grant nyata, legacy/UAT/cutover, hosting atau izin deploy.

## Lingkup dan acceptance

MIG-API-001..012 dan CTL-04..06/08..10 dikonkretkan untuk satu irisan source `DEMO`, export/schema/mapping/transform versi 1, Product/SKU create-only. AC relevan: MIG-AC-002/003/004/005/006/007/008/009/014/015/020. Format lain, source legacy, barcode, non-base conversion, harga, stok, customer, transaksi, opening dan cutover tidak diaktifkan. Penerimaan hanya setelah bukti HTTP/browser, negative, atomic rollback, replay/concurrency dan recovery DB+files; build/unit/scanner probe saja tidak cukup.

## File dan mapping

- Input JSON UTF-8 tanpa BOM, application/json, maksimal 1.048.576 byte, maksimal 100 baris gabungan products+skus, satu sumber aktif per batch. Classification `DEMO_INTERNAL`. Original/receipt/report/evidence dipertahankan sampai review, tanpa purge otomatis.
- Envelope: `schema_version:1`, `source_system:"DEMO"`, `source_version:"1"`, `products:[]`, `skus:[]`; minimal satu baris. Semua object strict, duplicate JSON key/row key, nested structure tak dikenal, invalid UTF-8, prototype key dan field perusahaan/target/approval/scan client ditolak.
- Product: `source_record_id`, `code`, `name`, `category_id`, optional `brand_id`, `alias`, `description`, mengikuti ProductCreateRequest canonical. SKU: `source_record_id`, `product_source_record_id`, `sku`, `base_unit_id`. SKU canonical memakai field `sku`, bukan field name baru. Flags/default dan automatic base sku-unit revision mengikuti domain yang sudah berlaku.
- Source record key wajib prefix DEMO, case-sensitive; kode/nama memakai normalisasi domain. Refs category/brand/unit harus active, undeleted, same-company. Source product untuk SKU wajib ada dan valid. Profile tetap `DEMO_PRODUCT_SKU_JSON_v1`; tidak menerima arbitrary transform atau auto-merge/update.
- Provenance: company/batch/file, source/version/entity/key, JSON pointer row_ref, hash raw row JSON sebelum normalisasi, immutable original file SHA, mapping/transform version, validation/issues, approved snapshot dan canonical target/external identifier. Hash raw row adalah SHA-256 representasi JSON row asli sebelum normalisasi; byte file asli disimpan terpisah.
- Identitas eksternal aktif unik `(company_id,source_system,entity_type,source_record_id)`. Replay hanya menggunakan target yang sama dengan payload/domain attributes yang tetap cocok. Konflik identitas/kode atau drift target menjadi error/manual; tidak membuat survivor kedua.

## Intake, scan dan download

- CTL-04 membuat intent yang terikat batch/report parent, company, actor, filename/MIME/size/hash, expiry dan version. Key ditentukan server. URL/instruksi transport lokal berumur pendek; capability internal fixture tidak menjadi credential/grant usaha.
- Transport additive `PUT /api/v1/attachments/{fileId}/upload` menerima octet-stream sebagai bytes, bukan JSON parser. Session/CSRF/permission/parent tetap diperiksa; size/hash diperiksa. Tidak menerima filesystem path, owning company, accepted atau CLEAN dari client.
- CTL-05 hanya menciptakan attachment setelah bytes actual cocok, MIME terdeteksi, scan nyata CLEAN, signature terverifikasi dan date definition <=24 jam pada waktu scan. Receipt persisten terikat hash/size/MIME/provider/engine/definition/time. Unavailable/stale/timeout/skipped/temuan menolak parse; file tamper tidak diganti otomatis.
- Original object disimpan di namespace privat fixture, tidak public web root. File service write-once; read ulang memeriksa hash. Download CTL-06 mengecek fresh authority dan owning parent, lalu menggunakan instruksi/capability <=5 menit; tidak memberikan akses filesystem atau object lintas company. Report output memiliki owning report_job dan source batch.
- ClamAV 1.5.4 pinned official digest/definition volume, one-shot, source mount read-only, tanpa jaringan untuk scan. Update resmi terpisah, validasi tetap aktif. Tidak mengubah antivirus host/OS/firewall, mengunggah bytes keluar atau menjalankan daemon reload bersamaan dengan scan/build.

## State dan authority

State memakai MCA: DRAFT, FILE_UPLOADED, MAPPED, VALIDATING, VALIDATED, NEEDS_REVIEW, APPROVED, COMMITTING, COMMITTED, RECONCILING, RECONCILED; FAILED/CANCELLED/SUPERSEDED untuk exception. Transisi melalui command dan expected_version, bukan PATCH.

Permission MCA dan attachment/report diperiksa server; context COMPANY positif diperlukan, DENY tetap berlaku. Session/actor/role expiry dan scope diperiksa lagi pada worker, action, commit dan download. Maker/checker fixture berbeda, tanpa grant/account/policy usaha nyata. Config runtime default unavailable dan hanya dapat aktif pada disposable DEMO yang dibuktikan launcher; tidak menargetkan UAT atau source env usaha.

Adapter approval `migration_batch`, module `migration`, action `migration.batch.approve`, proposal schema 1, mandatory subject version dan checker independen. Payload frozen mencakup file hash, mapping/transform, normalized row/dependency snapshot, batch version dan maker. Kebijakan fixture harus eksplisit dan mempunyai role checker yang sah; tidak memakai default permisif. Tidak mendaftarkan `staleSubjectOutcomes`: exception PUB-APR-009 tetap khusus public_site. Adapter approve hanya menandai batch APPROVED, belum menulis canonical.

File/mapping changes sebelum commit membuat versi baru dan membatalkan approval batch. Pending approval harus ditutup melalui action generik yang sah sebelum versi subject diubah; tidak membuat request stale yang tak bisa ditutup. Approval final lama tetap immutable. Committed evidence tidak dihapus atau diedit. CSV/definition/profile unsupported tetap ditolak.

## Transaksi, job dan report

Validate menghasilkan job receipt async dan preview immutable; hanya row valid bisa diajukan review. Commit <=100 row sebagai satu chunk atomic. Port ProductSkuService menerima transaksi caller, memakai canonical rules, audit/outbox dan domain idempotency existing. Canonical product/sku/base-unit, external ID, staging result, batch state, audit/outbox dan command receipt berada pada transaksi yang sama; fault/duplicate/reference drift tidak meninggalkan hasil parsial.

Reconcile memeriksa source counts, external identity, target ID/attributes/base-unit terhadap snapshot approved; tidak sekadar menghitung tabel. Hasil/evidence immutable. Tidak ada metrik uang/stok dalam report pertama.

Report code `MIGRATION_DEMO_PRODUCT_SKU_V1`, CSV UTF-8 <=1 MiB, asynchronous report_job, parameter whitelist company implicit, batch/version/definition/as_of. Output berisi row_ref/entity/source key/result/issues/target yang diizinkan, bukan raw payload, PII, costs, session, token, internal path atau cross-company data. CSV quoting dan formula prevention wajib. Completion hanya untuk definisi/parent/scan yang sah; registry report lain tetap closed bila tidak dikonfigurasi.

## SQL dan verifikasi

Delta DDL mengimplementasikan `migration_batches/files/mappings/rows/external_identifiers` dari MCA, intake/scan/parent evidence dan report lifecycle yang diperlukan. Company-safe FK/unique indexes, raw/file/profile immutable, target same-company, OCC/state guards dan larangan hard-delete evidence ditegakkan. `cutover_runs` tidak dibuat/diaktifkan pada irisan ini. Migration hanya dijalankan pada disposable sintetis; tidak menerapkan perubahan ke UAT.

Resource baseline keseluruhan dari `.local/clamav-demo/20261013T053710Z/preflight.json`: C 23.016.873.984 byte free, D 19.466.752.000 byte free. Tambahan kumulatif C <=5 GiB/D <=6 GiB, reserve C >=12/D >=10 GiB, host RAM >=6 GiB sebelum tahap berat; satu run berat berurutan. Tidak mengatur ulang budget per perintah, menghapus bukti/cache/backup atau mengandalkan shrink VHD. Kuota paket dan saldo kredit dilaporkan terpisah.

OpenAPI/client/UI/migration/service/test harus sesuai delta ini. Bukti harus membedakan fixture logic, real scanner, real PostgreSQL/HTTP/browser dan belum teruji. Recovery mencakup DB, original/report files, hash/receipt dan external mapping pada tujuan terpisah; source retained tetap unchanged. Commit/push hanya lingkup yang hijau, lalu CI SHA sama harus hijau sebelum irisan selanjutnya.
