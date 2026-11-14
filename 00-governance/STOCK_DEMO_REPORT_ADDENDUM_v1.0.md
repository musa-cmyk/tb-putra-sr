# Addendum laporan kuantitas stok DEMO v1.0

Status: **ACTIVE / OWNER APPROVED**, 14 Oktober 2026. Basis `be50514bf18701786604cf2b8d2b80cbd54abcb7`. Keputusan `DEC-RPT-STK-DEMO-001`: owner menerima delta additive, guard database untuk dua kode eksplisit, implementasi lokal dan 19 pengujian bergantian. Bukti melalui parent `01a120d9-c36a-7346-890f-47d074c9f0f1`: pertanyaan `Sentinel_d356efa0f4c48191897ca85b40bea72c`, jawaban owner `Sentinel_511d8f09d8bc81919d0118bc8c1dee66`, **oke setuju**. Policy sebelumnya: `Sentinel_68153de93c9481918a02e1497ed19862` / `Sentinel_72a0c4dac5e881918bf6db4d0eea122e`.

## Cakupan dan otoritas

PRD-RPT-001/004/005, BR-12.01/02/06/07/08/09/10/11, INV-01, CTL-06/08/09/10, API-AC-12/13, RPT-01, AC-GEN-016..024 dan AC-GATE-10 tetap berlaku. Delta ini menambahkan definisi stok quantity-only; tidak mengubah sumber canonical atau perilaku laporan impor `MIGRATION_DEMO_PRODUCT_SKU_V1`. Izin hanya pembangunan/pengujian lokal terisolasi. Tidak push, merge, deploy, jaringan/OS, instalasi, grant/akun/data usaha nyata atau mutasi UAT.

`INVENTORY_STOCK_QUANTITY_V1`, definition/metric version 1, CSV UTF-8 privat DEMO_INTERNAL. Maksimal 100 record DATA ditambah header dan satu METADATA; seluruh bytes termasuk metadata <=1.048.576. Tolak pelampauan, tanpa truncate. Simpan source snapshot/job/file/receipt/evidence sampai review; tidak purge otomatis. Nilai retensi usaha nyata tidak ditetapkan. Runtime default unavailable; positif hanya NODE_ENV=test, run/database/loopback dan private namespace milik launcher yang tepat, terpisah dari database/bukti retained.

## Sumber, snapshot dan authority

Grain saldo existing `(sku_id,stock_location_id)`, join/active/undeleted/filter/order INV-01. Filter hanya q (trim 1..160), branch_id/warehouse_id/location_id/sku_id UUID, include_zero=false, anomaly_only=false. Company dari context. Tidak menerima cursor/page_size/as_of/company/path/output/policy/scan dari client. Tidak menciptakan zero rows yang tidak ada. IN_TRANSIT tetap lokasi tersendiri. Ambil 101 kandidat terotorisasi untuk sentinel, tolak bila >100.

Capture dalam satu transaksi repeatable-read, persist ordered rows/scope/filter/provenance/metric/timestamps/CSV/hash dalam `report_jobs.source_snapshot_json` immutable bersama job/audit/outbox/idempotensi. Worker/restart memakai snapshot persisten, tidak query saldo hidup. `data_as_of` timestamp snapshot database UTC; `date_basis=posting` menunjukkan projection posted dan keadaan reservasi yang terlihat pada snapshot yang sama, bukan saldo historical occurred_at. `generated_at` dipersist sekali sebelum CSV frozen, berbeda fungsi dari waktu sumber. Replay mempertahankan bytes/hash/timestamps/snapshot/receipt. Key/body berbeda 409; actor lain tidak mewarisi hasil. Transaksi serialization dapat diulang terbatas dengan key sama sebelum receipt committed.

`report.read`, `report.generate`, `attachment.read` dan `inventory.balance.read` tetap terpisah. Company positif, identity/session/epoch/assignment aktif dan DENY existing wajib. Capture/worker/replay/status/download memeriksa source lokasi melalui resolver existing; seluruh set lokasi dalam snapshot harus masih sah. Job/output DEMO stok dibatasi pembuatnya. Tidak mereduksi parent menjadi COMPANY untuk mengabaikan DENY gudang; tidak memperluas snapshot ketika akses bertambah. Empty snapshot tetap memerlukan context/filter scope sah. File ditolak seluruhnya bila scope menyempit. Izin ledger drill-down terpisah.

