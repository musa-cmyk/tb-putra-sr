# Migration & Cutover Addendum v1.0

## TB Putra SR Unified Retail & Distribution System

| Attribute | Value |
|---|---|
| Document ID | MCA-v1.0 |
| Status | **LOCKED AMENDMENT** |
| Effective date | 2026-09-12 |
| Applies to | Documentation baseline v0.1 |
| Product area | Legacy import, environment data, opening balance, migration, reconciliation, and production cutover |
| Source systems | RootScripts, Toqoo, and approved structured files |
| Change type | Additive implementation and deployment contract |

---

## 1. Purpose

Dokumen ini mengunci cara sistem baru menerima data dari RootScripts, Toqoo, atau file bisnis yang disetujui, serta cara memindahkan operasional TB Putra SR ke production tanpa membawa data demo.

Addendum ini tidak mengganti kontrak domain yang sudah ada. Ia memperjelas dan melengkapi:

- `BR-02.08`: import wajib melalui staging, validation, preview, dan commit;
- `BR-06.04`: legacy negative stock sebagai opening exception yang terlihat;
- `BR-14.06..12`: source mapping, cutover state, idempotency, opening balance, exception, dan cutover parameters;
- Lock Database section 12: Migration Mapping RootScripts and Toqoo;
- `CFG-10`: pilot/opening balance date dan cutover timestamp.

## 2. Authority and Amendment Boundary

| ID | Rule | Status |
|---|---|---|
| MIG-GOV-001 | Addendum ini wajib dibaca sebelum pekerjaan import, seed, migration, environment setup, deployment, cutover, rollback, atau legacy integration. | LOCKED |
| MIG-GOV-002 | Addendum ini mengizinkan database/API/UI delta additive yang secara eksplisit tercantum di sini. | LOCKED |
| MIG-GOV-003 | Canonical domain tables, ledger rules, state transitions, permission, scope, audit, dan posted-data immutability tetap mengikuti baseline. | LOCKED |
| MIG-GOV-004 | Production tidak boleh dibersihkan dengan destructive mass-delete terhadap data demo; production dimulai dari database bersih. | LOCKED |
| MIG-GOV-005 | Committed migration tidak diedit atau dihapus; koreksi menggunakan compensating batch, reversal, adjustment, merge, atau controlled remapping. | LOCKED |
| MIG-GOV-006 | Data yang gagal atau ambigu tidak boleh dipaksa masuk. Record tetap di staging sebagai error/exception sampai diperbaiki atau dikecualikan dengan approval. | LOCKED |

Untuk hal yang tidak disebutkan di sini, dokumen locked yang sudah ada tetap authoritative.

## 3. Environment and Data Separation

| Environment | Allowed data | Forbidden behavior |
|---|---|---|
| Development | Synthetic/demo fixtures, disposable local data, approved anonymized samples | Menggunakan production credential atau unmasked production export |
| Test/CI | Deterministic synthetic fixtures | Ketergantungan pada shared mutable production/staging data |
| Staging/UAT | Synthetic data atau approved masked migration snapshot | Menganggap hasil UAT sebagai production source of truth |
| Production | Idempotent system seed, approved configuration, and approved migrated/entered business data | Demo customer/product/transaction, test credentials, dummy balances, destructive demo cleanup |

### 3.1 Seed classification

| Seed class | Examples | Production |
|---|---|---|
| `SYSTEM_SEED` | Permission catalog, state/reference catalog, required technical configuration, migration version | Allowed; versioned and idempotent |
| `BOOTSTRAP_SEED` | Initial company and break-glass/bootstrap admin created through secure ceremony | Allowed once; credential rotation mandatory |
| `BUSINESS_SEED` | Branch, warehouse, counter, payment method, actual master data | Only from approved configuration/import |
| `DEMO_SEED` | Dummy product, customer, supplier, stock, transaction, receivable, cash | Forbidden in production |

Production guardrails:

- demo-seed command must fail closed when runtime environment is production;
- demo fixtures must live in separate files/modules from system seed;
- production deployment must not call demo seed indirectly;
- smoke tests must identify and fail on known demo markers;
- bootstrap credentials must never be embedded in repository, image, log, or documentation;
- database, object storage, queue, cache, and secret namespace must be separated per environment.

