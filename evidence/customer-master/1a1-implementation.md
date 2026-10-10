# Batch 1A.1 — Customer Type dan Customer Master dasar

Tanggal: 2026-10-09. Status: implementasi lokal dan verifikasi terarah PASS; belum dipublikasikan.

## A. Kontrak, scope dan hasil implementasi

Otoritas: prompt owner Batch 1A.1/K-CUS-01..05, AGENTS.md, AI_CONTEXT.md,
INDEX.md, active LOCKED amendments, PRD-ADM-001..006/PRD-SAL-003,
BR-02.01..08/12, Lock Database/API, workflow Master Data, wireframe MST-02,
dan AC-MST-02-01..06. Dokumen LOCKED tidak diubah.

Slice ini membangun dua canonical master company-scoped, Customer Type
list/detail/create/update code/name dan Customer list/search/filter/cursor/detail/
create/partial update profil dasar. UUID internal immutable; customer_no diisi
petugas, maksimal 48 karakter, unik per company, tanpa generator/prefix baru.

K-CUS-01: normalisasi nama/alias/telepon/email/tax menemukan kandidat deterministik.
Nomor sama ditolak sebagai DUPLICATE_BUSINESS_KEY. Kandidat lain menghasilkan
STATE_CONFLICT/CUSTOMER_DUPLICATE_REVIEW_REQUIRED, tanpa raw kandidat, skor,
auto-merge, atau override. Shared phone/email adalah kandidat, bukan bukti identitas.
Klasifikasi kuat/lemah dan petugas/workflow verifikasi belum ditentukan, sehingga
jalur kandidat tetap fail-closed sesuai otorisasi owner.

K-CUS-02: identitas dan tax dienkripsi melalui encryptSecret canonical. Serializer
mengembalikan hanya MASKED/null untuk keduanya. K-CUS-03: permission granular,
company ALLOW dan explicit DENY ditegakkan; branch-only tidak diperluas menjadi
company authority. K-CUS-04 BILLING/DELIVERY disimpan sebagai keputusan batch
lanjutan, tanpa tabel/endpoint alamat pada slice ini. K-CUS-05 diterapkan tanpa
menggunakan numbering Purchasing.

Non-scope: contacts, addresses, deactivation workflow, merge, import/export,
credit approval/activation, receivable/deposit/exposure ledger, Sales/POS,
payment/cash, Pricing/Tax Engine, Delivery, public portal. Tidak ada nominal
Finance palsu, credit grant otomatis, production Customer/Type seed, atau
approval engine kedua.

## B. Git baseline dan preservasi

- Branch: feat/customer-master-1a1, dibuat dari origin/main yang diverifikasi.
- Base/HEAD: d0070d5943d4b1c6390509593da1c21f0c8ecae6.
- Checkout sebelumnya: checkpoint/p06-p07-20261009, f47206b1dffb67e9f6333c94c3fb898e19ff4d25, bersih sebelum branch baru.
- Main remote diverifikasi dengan ls-remote dan fetch --no-tags; tidak ada reset/rebase/clean.
- Stash awal tetap 2074f7feed1232d9838ceccd1f513037e68db8f6; tidak diaplikasikan, diubah, atau dihapus.
- Tag f0-a-v1/f0-b-v1/f1-a-v1/f2-a-v1/spec-gate0-v1 dipertahankan.
- Seluruh perubahan Batch 1A.1 belum di-stage/commit. Tidak ada push/PR/merge/deploy.

## C. Inventaris file