## API, output, SQL dan file

CTL existing dimiliki satu dispatcher, memilih provider dari dua kode eksplisit. Schema input/output menambahkan alternatif stok tanpa mengubah alternatif impor/status/envelope. Report QUEUED -> RUNNING -> COMPLETED/FAILED; tidak ada generic CRUD state baru. Source stok tidak dimutasi; hanya job/snapshot/attachment receipt/audit/outbox/idempotensi terkait laporan berubah. Fault snapshot/audit/outbox/receipt rollback atomik; output/scan/tamper gagal tidak usable/COMPLETED.

Satu migrasi guard additive mengizinkan tepat kode impor dan stok ini, menjaga immutable/OCC/terminal/company/hash/size/owning report_job/scan CLEAN constraints. Reuse kolom 000033, tidak mengedit migrasi published, tidak membuat tabel snapshot atau permission/grant baru. Migrasi hanya target disposable baru. File private write-once, scan nyata ClamAV existing dengan receipt hash/size/MIME/provider/engine/definition terikat dan age yang sah. Unavailable/stale/rejected/timeout menolak. Download fresh authority/no-store/hash/capability <=5 menit mengikuti CTL-06 existing. Tidak client CLEAN, path/token/storage key dalam CSV, automatic share atau public web root.

Header frozen:

```text
record_type,report_code,metric_version,date_basis,data_as_of,generated_at,requested_by,branch_scope,filters_json,freshness_status,row_count,sku_id,sku,product_code,product_name,base_unit_code,stock_location_id,location_code,location_type,branch_code,warehouse_code,on_hand,reserved,available,negative_stock_anomaly
```

Satu METADATA termasuk zero DATA. `freshness_status=SNAPSHOT` selalu menggambarkan file frozen. requested_by hanya identifier actor. Metadata scope/filter hanya normalisasi yang sah. Quantity decimal exact skala 4, available=on_hand-reserved; anomaly sah tidak diperbaiki. CSV quoting koma/kutip/newline dan formula prevention hanya teks tak tepercaya; decimal negatif terverifikasi tetap angka. Tidak cost/price/PII/secret/lineage key CSV atau grand total lintas UOM. Lineage source internal disimpan untuk rekonsiliasi projection/ledger/reservasi tanpa menghapus reversal history.

## Penerimaan

Persetujuan publikasi terpisah 14 Oktober 2026: owner menyetujui commit/push source, tes dan dokumentasi tahap stok ke `musa-cmyk/tb-putra-sr`, branch `feat/pricing-foundation`, CI existing serta perbaikan kecil terkait sampai hijau. Pertanyaan `Sentinel_01267dacb47c8191993a3c8bd54ca93f`, jawaban `Sentinel_17afb0cdf69081918a07a59085a9d6e6`: **oke setuju**, melalui parent yang sama. Ini memperluas hanya kategori publikasi tahap stok; larangan merge main, deploy, issue close, UAT/grant usaha dan scope lain tetap. Izin sebelumnya tidak dipakai ulang.

RPT-STK-AC-001..019 pada rancangan lokal menjadi checklist irisan ini: default/config; permission; session/tenant/DENY; set lokasi; revocation; filter; ordered snapshot lintas halaman; concurrent source; restart; exact decimal; zero/anomaly/transit; idempotency/concurrency; rollback; metadata; privacy/formula; real scan/hash/parent; caps; browser sampai bytes; recovery DB+files. Semua wajib mempunyai PASS/FAIL/NOT RUN dan oracle independen; suite fondasi/impor/UX bukan pengganti. 19 kasus belum lulus hanya karena kontrak ini disimpan. Tidak menerima semua modul laporan/stok atau mengubah rubrik tanpa bukti dan pemetaan penerimaan.