## 4. Supported Input

### 4.1 File formats

The migration pipeline must accept:

- CSV UTF-8 with explicit delimiter and header;
- XLSX with a selected worksheet and header row;
- JSON using a versioned import schema;
- ZIP bundle only when a manifest lists every enclosed file, SHA256, entity type, and schema version.

Rules:

- XLSX macros and formulas are never executed;
- executable files, password-protected archives, malformed archives, and unsupported MIME types are rejected;
- each file is malware-scanned, size-limited, privately stored, and hashed before parsing;
- encoding, decimal separator, date format, timezone, unit, and currency must be explicit;
- the original file is immutable evidence subject to access and retention policy;
- source-system adapters must be versioned because RootScripts/Toqoo export columns can change.

### 4.2 Required provenance

Every import row must retain:

- `source_system`;
- source system/export version;
- `source_record_id` or stable legacy key;
- source branch/store when applicable;
- file ID, row/sheet reference, and migration batch ID;
- original row hash;
- mapping version and transform version;
- validation result and target canonical ID when committed.

## 5. Migration Center Workflow

`Upload -> Quarantine/Scan -> Parse -> Map -> Normalize -> Validate -> Preview -> Approve -> Commit -> Reconcile -> Sign-off`

| Phase | Required behavior |
|---|---|
| Upload | Create batch and immutable file record; no canonical business write |
| Parse | Read supported format using declared source/version; reject unsafe structure |
| Map | Apply approved source-to-canonical mapping profile |
| Normalize | Normalize code, phone, date, decimal, unit, address, and identifier without hiding source |
| Validate | Run schema, reference, duplicate, scope, permission, domain, precision, and balance checks |
| Preview | Show row totals, valid/warning/error, create/update/merge candidates, totals, and exceptions |
| Approve | Separate authorized approval for critical master/opening financial or stock data |
| Commit | Idempotent, chunked transaction with stable mapping; never bypass domain services/constraints |
| Reconcile | Compare counts, identifiers, quantities, money, aging, and ledgers to approved source snapshot |
| Sign-off | Record approvers, evidence, cutover timestamp, unresolved exceptions, and decision |

No canonical table may be modified before the batch reaches `APPROVED`.

## 6. Migration Batch State

Allowed status:

`DRAFT -> FILE_UPLOADED -> MAPPED -> VALIDATING -> VALIDATED -> NEEDS_REVIEW -> APPROVED -> COMMITTING -> COMMITTED -> RECONCILING -> RECONCILED`

Terminal/exception status:

- `FAILED`
- `CANCELLED`
- `SUPERSEDED`

Rules:

- `CANCELLED` is permitted only before any canonical commit;
- a partially committed chunk may not be deleted; resume idempotently or create compensating remediation;
- `FAILED` stores safe error, failed phase, and retry eligibility;
- same source-system + source-record identity cannot create a second canonical record on replay;
- same idempotency key with different file/hash/config is rejected;
- mapping or file change after validation creates a new batch version and invalidates approval;
- state transitions are commands, never generic PATCH.

## 7. Entity Order and Dependency

Migration order is locked as follows:

1. Company and organization scope.
2. Branch, warehouse, stock location, and counter.
3. Reference catalog: category, brand, unit, tax, payment method, reason code.
4. Product, SKU, barcode, unit conversion, and price list.
5. Customer, address/contact, customer type, and credit profile.
6. Supplier and supplier contact.
7. Opening inventory.
8. Opening receivable and customer deposit.
9. Opening payable.
10. Opening cash/custody where approved.
11. Optional historical transactions according to `MIG-CFG-03`.
12. Public publication fields/configuration where applicable.

A dependent batch cannot be approved while its required parent mapping is missing or unresolved.

## 8. Source-to-Target Mapping