| File | Fungsi |
|---|---|
| packages/database/migrations/000024_customer_master_basic.sql | Schema additive, FK/index/lineage, enam catalog permissions; tanpa business seed/grant |
| packages/database/src/customer-types.ts | Tipe dua tabel Kysely |
| packages/database/src/types.ts | Registrasi CustomerDatabaseSchema dan ekspor tipe |
| packages/database/src/index.ts | Public export tipe Customer |
| packages/database/test/migrations.test.ts | Batas historis F2-A/F4 dipertahankan; assertion additive/no-default Customer |
| apps/api/src/modules/customer-master/customer.schemas.ts | Strict validation dan normalization |
| apps/api/src/modules/customer-master/customer.service.ts | Domain, transaksi, scope, duplicate gate, encryption, audit/outbox/idempotency |
| apps/api/src/modules/customer-master/customer.controller.ts | Delapan operasi HTTP dengan concrete Nest DI, ETag/If-Match |
| apps/api/src/modules/customer-master/customer.module.ts | Registrasi domain dan reuse infrastructure |
| apps/api/src/app.module.ts | Import module Customer |
| packages/api-contract/openapi/v1/openapi.yaml | Additive empat path/delapan operasi dan schema tertutup |
| packages/api-client/src/generated.ts | Hasil generator resmi |
| packages/api-contract/test/customer-master-contract.test.ts | Permission/route/OCC/idempotency/field privacy/deferred boundary |
| apps/operations-web/app/master/customers/page.tsx | Route daftar/create |
| apps/operations-web/app/master/customers/[customerId]/page.tsx | Route detail/edit dengan Promise params Next.js |
| apps/operations-web/app/master/customers/customer-workspace.tsx | Workspace nyata, server Type selector/configuration, form dan state |
| apps/operations-web/app/master/customers/customer-workspace.module.css | Layout responsive menggunakan design tokens yang ada |
| apps/operations-web/app/master/customers/customer-i18n.ts | Translation keys Indonesia/English |
| apps/operations-web/app/components/app-header.tsx | Navigation link permission-backed |
| apps/operations-web/test/customer-master-ui.test.tsx | Session-bound UI regression |
| e2e/customer-master-ui.spec.ts | Chromium empat viewport, keyboard, axe, overflow, forbidden |
| apps/api/test/helpers/customer.fixture.ts | Company/user/session/permission fixture sintetis terisolasi |
| apps/api/test/helpers/customer-postgres.ts | Disposable PostgreSQL 17 verification dan canonical release |
| apps/api/test/unit/customer-master.test.ts | Validasi/normalisasi/mass-assignment/evidence tests |
| apps/api/test/security/customer-master.integration.test.ts | PGlite transaction/privacy/replay/rollback/candidate tests |
| apps/api/test/security/customer-master.postgres.integration.test.ts | Native PostgreSQL race/FK/unique/lineage/rollback/replay |
| apps/api/test/contract/customer-master.http.integration.test.ts | Nest DI dan guard nyata; dijalankan juga pada PostgreSQL native |
| package.json | Tambahkan native Customer suite ke test:postgres canonical |
| evidence/customer-master/1a1-implementation.md | Laporan scope, keputusan, verification dan batas publikasi |

next-env.d.ts sempat diubah generator Next build (dev/types menjadi types).
Hanya dua import hasil generator itu dikembalikan ke konten HEAD; tidak ada
perubahan sumber yang dibuang. node_modules/dist/.next/test-results/.local dan
Playwright report tetap ignored, tanpa perubahan dependency/lockfile.

## D. Migration dan recovery

000024 hanya menambah customer_types/customers, common profile MASTER,
tenant-safe composite FK ke users/customer_types, uniqueness company/code dan
company/customer_no, index lookup/matching/type, default term 0/credit false,
version serta created/updated lineage. Trigger menolak hard delete dan perubahan
id/company/created lineage. Tax plaintext compatibility column tetap nullable
tetapi selalu NULL; ciphertext/key_id/HMAC terpisah menjaga privacy dan matching.
Tidak ada write ke Inventory/Purchasing/Finance ledger/balance.

Migration dijalankan melalui runDatabaseRelease hanya pada container baru
tbpsr-customer-1a1-disposable, PostgreSQL 17.9, loopback port 59616,
database customer_1a1_disposable. Helper memverifikasi nama/server 17 dan opt-in
disposable sebelum release. CI fallback dibatasi pada GitHub Actions/CI explicit
PostgreSQL integration dengan database lokal tbpsr_test yang ephemeral.

Database aktif TBPSR tidak dibaca untuk bisnis, dimigrasi atau dimutasi. Recovery
disposable dapat dilakukan dengan fixture terisolasi baru. Setelah deployment
yang kelak diotorisasi, schema/data tetap dipertahankan dan perbaikan memakai
forward migration; jangan down/drop/reset canonical master atau sejarahnya.

## E. API yang tersedia

