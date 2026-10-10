# Batch 1A.2 ? Customer Contacts, Addresses & Lifecycle

Tanggal: 2026-10-10. Status: **PARTIAL**. Implementasi lokal; tidak dipublikasikan.

## A. Status dan kontrak

PRD-ADM-001/002/003, BR-02.01/02/03, BR-13.03, Database MASTER profile,
API Lock section 5, workflow Master Data, MST-02 dan AC-MST-02-01..06.
K-CUS-01..05 dipertahankan. Tidak ada perubahan dokumen LOCKED.
Kontak/alamat list/detail/create/PATCH selesai. Jalur deaktivasi dikendalikan,
berpermission tersendiri dan fail-closed; belum ada aktivasi deaktivasi yang sah.
Finance, merge, import, Sales/POS dan Batch 1A.3 tetap di luar implementasi ini.

## B. Baseline dan preservasi

Branch feat/customer-master-1a2 dibuat dari origin/main yang di-fetch --no-tags.
HEAD/base 1a3e222e83a015fc69520582b8345914daa38a43 cocok dengan owner;
merge PR12 dan PR14/hotfix config/security sebelum test:postgres tersedia.
Working tree awal bersih; source 1A.1 tidak dibangun ulang dari nol.
Stash 2074f7feed1232d9838ceccd1f513037e68db8f6 dan semua tag lama dipertahankan.
Branch pilot AI Factory tidak diubah. Tidak ada staging, commit, push, PR atau merge.

## C. Migration

000025_customer_contacts_addresses.sql adalah satu migration forward-only.
000001?000024 tidak diubah. customer_contacts/customer_addresses memakai UUID,
company-safe composite FK ke Customer/users, MASTER metadata, version_no,
ON DELETE RESTRICT, immutable id/company/parent/created lineage dan no-hard-delete trigger.
Partial unique indexes membatasi satu primary aktif per Customer dan satu default
aktif per Customer/address_type. BILLING dan DELIVERY dapat coexist; zero primary/default sah.
Koordinat numeric(10,7), batas lintang/bujur, API decimal string. Tidak ada geocoding.
Catalog menambah delapan permission child dan dua deactivate customer/type.
Tidak ada grant, role, reason, customer, address, contact atau business seed.
Migration diuji embedded via schema baru; **PostgreSQL17 native belum dijalankan**.
Migration tidak diterapkan pada database UAT aktif.

## D. API dan permission

| Route | Method | Permission |
|---|---|---|
| /api/v1/customer-contacts | GET / POST | master.customer_contact.read / create |
| /api/v1/customer-contacts/{id} | GET / PATCH | master.customer_contact.read / update |
| /api/v1/customer-addresses | GET / POST | master.customer_address.read / create |
| /api/v1/customer-addresses/{id} | GET / PATCH | master.customer_address.read / update |
| /api/v1/customers/{customerId}/contacts | GET / POST | master.customer_contact.read / create |
| /api/v1/customers/{customerId}/addresses | GET / POST | master.customer_address.read / create |
| /api/v1/customers/{id}/deactivate | POST | master.customer.deactivate |
| /api/v1/customer-types/{id}/deactivate | POST | master.customer_type.deactivate |
| /api/v1/customer-contacts/{id}/deactivate | POST | master.customer_contact.deactivate |
| /api/v1/customer-addresses/{id}/deactivate | POST | master.customer_address.deactivate |

Child endpoints juga memerlukan master.customer.read. Root list dapat difilter
customer_id; nested create memakai parent route, tanpa body customer_id.
PATCH menolak parent/company/active dan memerlukan If-Match; expected_version
bila diberikan harus cocok. POST create/command dan PATCH memerlukan idempotency.
Detail dan command mengembalikan ETag. Cursor terikat company/kind/filter/parent.
OpenAPI/client generated diperbarui kanonis; semua path/schema API lama terbukti
identik secara semantik dengan HEAD. Alias root/nested memakai service/command yang sama.

## E. UI

/master/customers/{customerId} mempertahankan Profil dan menambah panel Kontak/Alamat.
Nama/jabatan/telepon/email/primary, type/label/address/province/city/postal code,
koordinat/default, status/version dan form permission-gated tersedia.
BILLING/DELIVERY memakai translation keys Indonesia/English; responsive cards,
loading/empty/error/forbidden/session/version/state conflict dan explicit reload.
Query key memuat session/context/permission/parent; form di-remount pada scope change.
Tidak ada tombol deaktivasi yang mengesankan workflow sudah tersedia.
LOCAL_UAT_CUSTOMER_REVIEWER tetap tepat dua permission lama; panel yang tidak boleh
dibaca tidak fetch data maupun menampilkan mutation. Finance tetap dependency notice.

## F. Lifecycle selesai versus deferred

| Entitas | Selesai | Jalur belum dapat berhasil |
|---|---|---|
| Customer Type | explicit command, permission/OCC/reason guards, active Customer reference check | reason applicability belum dikunci |
| Customer | explicit command, permission/OCC/reason guards, active contacts/addresses protection | reason applicability dan downstream Sales/Finance references |
| Contact / Address | explicit command, permission/OCC/reason guards, immutable parent | reason applicability dan downstream transaction/Delivery references |