| Legacy source | Canonical target | Required rule |
|---|---|---|
| RootScripts store/toko | `branches` | Normalize code; one approved mapping per legacy store |
| RootScripts warehouse | `warehouses` and `stock_locations` | Create valid branch ownership and sellable/quarantine locations |
| RootScripts barang and Toqoo product | `products`, `product_skus`, `sku_units` | Separate product family, SKU, barcode, and versioned unit conversion |
| RootScripts member/client and Toqoo pelanggan | `customers`, `customer_types`, contacts/addresses | Detect duplicate; ambiguous match requires human resolution |
| RootScripts rekanan/partner | `suppliers` and contacts | Normalize identity, tax, contact, and retained legacy key |
| Legacy price | `price_lists` and `price_list_items` | Effective-date; do not overwrite posted history |
| Legacy current stock | Opening `inventory_postings` and `inventory_ledger` | Import only after branch/location/SKU mapping and approved reconciliation |
| Legacy unpaid sales | `sales_invoices` and `receivable_ledger` opening | Preserve document/date/due/paid/outstanding evidence |
| Legacy customer deposit | `customer_deposit_ledger` opening | Customer mapping and approved balance required |
| Legacy supplier debt | `supplier_invoices` and `payable_ledger` opening | Supplier mapping and approved aging required |
| Legacy transfer/mutation | `stock_transfers` and receipts | Pair out/in where evidence exists; unresolved pair remains exception |
| Legacy sales/purchase/delivery/return history | Canonical historical documents | Only for approved history depth; preserve source number/state/evidence |

One canonical record may map to multiple legacy IDs after an approved merge. One legacy identity may map to only one canonical survivor for a given entity type.

## 9. Duplicate and Dirty Data Handling

- Exact `source_system + entity_type + source_record_id` match is deterministic.
- Duplicate scoring may use normalized code, name, phone, tax ID, email, barcode, and address.
- Ambiguous candidate is never auto-merged.
- Merge records survivor ID, absorbed IDs, reason, actor, approval, and external mappings.
- Invalid reference, impossible conversion, duplicate barcode, malformed phone, missing branch, or precision loss is an error unless an explicit migration exception exists.
- Legacy negative stock is visible as `OPENING_EXCEPTION`; it may not be silently changed to zero.
- Invalid/dirty rows stay in the exception queue with owner and resolution status.
- Blank value and explicit zero/false are distinct.

## 10. Opening Balance Contract

Opening balances are not ordinary editable master values.

### 10.1 Inventory

- Post through an opening `inventory_posting` and `inventory_ledger`.
- Store branch, warehouse/location, SKU, base quantity, unit conversion snapshot, unit cost where permitted, source snapshot, approver, and cutover timestamp.
- Rebuild `stock_balances` from ledger and prove zero unexplained difference.
- Legacy negative quantity remains flagged and cannot be hidden.

### 10.2 Receivable, payable, deposit, and cash

- Opening AR must reconcile by customer, invoice/reference, due date/aging bucket, currency, original amount, paid amount, and outstanding amount.
- Opening AP must reconcile by supplier and source invoice/reference.
- Deposit must use `customer_deposit_ledger`; it is not negative receivable.
- Opening cash is branch/counter/custody-specific and approved independently.
- Opening balance records use an explicit opening source/type and never pretend to be ordinary post-cutover transactions.

### 10.3 Double-count prevention

If historical transactions are imported, the boundary between imported history and opening balance must be exclusive. A source transaction cannot contribute both a fully migrated ledger effect and the opening aggregate.

## 11. Additive Database Delta

The following tables are additive to the 91-table baseline. All use UUID PK, `company_id`, audit timestamps/actors, `version_no` where mutable, and tenant-safe FK/index conventions from Lock Database.

| Table | Purpose | Minimum locked fields |
|---|---|---|
| `migration_batches` | One controlled import/migration unit | source_system, source_version, branch_id, import_type, status, cutoff_at, mapping_version, summary_json, approved_by/at, committed_at |
| `migration_files` | Immutable source file evidence | migration_batch_id, attachment_id, original_name, media_type, sha256, schema_version, sheet_name, row_count, scan_status |
| `migration_mappings` | Versioned source-to-target mapping | source_system, source_version, entity_type, mapping_version, mapping_json, transform_version, effective_from/to, active |
| `migration_rows` | Row-level staging and result | batch_id, file_id, row_ref, entity_type, source_record_id, source_hash, raw_json, normalized_json, validation_status, issues_json, target_table, target_id |
| `external_identifiers` | Durable legacy-to-canonical trace | source_system, entity_type, source_record_id, target_table, target_id, migration_batch_id, active |
| `cutover_runs` | Branch cutover control and sign-off | branch_id, cutover_at, legacy_snapshot_at, state, rollback_deadline, reconciliation_run_id, evidence_json, approved_by/at, activated_at |