| Route | Method | Permission |
|---|---|---|
| /api/v1/customer-types | GET / POST | master.customer_type.read / create |
| /api/v1/customer-types/{id} | GET / PATCH | master.customer_type.read / update |
| /api/v1/customers | GET / POST | master.customer.read / create |
| /api/v1/customers/{id} | GET / PATCH | master.customer.read / update |

Semua membutuhkan bearer/current session dan verified X-Company-Id. POST/PATCH
membutuhkan Idempotency-Key. Detail/write mengembalikan ETag; PATCH membutuhkan
If-Match (expected_version opsional harus konsisten). List mendukung page_size
1..100/default 25, search, active, cursor company/kind/filter-bound; list tidak
mengklaim ETag. Default query order UUID stabil, tanpa offset drift.

Field server-managed/status/company/encrypted envelope/Finance ditolak oleh
strict schemas. Tidak ada endpoint lifecycle/Finance palsu. Error canonical:
401 AUTHENTICATION_REQUIRED/session errors, 403 FORBIDDEN/SCOPE_FORBIDDEN,
404 RESOURCE_NOT_FOUND, 422 VALIDATION_FAILED, 409 VERSION_CONFLICT,
IDEMPOTENCY_CONFLICT/DUPLICATE_BUSINESS_KEY/STATE_CONFLICT.

## F. Frontend

/master/customers: daftar, cursor previous/next, search/status filter, create,
Type selector dari server dan Type code/name create/update oleh permission yang
sesuai. /master/customers/{customerId}: detail, Type label bila diizinkan,
masked identity/tax, active/version, edit dasar. Shared AppHeader/PageShell,
Field/Button/Notice/StatusBadge dan session-bound apiRequest dipakai kembali.

Loading/empty/forbidden/validation/candidate review/expired session/version
conflict/retry states tersedia. Version conflict memuat ulang, tanpa blind
overwrite. Sensitive input tidak disimpan dalam mutation variables/query data,
storage/draft; blank PATCH mempertahankan nilai, explicit null menghapus,
input dikosongkan setelah submit. Retry command yang sama memakai idempotency
identity yang sama. Scope/session/permission identity mereset workspace/cache
view agar konteks lama tidak tampil. Finance ditandai dependency unavailable.

## G. Security, privacy dan transaksi

Guard nyata dan service transaction menegakkan current ACTIVE user/session,
epoch/expiry, permission efektif, company authority dan selected-context DENY.
Authorization dicek sebelum idempotency replay. No reveal atau ciphertext pada
serializer; audit/outbox hanya ID/version/status/changed-field metadata,
tanpa raw profile/sensitive identity/candidate. Read audit memakai metadata,
tanpa search value. Idempotency response memakai safe masked serializer dan
request fingerprint keyed; error tidak mengembalikan input sensitif.

Company matching advisory lock mencegah dua kandidat lolos check bersamaan;
row FOR UPDATE dan version_no mencegah lost update; Type eligibility dicek
dalam transaction dengan FOR SHARE. Source/audit/outbox/idempotency commit atau
rollback bersama. Old tax key identity memblokir tax mutation sampai canonical
key migration dilakukan; tidak melakukan silent backfill saat key rotation.

Secret-file/credential-pattern scan dan diff inspection menemukan nol secret
atau file di luar scope. Pemeriksaan bukan jaminan universal terhadap segala
bentuk secret; source serializers dan evidence allowlist juga ditinjau langsung.

## H. Verifikasi lokal

Semua jumlah di bawah adalah kasus unik, bukan jumlah kumulatif replay test.