Reason wajib dan diperiksa company/active/deleted state dengan lock. requires_note
wajib dipenuhi; requires_attachment fail-closed karena canonical attachment
verification belum tersedia. Tidak memakai arbitrary reason dari modul lain
untuk melakukan deaktivasi. Semua request valid tetap DEPENDENCY_UNAVAILABLE;
referensi aktif yang sudah tersedia memberi STATE_CONFLICT. Tidak ada lifecycle
write/evidence/idempotency completion parsial. Tidak ada PATCH status, hard delete,
reactivation atau rewrite history. Tidak mengklaim deaktivasi berhasil.

## G. Security, concurrency dan evidence

Existing CustomerMasterService/AccessPolicy/Idempotency/Audit/Outbox digunakan.
Current session/security epoch, permission, company ALLOW dan selected-context DENY
revalidated dalam transaction sebelum read/replay. Parent company-safe dan
berpermission diperiksa; child writes lock parent sebelum child OCC/write.
Primary/default kedua ditolak STATE_CONFLICT; petugas mengubah record lama dengan
OCC dahulu. Tidak ada silent demotion/overwrite record lain. PostgreSQL unique
indexes menjadi pengaman terakhir. Database melarang immutable-parent attack.
Perubahan child + safe audit + outbox + idempotency satu transaksi; injected
failure membuktikan rollback pada engine embedded. Audit/outbox hanya safe metadata
id/version/active/changed_fields, tanpa nama/telepon/email/alamat/koordinat mentah.
Idempotency request hash memakai HMAC existing; response dibaca hanya setelah
authorization. Identity/tax masking 1A.1 tetap berlaku, tidak ada field kredit baru.
F0-B/F1-A/F2-A/Purchasing posting boundaries tidak diubah; tidak ada mutasi ledger/balance.

## H. Evidence pengujian

| Pemeriksaan final | PASS | FAIL | SKIPPED / NOT RUN |
|---|---:|---:|---|
| Targeted Vitest, 14 suites | 213 | 0 | 4 concurrency embedded SKIPPED |
| Chromium production-build E2E Customer 1A.1/1A.2 | 14 | 0 | 0 |
| Responsive + axe, 360/390/820/1280 | tercakup E2E | 0 | Linux NOT RUN |
| API/Operations/database/client typecheck + dependencies | 16 tasks | 0 | ? |
| API/Operations build + dependencies | 9 tasks | 0 | ? |
| Changed-files ESLint | PASS | 0 | generated client excluded sesuai config |
| Changed-files Prettier / git diff --check / secret inspection | PASS | 0 | SQL diperiksa tanpa formatter yang tidak didukung |
| OpenAPI lint + generated freshness | PASS | 0 | ? |
| PostgreSQL17 native Customer 1A.1 + 1A.2 | 0 | 0 | NOT RUN: Docker engine unavailable |

Jumlah final Vitest tidak menjumlahkan ulang kampanye awal. Suite: customer UI15,
purchasing UI35, customer contract3, purchasing contract9, migration14, customer HTTP17,
purchasing HTTP21, children transactions14 (+4skip), basic customer transactions12,
product/SKU12, reference master7, child schema15, basic customer schema15, purchasing quantity24.
18 cases native 1A.2 ditulis dan disambungkan ke test:postgres, termasuk four concurrency
cases. Embedded tidak diklaim sebagai PostgreSQL17 row-lock/concurrency evidence.
CI hotfix readiness config/security dipakai melalui build dependencies; Actions tidak diubah.