Locked constraints:

- unique active external identity by `company_id + source_system + entity_type + source_record_id`;
- unique file SHA256 per batch;
- unique row reference per file;
- immutable raw file/hash/raw row after parse;
- target ID must belong to the same company;
- committed batch/file/row evidence cannot be hard-deleted;
- private attachments and row payloads follow sensitive-data retention/redaction policy.

## 12. Additive API Delta

All endpoints require authenticated internal users, explicit migration permission, company scope, audit, correlation ID, and the Lock API envelope/error conventions.

| API ID | Method and path | Permission | Purpose |
|---|---|---|---|
| MIG-API-001 | `POST /api/v1/migration-batches` | `migration.manage` | Create a batch for source/version/entity/scope |
| MIG-API-002 | `GET /api/v1/migration-batches` | `migration.read` | List scoped batches |
| MIG-API-003 | `GET /api/v1/migration-batches/{batchId}` | `migration.read` | Read status, summary, evidence, and issues |
| MIG-API-004 | `POST /api/v1/migration-batches/{batchId}/files` | `migration.manage` | Register/upload private source file |
| MIG-API-005 | `POST /api/v1/migration-batches/{batchId}/map` | `migration.manage` | Select/version mapping |
| MIG-API-006 | `POST /api/v1/migration-batches/{batchId}/validate` | `migration.validate` | Start asynchronous validation |
| MIG-API-007 | `GET /api/v1/migration-batches/{batchId}/preview` | `migration.read` | Read row/totals preview and exceptions |
| MIG-API-008 | `POST /api/v1/migration-batches/{batchId}/approve` | `migration.approve` | Record approval for the validated version |
| MIG-API-009 | `POST /api/v1/migration-batches/{batchId}/commit` | `migration.commit` | Commit idempotently |
| MIG-API-010 | `POST /api/v1/migration-batches/{batchId}/reconcile` | `reconciliation.run` | Start immutable reconciliation |
| MIG-API-011 | `POST /api/v1/migration-batches/{batchId}/cancel` | `migration.manage` | Cancel before commit |
| MIG-API-012 | `GET /api/v1/migration-batches/{batchId}/rows` | `migration.read` | Paginated redacted row/result list |
| CUT-API-001 | `POST /api/v1/cutover-runs` | `cutover.manage` | Create branch cutover plan |
| CUT-API-002 | `GET /api/v1/cutover-runs/{cutoverId}` | `cutover.read` | Read gate, state, sign-off, and evidence |
| CUT-API-003 | `POST /api/v1/cutover-runs/{cutoverId}/activate` | `cutover.activate` | Activate new system after all gates pass |
| CUT-API-004 | `POST /api/v1/cutover-runs/{cutoverId}/rollback` | `cutover.rollback` | Execute approved rollback only when still safe |

Create, upload registration, validate, approve, commit, reconcile, activate, and rollback commands require idempotency keys where applicable. Approver cannot be the only maker for critical financial/stock migration.

OpenAPI 3.1 must include these endpoints and schemas before the migration capability is considered implemented.

## 13. Migration Center UI

Route: `/admin/migration`

Required views:

- batch list and source/scope/status;
- create batch and download template;
- upload/scan status;
- mapping profile/version;
- validation progress;
- preview with valid/warning/error/create/update/merge totals;
- row-level issues and downloadable redacted error report;
- approval evidence;
- commit progress and safe retry;
- reconciliation result;
- external identifier lookup;
- cutover plan, gate checklist, sign-off, and branch system-of-record status.

UI never offers direct production-table edit, force-success, delete committed batch, or hidden exception suppression.

## 14. Cutover State and Procedure

Branch system-of-record state remains:

`LEGACY_ACTIVE -> DUAL_RUN/RECONCILE -> NEW_SYSTEM_ACTIVE -> LEGACY_READ_ONLY`

### 14.1 Required procedure

1. Approve source systems, export method, scope, history depth, owners, schedule, and rollback window.
2. Run at least one staging dry run with production-like volume.
3. Resolve or explicitly approve exceptions.
4. Verify backup and restore procedure.
5. Freeze legacy writes at the approved timestamp or begin controlled dual run.
6. Export immutable final files and record hashes/timestamps.
7. Import dependencies in locked order.
8. Post and reconcile opening inventory/AR/AP/deposit/cash.
9. Execute security, scope, smoke, and critical operational tests.
10. Obtain Owner, Operations, Inventory, Finance, and Project/IT sign-off as applicable.
11. Activate branch as `NEW_SYSTEM_ACTIVE`.
12. Put legacy system in `LEGACY_READ_ONLY` after the agreed observation period.

### 14.2 Go/no-go gate

Activation is blocked when:

- required batch is not `RECONCILED`;
- unexplained stock or financial difference exists;
- critical mappings are missing/ambiguous;
- migration exceptions lack owner/approval;
- permission/scope/security smoke tests fail;
- backup/restore evidence is absent;
- production still contains demo fixtures;
- cutover timestamp or owners are not approved.

## 15. Rollback and Recovery

Rollback is not equivalent to deleting imported data.

- Before commit: cancel the batch.
- During retryable processing: resume with the same batch/idempotency identity.
- After commit but before activation: correct through a superseding/compensating batch and rerun reconciliation.
- After `NEW_SYSTEM_ACTIVE`: business rollback to legacy is allowed only within the approved window and only when new-system writes can be safely reconciled/exported without loss or duplication.
- If post-cutover transactions already exist and safe reverse synchronization is unavailable, use fall-forward remediation; do not silently reopen legacy for writes.
- Application release rollback must remain compatible with forward-only database migrations.
- Every rollback/failed cutover records actor, reason, approval, affected branch, timestamps, evidence, and next action.

## 16. Configuration Register

| Config ID | Decision required | Owner |
|---|---|---|
| MIG-CFG-01 | Source systems and export versions | Project + Legacy System Owner |
| MIG-CFG-02 | File size, row, archive, and retention limits | IT + Security |
| MIG-CFG-03 | Historical depth: opening-only or selected/full history | Owner + Finance + Operations |
| MIG-CFG-04 | Cutover branch sequence and schedule | Owner + Operations |
| MIG-CFG-05 | Final freeze/dual-run duration | Owner + Project |
| MIG-CFG-06 | Opening/cutover timestamp and timezone | Owner + Finance |
| MIG-CFG-07 | Reconciliation tolerances by domain | Finance + Inventory |
| MIG-CFG-08 | Duplicate matching thresholds | Master Data Owner |
| MIG-CFG-09 | Exception approval matrix | Owner + Finance + Operations |
| MIG-CFG-10 | Rollback window and decision authority | Owner + Project |
| MIG-CFG-11 | Legacy read-only retention/access period | Owner + Legal/IT |
| MIG-CFG-12 | Production bootstrap administrator ceremony | Owner + Security/IT |

No unresolved P0-dependent configuration may use a placeholder in production.

## 17. Acceptance Criteria Delta