| Pemeriksaan | Status | Kasus | Evidence lokal |
|---|---|---:|---|
| Unit Customer | PASS | 15 | .local/customer-master-1a1/targeted-final.json |
| Service/privacy/transaction PGlite | PASS | 12 | targeted-final.json |
| PostgreSQL 17 native | PASS | 6 | targeted-final.json |
| HTTP Nest DI/real guards/native PostgreSQL | PASS | 15 | targeted-final.json |
| Customer UI unit/integration | PASS | 10 | ui-schema-final.json (run terakhir setelah shared header) |
| Customer OpenAPI boundaries | PASS | 2 | contract-final.json |
| SQL migration foundation/F4/Customer | PASS | 14 | ui-schema-final.json |
| API/session UI + Reference/Purchasing HTTP/UI/contract + Inventory contract | PASS | 124 | regression-final.json; contract-final.json mengulang 15 di antaranya pada kontrak terakhir |
| Chromium Windows browser | PASS | 5 | browser-final screenshots + Playwright report; satu worker, retries 0 |
| API/Operations/Database typecheck | PASS | — | Skrip package resmi |
| API/Operations build dan dependency build | PASS | 9 tasks | turbo filtered build, remote cache disabled |
| OpenAPI lint/generation/byte freshness | PASS | — | Skrip resmi dan contract.test.ts |
| Changed-files ESLint/Prettier; git diff --check | PASS | — | Pemeriksaan akhir source scope |
| Secret/scope inspection | PASS | — | source-sha256.json + inspection |
| Full repository coverage/test:postgres/E2E campaign | NOT RUN | — | Di luar targeted local campaign; native Customer suite sendiri telah berjalan |
| GitHub CI / Linux / Safari / active TBPSR UAT | NOT RUN | — | Tidak dipublikasikan/cloud/active migration tidak diotorisasi |

Total: **198 kasus Vitest unik PASS, 0 FAIL, 0 SKIPPED** dalam suite yang
dijalankan; **5 Playwright PASS, 0 FAIL** pada run terakhir. Tidak menyatakan
seluruh suite repository/CI atau seluruh AC-MST-02 selesai.

Browser menguji create Type → create Customer → detail → edit, keyboard Tab,
dua axe scan per flow, overflow dan screenshot pada 360/390/820/1280 px;
forbidden kasus terpisah. Semua API browser menggunakan fixture sintetis,
sedangkan HTTP/native suite menguji database/guard nyata terisolasi. Screenshot
360 form dan 1280 detail juga ditinjau secara visual.

Source manifest final: .local/customer-master-1a1/source-sha256.json (28 code,
schema, test, package files; evidence doc dan generated next-env dikecualikan).
SHA-256 manifest: 276c3ed8ab3d4a3d893285804eeb39c7bf098c0d9784af0d8d8cb9f5a844fa6a.
Whitespace formatting setelah beberapa run tidak mengubah implementasi yang
diuji. HEAD bukan bukti commit implementasi karena seluruh source masih WIP.

Failure evidence tidak dihapus: browser-first-failure dan browser-cold-detail-
failure di .local/customer-master-1a1, serta ui-results.json. Fixture awal belum
memodelkan cookie CSRF pada reload; diperbaiki mengikuti session architecture.
Trace detail menunjukkan cold Next compilation melebihi locator default 5 s;
test kini menunggu URL sebenarnya (maksimal 15 s), tanpa sleep/retry/axe bypass.
Bug pemilihan Customer Type saat data async dan conflict reload diperbaiki.
Fixture revocation memakai helper canonical, tidak menghidupkan sesi terminal.

## I. Acceptance matrix

| Requirement/AC | Hasil slice ini | Dependency tersisa |
|---|---|---|
| PRD-ADM-001/002; BR-02.01/02 | PASS sub-scope Customer canonical/company | Master lain tidak disentuh |
| PRD-ADM-003; BR-02.03 | PASS UUID/company lineage/FK/no hard delete | Deactivation/reference lifecycle deferred |
| PRD-ADM-004; BR-02.04/05 | Critical/credit fields ditolak basic mutation | Approval/effective credit workflow deferred |
| PRD-ADM-005; BR-02.06/07 | PASS deterministic candidates; no auto-merge | Score/classification/verification/merge belum lengkap |
| PRD-ADM-006; BR-02.08 | Deferred; tanpa fake success/import route | Staging/import batch berikutnya |
| PRD-SAL-003; BR-02.12 | PASS no automatic credit; Finance unavailable | Sales/POS dan explicit credit profile/ledger |
| AC-MST-02-01 | PARTIAL: profil dasar/status/version/masking | Contacts/default address/credit/exposure/deposit/receivable |
| AC-MST-02-02 | PASS pada endpoint/UI dasar | Negative authority batch lanjutan |
| AC-MST-02-03 | PARTIAL: basic create/update, audit, OCC, scope | Contact/address/defaults/credit/ledger consistency |
| AC-MST-02-04 | PARTIAL: validation/candidate/unauthorized fields/privacy | Classification/review, contact/address/credit/export |
| AC-MST-02-05 | PARTIAL: race/OCC/replay/rollback | Merge/deactivation/financial history |
| AC-MST-02-06 | PASS sub-flow dasar four-viewports/axe/keyboard/masked text | Tab/contact/Finance/error-flow full walkthrough |