Ignored local evidence .local/customer-master-1a2/: tested-source.json SHA-256 manifest,
source-integrity.json, regression-final.json/log, lint-final.log, typecheck-final.log,
build-final.log, openapi-lint-final.log, generation-final.log, playwright-production.json/log,
browser-artifacts-final/* screenshots. Tidak ada credentials/env dalam evidence.
Kegagalan awal tetap dipreservasi: regression-initial (154P/2F; race assertion menunggu
pending disabled, diperbaiki menunggu explicit recovery control), lint/typecheck awal,
Playwright startup cwd failure. Sembilan tes browser awal pada dev source lulus;
hasil final adalah 14 eksekusi production-build di port tes terpisah, satu worker/no retry.

## I. Acceptance matrix

| ID | Sub-scope 1A.2 | Hasil dan batas |
|---|---|---|
| AC-MST-02-01 | profile/contact/address/default/masked | PASS sub-scope; Finance belum tersedia |
| AC-MST-02-02 | scoped read/write, child+parent permission, DENY, revoked session | PASS embedded/HTTP/UI; native NOT RUN |
| AC-MST-02-03 | save contact/address, zero-or-one defaults, commercial isolation | PASS sub-scope; native concurrency/credit deferred |
| AC-MST-02-04 | invalid fields/type/coordinates, immutable parent, second default | PASS embedded/HTTP/schema; Finance/export deferred |
| AC-MST-02-05 | OCC/idempotency/rollback/reference-protected lifecycle | PASS sequential; native race NOT RUN; successful deactivation/merge deferred |
| AC-MST-02-06 | labeled forms/cards, masked profile, overflow/axe across four widths | PASS browser sub-scope; no tab widget introduced |

Seluruh AC-MST-02 tidak ditandai complete; Finance/merge/import/lifecycle masih dependency.

## J. CONFIG/TBD dan blocker

1. Docker engine lokal tidak tersedia. Tidak dinyalakan karena dapat menghidupkan UAT.
   PostgreSQL17 disposable/native concurrency/upgrade verification harus menyusul.
2. Tentukan canonical Customer deactivate reason applicability (module/operation binding),
   canonical authorized configuration path, serta reference protection port untuk active
   Sales/Finance/Delivery transaction/policy. Tidak boleh mengartikan tabel yang belum ada
   sebagai tidak ada dependensi. Attachment-required path menunggu verification port.
3. Finance credit/exposure/receivable/deposit, duplicate-review/merge/import tetap deferred
   sesuai keputusan sebelumnya; tidak dibuat defaults atau saldo palsu.

## K. Langkah minimum berikutnya

Review WIP ini; setelah PostgreSQL17 tersedia, jalankan Customer native suites pada
DB disposable yang lolos identity guard. Jangan apply 000025/UAT roles, rebuild Docker UAT,
commit/push/PR sebelum otorisasi terpisah. Selanjutnya review reason/reference prerequisites
sebelum membuka successful deactivate. Tidak memulai Batch 1A.3.

## Daftar source WIP

- apps/api/src/modules/customer-master/customer-children.controller.ts
- apps/api/src/modules/customer-master/customer.controller.ts
- apps/api/src/modules/customer-master/customer.module.ts
- apps/api/src/modules/customer-master/customer.schemas.ts
- apps/api/src/modules/customer-master/customer.service.ts
- apps/api/test/contract/customer-master.http.integration.test.ts
- apps/api/test/helpers/customer-children.cases.ts
- apps/api/test/helpers/customer-postgres.ts
- apps/api/test/security/customer-children.integration.test.ts
- apps/api/test/security/customer-children.postgres.integration.test.ts
- apps/api/test/unit/customer-children.test.ts
- apps/operations-web/app/master/customers/customer-children-panel.tsx
- apps/operations-web/app/master/customers/customer-context.tsx
- apps/operations-web/app/master/customers/customer-i18n.ts
- apps/operations-web/app/master/customers/customer-workspace.tsx
- apps/operations-web/test/customer-master-ui.test.tsx
- e2e/customer-master-ui.spec.ts
- package.json
- packages/api-client/src/generated.ts
- packages/api-contract/openapi/v1/openapi.yaml
- packages/api-contract/test/customer-master-contract.test.ts
- packages/database/migrations/000025_customer_contacts_addresses.sql
- packages/database/src/customer-types.ts
- packages/database/test/migrations.test.ts

Evidence ini adalah satu file tambahan. next-env.d.ts hasil build dipulihkan ke HEAD; artifact/log/screenshot tetap ignored.

## Penutupan runner dan status Git

Final Chromium report: 14 expected, zero unexpected/flaky/skipped, exit 0.
Windows cleanup tertahan setelah assertion terakhir; hanya PID server Next.js tes
port3012 yang identitas/command-nya diverifikasi dihentikan. Tidak ada retry tes,
assertion yang dihapus, atau server pengguna/UAT yang dihentikan. Cleanup awal
Stop-Process menghasilkan NullReferenceException; verifikasi lanjutan mencatat
server benar-benar exited sebelum runner menyelesaikan report. Durasi total
6menit termasuk cleanup ini, bukan durasi navigasi/aplikasi.

```text
 M apps/api/src/modules/customer-master/customer.controller.ts
 M apps/api/src/modules/customer-master/customer.module.ts
 M apps/api/src/modules/customer-master/customer.schemas.ts
 M apps/api/src/modules/customer-master/customer.service.ts
 M apps/api/test/contract/customer-master.http.integration.test.ts
 M apps/api/test/helpers/customer-postgres.ts
 M apps/operations-web/app/master/customers/customer-i18n.ts
 M apps/operations-web/app/master/customers/customer-workspace.tsx
 M apps/operations-web/test/customer-master-ui.test.tsx
 M e2e/customer-master-ui.spec.ts
 M package.json
 M packages/api-client/src/generated.ts
 M packages/api-contract/openapi/v1/openapi.yaml
 M packages/api-contract/test/customer-master-contract.test.ts
 M packages/database/src/customer-types.ts
 M packages/database/test/migrations.test.ts
?? apps/api/src/modules/customer-master/customer-children.controller.ts
?? apps/api/test/helpers/customer-children.cases.ts
?? apps/api/test/security/customer-children.integration.test.ts
?? apps/api/test/security/customer-children.postgres.integration.test.ts
?? apps/api/test/unit/customer-children.test.ts
?? apps/operations-web/app/master/customers/customer-children-panel.tsx
?? apps/operations-web/app/master/customers/customer-context.tsx
?? evidence/customer-master/1a2-implementation.md
?? packages/database/migrations/000025_customer_contacts_addresses.sql
```