| ID | Given / When / Then |
|---|---|
| MIG-AC-001 | Given a production deployment, when system seed runs, then only approved system/bootstrap seed exists and every known demo marker is absent. |
| MIG-AC-002 | Given a supported CSV/XLSX/JSON file, when uploaded, then it is privately stored, scanned, hashed, versioned, and creates no canonical business record. |
| MIG-AC-003 | Given unsafe MIME, macro/executable, malformed/password archive, size violation, or malware result, when processed, then the file is rejected without parsing or business write. |
| MIG-AC-004 | Given validation errors, when preview opens, then valid/warning/error rows, totals, source row, issue, and proposed action are visible to authorized scope only. |
| MIG-AC-005 | Given ambiguous duplicate candidates, when validation completes, then no auto-merge/commit occurs until a survivor mapping is approved. |
| MIG-AC-006 | Given the same source identity is replayed, when commit repeats with the same content/key, then the original canonical mapping/result is returned and no duplicate is created. |
| MIG-AC-007 | Given the same idempotency key with changed file/hash/mapping, when submitted, then the command fails with idempotency conflict and no write. |
| MIG-AC-008 | Given a batch changes after approval, when commit is attempted, then approval is invalid and revalidation/reapproval is required. |
| MIG-AC-009 | Given injected failure during commit, when transaction/chunk fails, then committed boundaries are explicit, no partial row effect is hidden, and retry is deterministic. |
| MIG-AC-010 | Given opening inventory, when committed, then ledger-derived stock equals the approved source snapshot per branch/location/SKU except individually approved visible exceptions. |
| MIG-AC-011 | Given opening AR/AP/deposit/cash, when committed, then party/reference/aging and domain-ledger totals reconcile to approved source evidence with zero unexplained difference. |
| MIG-AC-012 | Given imported history and opening balances, when reconciliation runs, then no source transaction is counted in both history and opening aggregate. |
| MIG-AC-013 | Given legacy negative stock, when imported, then the exact value remains visible as an opening exception and is not silently clamped to zero. |
| MIG-AC-014 | Given unauthorized user or wrong branch/company scope, when migration data/API is accessed, then access fails without source row, file, balance, or identity leakage. |
| MIG-AC-015 | Given a committed row, when inspected, then file/batch/row/hash/source identity/mapping version/target/audit trace is recoverable. |
| MIG-AC-016 | Given a required batch is unreconciled or critical exception exists, when activation is attempted, then cutover is blocked. |
| MIG-AC-017 | Given all gates and sign-offs pass, when authorized activation runs, then branch moves to `NEW_SYSTEM_ACTIVE` exactly once and new transactions use the new system. |
| MIG-AC-018 | Given post-cutover operations, when legacy access is checked after observation period, then legacy is read-only and cannot accept an ordinary new transaction. |
| MIG-AC-019 | Given rollback is unsafe because new-system writes cannot be losslessly synchronized, when rollback is requested, then automatic rollback is blocked and fall-forward decision evidence is required. |
| MIG-AC-020 | Given backup/restore test, when restored environment is compared, then migrated canonical records, ledgers, external mappings, audit, files, and reconciliation evidence are intact. |

Stable `MIG-AC-xxx` IDs must appear in automated/manual test evidence and cutover sign-off.

## 18. Implementation Handoff

Before coding migration or deployment:

1. Read `AI_CONTEXT.md -> INDEX.md -> MIGRATION_CUTOVER_ADDENDUM_v1.0.md -> PRD_FINAL.md`.
2. State source/version, entity scope, branch, mapping, history depth, opening boundary, permissions, idempotency, reconciliation, and rollback plan.
3. Implement environment/seed guard before adding demo fixtures.
4. Implement provenance tables and private file handling before canonical commit.
5. Implement one vertical slice first, preferably Product/SKU master import through reconciliation.
6. Add OpenAPI, negative security tests, retry/fault tests, and stable acceptance IDs.
7. Run full dry migration in staging before production cutover.

Recommended build order:

1. Environment separation and seed guard.
2. Migration batch/file/row/external-ID foundation.
3. Mapping, validation, preview, and approval.
4. Master import slices.
5. Opening inventory and financial ledger slices.
6. Reconciliation and evidence.
7. Cutover orchestration, production readiness, and recovery drill.

## 19. Final Decision Summary

| Decision | Status |
|---|---|
| System accepts approved CSV, XLSX, JSON, and manifest ZIP | LOCKED |
| Import uses staging, validation, preview, approval, commit, and reconciliation | LOCKED |
| Production starts clean and never receives demo seed | LOCKED |
| Production cleanup by destructive mass-delete is prohibited | LOCKED |
| Legacy IDs and source evidence remain traceable | LOCKED |
| Opening stock/AR/AP/deposit/cash post through canonical ledgers | LOCKED |
| Cutover occurs per branch with legacy becoming read-only | LOCKED |
| Source versions, history depth, schedule, tolerances, and rollback window | CONFIG |

---

_End of Migration & Cutover Addendum v1.0._