## J. Risiko/CONFIG dan kompatibilitas

1. Owner perlu menentukan klasifikasi kandidat kuat versus peringatan, petugas/
   permission verifikasi, evidence yang wajib disimpan dan workflow resolution.
   Sampai itu ditetapkan semua normalized deterministic candidates diblokir;
   ini bukan fitur review yang lengkap dan tidak ada bypass.
2. Finance ledger/credit facility unavailable. Term 0/type credit false bukan
   fasilitas kredit. Contacts/address/defaults, deactivation, merge/import tetap
   deferred, bukan requirement LOCKED yang dihapus.
3. Active TBPSR belum memiliki schema/grant Customer baru. Migration/authority/
   active-UAT perlu approval terpisah; enam catalog permissions tidak otomatis
   diberikan ke SYSTEM_ADMIN atau role bisnis mana pun.
4. Future import/Finance harus memakai writer canonical, bukan plaintext tax
   compatibility column. Key rotation perlu canonical migration/re-indexing
   sebelum tax mutation dibuka kembali, tanpa silent historical rewrite.
5. Full CI/global regression/Linux browser belum dijalankan. Bukti di atas
   adalah targeted local verification dengan PostgreSQL nyata terisolasi.

## K. Langkah berikutnya

Owner meninjau WIP dan evidence Batch 1A.1, serta keputusan duplicate review
yang belum tersedia. Publication/checkpoint dan active UAT hanya setelah
otorisasi terpisah. Batch 1A.2 yang aman adalah contacts/address/defaults
BILLING/DELIVERY dengan tenant-safe FK, OCC, permission, no-multiple-default
concurrency dan privacy; belum dimulai. Finance/credit tidak disamarkan menjadi
fitur dasar Customer.

## Pemeriksaan penutup

- 28/28 checksum source pada manifest cocok setelah pemeriksaan akhir.
- Working tree: 8 modified tracked + 21 untracked = 29 file; staging kosong.
- HEAD, stash dan seluruh tag tetap sama dengan baseline yang dicatat.
- git diff --stat (tracked saja): 8 files, 1019 insertions, 3 deletions;
  file baru tidak dihitung oleh git diff --stat sebelum staging.
- Container disposable dihentikan setelah tes dengan verifikasi ID tepat;
  data disposable tidak dihapus. Container aktif TBPSR tetap berjalan/healthy.
- Tidak ada active migration/data mutation, commit, push, PR, merge, deployment,
  cloud provisioning atau implementasi Batch 1A.2/1A.3.

## Source checkpoint authorization — 2026-10-10

The preceding sections record the original implementation/verification phase.
Subsequent explicit owner approval authorized the controlled local Docker update,
application of the unchanged `000024` migration and the separate read-only local
Customer Reviewer ceremony. These local operations are already complete; see
`customer-reviewer-local-uat.md`. They are not repeated during source publication.

The owner now authorizes two focused local commits, one normal push of
`feat/customer-master-1a1`, one Draft PR targeting `main` and observation of its
existing CI cycle. This authorizes source publication only. Merge, deployment,
release/tag, further active-database mutation and Batch 1A.2 remain unauthorized.

GitHub `main` was fetched without tags and remains at
`d0070d5943d4b1c6390509593da1c21f0c8ecae6`; the Customer branch does not yet exist
on the remote. The 34-file inventory separates into 29 Customer Master files
and five additional Reviewer files. `package.json` is shared and will use
verified partial staging; the first commit contains only native Customer test
wiring, and the second adds the reviewer command.

Existing test results remain historical local evidence: 198 unique Customer/
regression Vitest cases and five Chromium workflows passed; the latest focused
reviewer campaign passed 95 tests. No full local campaign is repeated because
executable source is unchanged. A read-only metadata probe reconfirmed that
`000024` names/checksum match the source. Published evidence omits local operator
identity, credentials and private execution snapshots. GitHub CI must be reported
separately for the new head SHA; none of the historical results imply CI success.
