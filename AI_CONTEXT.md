# AI_CONTEXT.md

## TB Putra SR Unified Retail & Distribution System

File ini adalah entry point untuk AI coding agent. Baca file ini, lalu `INDEX.md`, seluruh active amendment pada `00-governance/`, dan `08-prd/PRD_FINAL.md`, sebelum merencanakan atau mengubah kode.

**Project status:** ADR-0001 dan ADR-0002 telah ACCEPTED; Technical Contract Addendum v1.0, F0-B Approval Execution Addendum v1.0, F1-A Product Master Addendum v1.0, F2-A Stock Adjustment Addendum v1.0, F2-A Transfer Addendum v1.0, serta Zero-Cost Local Pre-UAT Policy v1.0 telah ACTIVE/LOCKED; Gate 0 telah APPROVED/CLOSED; F0-A, F0-B, F1-A, dan F2-A telah **ACCEPTED/LOCKED**. DEC-F0A-OWNER-01/02, DEC-F0B-01, DEC-F1A-01..04, DEC-F2A3-01..03, serta DEC-F2A5-01..05 telah LOCKED. F2-A inventory ledger, balance projection, adjustment, opname, warehouse transfer, read/reporting foundation, dan Operations UI telah diterima berdasarkan evidence `evidence/f2-a/`. Local pre-UAT tanpa biaya cloud adalah target eksekusi aktif. GCP `asia-southeast2`, Cloud Run, Cloud SQL PostgreSQL, Pub/Sub, dan nilai STG-7D tetap **FUTURE CLOUD STAGING — NOT PROVISIONED**. STG-6C dan seluruh billable cloud provisioning dilarang sampai ada otorisasi eksplisit baru dari Technical Owner. Production/official hosting tetap ditunda sampai client review/UAT dan persetujuan client.
**PRD:** implementation-ready pada level produk/kontrak; nilai `CONFIG` dan future `TBD` mengikuti gate masing-masing.  
**Default language:** Bahasa Indonesia untuk komunikasi dan UI; technical identifiers mengikuti Lock Database/API.  

---

## 0. Specification Amendments

LOCAL025 G2 menerima keputusan owner 2026-10-16: `00-governance/LOCAL025_APPROVAL_RECOVERY_OWNER_DECISION_2026-10-16.md` (L025-APR-REC-01). Pesanan PENDING_APPROVAL dengan request canonical REJECTED/CANCELLED/EXPIRED boleh dipulihkan lewat command eksplisit REVISE ke RETURNED atau CANCEL dengan alasan/catatan, otoritas dan witness atomik. DEC-001/002 tetap berlaku; request terminal dan core F0-B tidak diubah. Kontrak implementasi: `00-governance/LOCAL025_PENDING_APPROVAL_CONTRACT_2026-10-16.md`. Penerimaan mengikuti bukti bagian 7; kredit, UAT, izin usaha dan publikasi tetap tertutup.


LOCAL-024 DRAFT DEMO menerima keputusan owner 2026-10-14: `00-governance/LOCAL024_DRAFT_WRITER_OWNER_DECISION_2026-10-14.md`. Delta pembulatan bertanda dan invariant Sales, gross per baris HALF_UP dua desimal, serta NOT_STARTED disetujui. Writer awal hanya data sintetis terpisah tanpa diskon/fee/override; kemampuan penuh PRD tetap lanjutan. Transaksi final, data/UAT/izin nyata dan publikasi tidak dibuka.

L024-LKP-01..04 menerima keputusan owner 2026-10-14: `00-governance/LOCAL024_POS_LOOKUP_OWNER_DECISION_2026-10-14.md`. Lookup kasir `/api/v1/pos/items` dan port resolver canonical untuk writer boleh memakai otoritas Sales terbatas, tanpa tambahan Master/Inventory/Audit. Binding `/pos` hanya DEMO sintetis loopback terverifikasi, baru walk-in/pickup tanpa diskon/fee positif/override. Waktu, scope seluruh line, sesi/DENY dan privasi mengikuti keputusan tersebut. Ini bukan penerimaan penuh LOCAL-024 atau aktivasi UAT/usaha.

F4 Purchasing Core contract is **LOCKED — OWNER APPROVED** (2026-10-07): `00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md`. Read it before Purchasing work. It resolves PO submit/resubmit, mark-sent, optional non-activation RETURN projection and partial per-line/quantity reversal (F4-DEC-011A). Implementation is authorized; final verification, active UAT, commit and push await separate owner approval.

Owner decision 2026-10-08 resolves F4-DEC-009/CMD-08 with explicit company/SKU effective-dated batch/expiry policies (F4-DEC-009A). No defaults/backfill; canonical GR posting fails closed without exactly one applicable policy. See `09-runbooks/F4_LOCAL_UAT.md`. Final campaign and active DB mutation remain unauthorized.

Subsequent owner authorization on 2026-10-08 supersedes the execution restrictions above for the completed F4 verification and its source-control checkpoint. [F4 verification evidence](evidence/f4/verification-2026-10-08.md) records 850 unique Vitest cases, 46 Playwright executions, 10 orchestration checks and 65 active-runtime checks passing. The owner authorizes focused commits, normal publication to `origin/main` and waiting for final CI; a release tag and further modules remain outside this checkpoint.

Active **LOCKED AMENDMENTS** yang wajib dibaca sebelum PRD:

- `00-governance/PUBLIC_WEB_ADDENDUM_v1.0.md`
- `00-governance/MIGRATION_CUTOVER_ADDENDUM_v1.0.md`
- `00-governance/TECHNICAL_CONTRACT_ADDENDUM_v1.0.md`
- `00-governance/F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md`
- `00-governance/F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md`
- `00-governance/F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md`
- `00-governance/F2A_TRANSFER_ADDENDUM_v1.0.md`
- `00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md`

Accepted technology authority yang wajib dibaca:

- `00-governance/ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md`
- `00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md`
- `00-governance/ADR-0002_STAGING_INFRASTRUCTURE.md`
- `00-governance/GCP_STAGING_TECHNICAL_DESIGN_v1.0.md`

Untuk hal yang secara eksplisit dicakup suatu addendum, addendum tersebut **mengalahkan pernyataan lama yang bertentangan**. Untuk seluruh hal lain, dokumen locked yang sudah ada tetap authoritative. Addendum tidak boleh digunakan untuk melemahkan security, tenant isolation, canonical master, ledger, immutability, audit, atau workflow internal.

## 1. Mission

Bangun satu produk terpadu TB Putra SR yang menghubungkan public discovery dan sistem operasional multi-cabang:

`Public Website -> Public Catalog -> Product Detail -> WhatsApp Inquiry -> Store Confirmation`

kemudian diteruskan oleh staf melalui workflow canonical:

`Sales/POS -> Payment & Piutang -> Inventory -> Transfer -> Purchasing -> Delivery -> Return -> Daily Cash -> Reporting -> Master Data/Admin`

Tujuan utama bukan menyalin RootScripts dan Toqoo, melainkan menggabungkan kemampuan yang telah disetujui ke workflow tunggal dengan ledger, approval, scope, audit, dan reconciliation.

## 2. Mandatory Reading Order

### 2.1 Untuk setiap task

1. `AI_CONTEXT.md`
2. `INDEX.md`
3. `00-governance/PUBLIC_WEB_ADDENDUM_v1.0.md`
4. `00-governance/MIGRATION_CUTOVER_ADDENDUM_v1.0.md`
5. `00-governance/TECHNICAL_CONTRACT_ADDENDUM_v1.0.md`
6. `00-governance/F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md`
7. `00-governance/ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md`
8. `00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md`
9. `00-governance/ADR-0002_STAGING_INFRASTRUCTURE.md`
10. `00-governance/GCP_STAGING_TECHNICAL_DESIGN_v1.0.md`
11. `00-governance/F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md`
12. `00-governance/F2A_TRANSFER_ADDENDUM_v1.0.md`
13. `08-prd/PRD_FINAL.md`
14. Dokumen authoritative yang relevan dengan task.
15. Acceptance criterion IDs yang harus lulus.

### 2.2 Otoritas per jenis keputusan

| Jika task menyentuh | Wajib baca |
|---|---|
| Website/katalog publik, public API/data exposure, branding demo, WhatsApp inquiry | `00-governance/PUBLIC_WEB_ADDENDUM_v1.0.md` |
| Environment data, seed, legacy file, import, migration, opening balance, deployment/cutover/rollback | `00-governance/MIGRATION_CUTOVER_ADDENDUM_v1.0.md` |
| Auth/session persistence/transport, hostname-to-company trust, publication admin, DEC-001..DEC-011 | `00-governance/TECHNICAL_CONTRACT_ADDENDUM_v1.0.md` |
| Approval request/action execution, CTL-01..03, maker-checker runtime, SLA/overdue, optional expiration, DEC-F0B-01 | `00-governance/F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md` |
| Stock-adjustment state, submit/resubmit, approval projection, and event ownership | `00-governance/F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md` |
| Transfer partial dispatch/receipt, reservation timing, completion, in-transit custody, discrepancy, and event/permission reconciliation | `00-governance/F2A_TRANSFER_ADDENDUM_v1.0.md` |
| Technology stack, runtime, repository, deployment, testing architecture | `00-governance/ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md` |
| Active development/pre-UAT environment, zero-cost boundary, local PostgreSQL/Pub/Sub simulation, and cloud-provisioning prohibition | `00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md` dan `09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md` |
| GCP staging provider, service/job topology, connectivity, IAM, secrets, Cloud SQL, Pub/Sub, image flow, and provisioning dependency | `00-governance/ADR-0002_STAGING_INFRASTRUCTURE.md` dan `00-governance/GCP_STAGING_TECHNICAL_DESIGN_v1.0.md` |
| Scope, tujuan, prioritas, release | `08-prd/PRD_FINAL.md` |
| Test, observable outcome, release evidence | `07-acceptance-criteria/08-Acceptance Criteria v0.1 TB Putra SR.md` |
| Route, layout, state UI, responsive, action mapping | `06-wireframe/07-Wireframe v0.1 TB Putra SR.md` |
| Endpoint, schema API, permission, error, event | `05-api/06-Lock API v0.1 TB Putra SR.md` |
| Table, field, relation, constraint, index, ledger | `04-database/05-Lock Database v0.1 TB Putra SR.md` |
| Business behavior, approval, invariant | `03-business-rules/04-Business_Rules_v0.1_TB_Putra_SR.md` |
| Operational handoff | Dokumen terkait pada `02-workflows/` |
| Feature priority/dependency | `01-feature-matrix/02-Feature Matrix and System Blueprint v0.1 TB Putra SR.md` |
| Rationale awal | `00-decision/01-Decision_Draft_v0.1_TB_Putra_SR.md` |

Jangan mengandalkan ringkasan PRD untuk detail field atau payload. PRD mengarahkan; artefak Lock menentukan kontrak spesifik.

## 3. Non-Negotiable Invariants

Implementasi WAJIB mematuhi semua berikut:

1. UUID internal immutable; document number adalah business key terpisah dan tidak pernah digunakan ulang.
2. Posted transaction, ledger, approval action, dan audit tidak diedit atau dihapus.
3. Koreksi menggunakan void, reversal, return, adjustment, atau compensating posting yang terhubung ke origin.
4. Inventory, receivable, payable, deposit, dan cash balance berasal dari ledger; direct balance edit dilarang.
5. Posting dokumen, ledger, balance cache, audit, dan outbox commit atau rollback bersama.
6. Status berubah hanya melalui locked command/state transition, bukan generic PATCH.
7. Server adalah otoritas untuk total, tax, price resolution, credit exposure, stock, balance, state, scope, dan approval.
8. Authorization = identity x active assignment x permission x scope x state/action constraint; explicit DENY menang.
9. Company context berasal dari verified identity/context. Body tidak boleh mengganti tenant boundary.
10. Harga, discount, tax, UOM conversion, term, alamat, serta policy version yang memengaruhi histori harus disnapshot.
11. Money/quantity memakai decimal sesuai Lock Database/API; binary floating point dilarang.
12. Create/command/posting/callback kritis wajib idempotent; retry memakai key yang sama.
13. Mutable update wajib optimistic concurrency dengan `version_no` dan ETag/If-Match atau `expected_version`.
14. Aksi exception wajib actor, reason, approver, timestamp, policy version, dan audit.
15. Event ditulis melalui transactional outbox; consumer menangani at-least-once delivery dengan deduplication.
16. Data sensitif dienkripsi dan di-redact dari generic response, log, audit diff, dan export.
17. Report read-only, scope-filtered, reproducible, dan menyatakan `data_as_of`/freshness.
18. Jika dependency eksternal gagal, jangan membuat silent or partial correction; gunakan safe error dan reconciliation path.
19. Production dimulai dari database bersih: hanya system/bootstrap seed yang disetujui dan business data aktual; demo seed dilarang.

## 4. Canonical Domain Rules

### Sales/POS

- Cart tidak reserve atau issue stock.
- Cashier membutuhkan active cash session sebelum POST dari counter.
- Pickup issue stock saat sale POST.
- Delivery reserve saat confirmation/posting dan issue stock saat dispatch.
- Invoice number dibuat saat POST.
- Posted sale tidak diedit; gunakan void/reversal/return sesuai state.

### Payment dan Piutang

- Split tender diperbolehkan; payment allocation + authorized receivable harus sama dengan amount due.
- Overpayment non-cash dilarang kecuali menjadi deposit/stored value yang sah.
- Payment posted dikoreksi dengan reversal.
- Piutang memakai customer teridentifikasi, term/limit snapshot, partial allocation, dan aging dari due date.
- Return invoice kredit mengurangi outstanding sebelum cash refund.

### Inventory

- `inventory_ledger` adalah truth; `stock_balances` rebuildable.
- `available = on_hand - active_reserved`; in-transit tidak available di source/destination.
- Negative stock default BLOCK.
- UOM conversion versioned; ledger memakai base quantity.
- Opname: snapshot/count -> review -> approval -> adjustment posting.

### Transfer

- Satu Transfer ID untuk request, approval, reservation, dispatch, receipt, discrepancy, dan completion.
- Dispatch: source -> in-transit. Receipt: in-transit -> destination/quarantine.
- Partial dispatch/receipt diperbolehkan.
- Discrepancy tidak boleh auto-balance.
- Cancel hanya sebelum dispatch.

### Purchasing dan Payable

- PO tidak menambah stock atau payable.
- Goods Receipt menambah stock.
- Supplier Invoice menambah payable, bukan stock.
- Non-PO receipt adalah exception berapproval.
- 3-way match membandingkan PO, GR, dan invoice.

### Delivery

- Picking tidak issue stock; dispatch memindahkan ke delivery custody/in-transit.
- Delivered membutuhkan configured POD.
- Failed delivery tidak mengembalikan stock sampai physical RTW receipt.
- COD adalah driver custody sampai handover diterima.

### Return

- Request, physical receipt, disposition, settlement, dan close terpisah tetapi memakai satu Return ID.
- Receipt masuk quarantine; hanya Return-to-Stock yang menambah sellable inventory.
- Nilai memakai original net transaction snapshot.
- Exchange = return + linked new/replacement sale.

### Daily Cash

- Session terikat cashier/branch/counter/shift.
- Expected Cash dihitung dari opening + eligible cash-in - eligible cash-out.
- Non-cash ikut reconciliation tetapi tidak menambah physical cash.
- Close menyimpan count dan variance; tidak mengubah transaksi sumber.
- Reopen mempertahankan historical close snapshot.

### Master/Admin dan Reporting

- Canonical master tidak diduplikasi per cabang; gunakan scoped override.
- Referenced master tidak di-hard-delete.
- Critical master change memakai maker-checker/effective dating.
- Import melalui staging/validation/preview/commit.
- Reports tidak memperbaiki transaksi; perbaikan dilakukan di source module.

## 5. Locked Technical Contracts

### Database

- PostgreSQL-compatible relational database.
- 91 baseline locked tables ditambah additive tables/fields pada active amendments; gunakan canonical name, relation, constraint, index, dan state dari seluruh authority tersebut.
- UUID PK, `timestamptz` UTC, money `numeric(19,2)`, quantity `numeric(19,4)`, conversion `numeric(19,8)`, unit cost `numeric(19,6)`.
- Semua business table memiliki `company_id`; scope tambahan sesuai domain.
- Tabel mutable memakai `version_no`.
- Migration forward-only; destructive removal tidak dilakukan pada release yang sama dengan field retirement.

### API

- REST over HTTPS; JSON UTF-8; base path `/api/v1`.
- Paths plural kebab-case; JSON snake_case; UUID opaque.
- 116 baseline explicit endpoints plus locked master CRUD pattern dan additive endpoints pada active amendments.
- Cursor pagination default 25/max 100 berdasarkan effective config.
- Success/error envelopes, header, permission, idempotency, concurrency, dan event contract mengikuti Lock API.
- OpenAPI 3.1 wajib menjadi machine-readable contract.
- Breaking change membutuhkan `/api/v2`.

### UI

- Desktop web, POS desktop/tablet, dan responsive driver web.
- POS minimum 1024x768; driver minimum 360x640.
- Context selalu terlihat pada transactional screen.
- Satu dominant primary transition per screen.
- Universal loading/empty/error/approval/conflict/offline/success states wajib.
- Status tidak boleh hanya mengandalkan warna; target minimum 44x44; keyboard/focus/label/error announcement wajib.
- UI Bahasa Indonesia default dan English supported melalui translation key.

### Owner-approved canonical state/enum decisions

`DEC-001..DEC-011` are LOCKED by `TECHNICAL_CONTRACT_ADDENDUM_v1.0.md`. The addendum is authoritative where these values conflict with older Lock Database/API, workflow, Wireframe, Acceptance Criteria, Feature Matrix, or PRD summaries.

| Resource/topic | Canonical contract |
|---|---|
| `sales_orders.status` | `DRAFT, RETURNED, PENDING_APPROVAL, CONFIRMED, APPROVED, POSTED, LOCKED, CANCELLED, VOID` |
| Sales returned-for-revision | Persist `RETURNED`; SAL-04 may edit and SAL-05 may reconfirm |
| Transfer returned-for-revision | Under the later F2-A Transfer Addendum, persist `REQUESTED` plus linked approval `RETURNED`; expose `RETURNED` as the effective workflow label, permit guarded revision, and create a superseding request |
| `purchase_orders.status` | `DRAFT, REQUESTED, RETURNED, APPROVED, PARTIAL_RECEIVED, RECEIVED, CLOSED, CANCELLED` |
| `stock_opnames.status` | `DRAFT, COUNTING, REVIEW, PENDING_APPROVAL, APPROVED, POSTED, CANCELLED`; `POSTED` is terminal and workflow `CLOSED` is display wording only |
| `sales_returns.status` | `DRAFT, REQUESTED, APPROVED, RECEIVING, PARTIAL_RECEIVED, RECEIVED, POSTED, SETTLED, CLOSED, REJECTED, CANCELLED` |
| Sales-return workflow labels | `SUBMITTED`, approval/waiting/inspection/disposition/settlement progress, `COMPLETED`, and `REVERSED` map to canonical state plus underlying approval/line/settlement/correction facts as specified in the addendum |
| PO workflow aliases | `PENDING_APPROVAL→REQUESTED`, `PARTIALLY_RECEIVED→PARTIAL_RECEIVED`, `FULLY_RECEIVED→RECEIVED`; `SENT` is audited metadata/event, not PO status |
| Sales aggregate labels | Fulfillment, partial delivery, completion, and return labels are derived read-model values, not `sales_orders.status` |
| `stock_reservations.status` | `ACTIVE, PARTIAL, CONSUMED, RELEASED, EXPIRED, CANCELLED`; no persisted `PENDING`; `PARTIALLY_CONSUMED` is a display alias for `PARTIAL` |

Do not reintroduce an older alias as a database/API enum. Status changes remain explicit commands; derived labels must retain their canonical source IDs and freshness.

### Owner-approved F0-A closeout decisions

- `DEC-F0A-OWNER-01`: `SYSTEM_ADMIN` adalah canonical protected owner-equivalent untuk continuity F0-A. Jangan membuat role `OWNER`. Minimal satu pengguna `SYSTEM_ADMIN` yang aktif, usable, memiliki effective company `ALLOW`, dan tidak terkena company `DENY` harus selalu tersisa. Deactivation, role/scope removal, conflicting DENY, atau permission stripping yang membuat jumlahnya nol wajib gagal atomically dan server-side; generic permission replacement terhadap `SYSTEM_ADMIN` dilarang.
- `DEC-F0A-OWNER-02`: role, permission-effective, scope, MFA/security, dan account-security change wajib revoke affected sessions, refresh families, dan token lineage secara atomik, lalu require reauthentication. Old access/refresh/CSRF state tidak boleh mengembalikan authority. Tidak ada additive CSRF replacement-token protocol; login baru membuat session dan CSRF state baru.

Kedua keputusan ini adalah narrow limited override dalam Technical Contract Addendum. Mereka menyelesaikan ambiguity AC-ADM-01-03/04 dan TECH-AC-AUTH-007 hanya untuk perilaku F0-A yang disebutkan; contract lain tetap unchanged.

### Owner-approved F0-B approval execution decision

- `DEC-F0B-01`: `approval_policy_steps.sla_minutes` hanya menentukan SLA/indikator overdue dan tidak mengubah status. Request tetap `PENDING` atau `IN_REVIEW` setelah SLA breach dan checker boleh bertindak selama request belum expired. Automatic expiration memakai optional versioned policy value `expires_after_minutes`; null berarti tidak ada expiration. Deadline menghasilkan terminal `EXPIRED` secara fail-closed, tidak pernah mengaktifkan/mengubah subject, dan wajib menulis audit serta outbox `approval.expired` secara atomik.

Kontrak exact approval request/action, CTL-01..03, subject adapter, expiration race, authorization, audit, outbox, dan evidence berada pada `F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md`. Implementasi F0-B telah selesai dan ACCEPTED/LOCKED berdasarkan persetujuan implementasi terpisah serta evidence `evidence/f0-b/`; addendum dan acceptance ini tidak mengotorisasi F1-A.

### Owner-approved F1-A product master decisions

- `DEC-F1A-01`: conversion SKU-unit adalah immutable effective-dated revision; base factor `1.00000000` dibuat atomik bersama SKU dan tidak memerlukan approval, sedangkan alternate create/supersede/allow-flag/deactivate memerlukan maker-checker.
- `DEC-F1A-02`: barcode adalah string dalam satu namespace company-wide lintas SKU dan SKU-unit; claim append-only/permanent, tanpa alias atau reuse, dan dijamin PostgreSQL saat concurrency.
- `DEC-F1A-03`: name memakai NFC + trim + collapse whitespace; code/SKU trim + uppercase; barcode outer trim only.
- `DEC-F1A-04`: `units.decimal_scale` adalah `0..4` dan canonical quantity tidak melebihi `numeric(19,4)`.

Kontrak exact dan limited override F1-A berada pada `F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md`; acceptance evidence berada pada `evidence/f1-a/`.

### Owner-approved F2-A.3 stock-adjustment decisions

- `DEC-F2A3-01`: persisted adjustment states are exactly `DRAFT, PENDING_APPROVAL, APPROVED, POSTED, CANCELLED`; terminal non-approval outcomes remain separate F0-B approval states and have zero subject/version/stock effect.
- `DEC-F2A3-02`: the explicit submit command creates the initial or superseding approval request atomically. Only `REJECTED`/`RETURNED` permit same-document revision and resubmission; `CANCELLED`/`EXPIRED` permit only domain cancellation and a future new document.
- `DEC-F2A3-03`: request uses `approval.requested`; final activation emits `inventory.adjustment.approved` without stock effect; posting alone emits `inventory.adjustment.posted`.

The exact narrow override is `F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md`. It does not alter generic F0-B behavior or authorize F2-A.4.

### Owner-approved F2-A.5 transfer decisions

- `DEC-F2A5-01`: partial dispatch persists `SHIPPED`; repeat dispatch remains `SHIPPED`; final dispatch produces `IN_TRANSIT`; receiving starts only after dispatch obligation is complete.
- `DEC-F2A5-02`: request creates no reservation. Final CTL-03 approval atomically activates `APPROVED` and source reservations. F0-B non-approved outcomes have zero subject/stock effect; `RETURNED` is a derived workflow label, not a persisted transfer mutation.
- `DEC-F2A5-03`: `RECEIVED -> COMPLETED` is an explicit idempotent reconciliation-only TRF-09 command with no stock movement.
- `DEC-F2A5-04`: ordinary dispatch/receipt uses exact zero-sum paired `TRANSFER_OUT`/`TRANSFER_IN` postings through the company virtual `IN_TRANSIT` location.
- `DEC-F2A5-05`: discrepancy evidence is reasoned, approval-controlled, blocks completion, and may mutate custody only through explicit approved resolution; physical transfer return remains out of scope.

The exact narrow override and additive F2-A.2 compatibility contract are `F2A_TRANSFER_ADDENDUM_v1.0.md`. They do not modify generic F0-B behavior or authorize F2-A.5 implementation without a separate owner instruction.

## 6. Scope and Priority Discipline

- Feature Matrix mempunyai 119 capability: 85 P0, 31 P1, 3 P2.
- P0 adalah release blocker.
- P1 wajib untuk pilot kecuali ada exception bertanda tangan, expiry, dan workaround.
- P2 masuk hardening/backlog sesuai rencana.
- Jangan menaikkan scope dari P2/P3 menjadi P0 tanpa change request.
- **Public Website dan Public Product Catalog termasuk v0.1** sesuai `PUBLIC_WEB_ADDENDUM_v1.0.md`.
- Customer login, cart, online checkout/payment, marketplace, dan full e-commerce tetap di luar v0.1.
- Full General Ledger, native mobile app, dan offline posting tetap di luar v0.1.
- Migration/cutover dari RootScripts/Toqoo dan production data hygiene adalah deployment gate v0.1 sesuai `MIGRATION_CUTOVER_ADDENDUM_v1.0.md`.

## 7. CONFIG Discipline

Ada 28 configuration IDs pada Acceptance Criteria section 9: `CFG-01..14` dan `API-CFG-01..14`.

Rules:

1. Jangan hard-code nilai CONFIG ke domain logic.
2. Simpan nilai, scope, effective_from/effective_to, owner/approver, dan version bila relevan.
3. Unit/integration tests boleh memakai fixture baseline yang disebutkan dokumen.
4. Production/pilot tidak boleh memakai placeholder untuk P0-dependent config.
5. Jika task bergantung pada nilai yang belum ada, implementasikan configuration mechanism dan test boundary; tandai keputusan bisnis yang masih diperlukan.
6. Perubahan CONFIG tidak boleh mengubah state name, permission semantics, transaction boundary, error code, atau resource identity.

## 8. Technology Decisions

ADR-0001 is **ACCEPTED**. Its LOCKED architecture is:

- TypeScript modular monolith in a pnpm/Turborepo monorepo.
- Separate Next.js App Router applications for `public-web` and `operations-web`, with shared accessible presentation packages and a generated API client.
- Supported Node.js LTS, with Node.js 24 LTS as the baseline; NestJS using the Fastify adapter for the API.
- PostgreSQL-compatible canonical database, baseline PostgreSQL 17, Kysely with `node-postgres`, and immutable SQL-first forward-only migrations.
- Contract-first OpenAPI 3.1 under `/api/v1`; framework output is checked against the contract and does not replace it.
- Application-owned access/session/refresh-token implementation under the active Technical Contract Addendum.
- PostgreSQL transactional outbox, separate dispatcher, managed task worker abstraction, and event-ID deduplication.
- Provider-neutral object storage with quarantine, validation, malware scanning, signed access, and lifecycle control.
- Server-approved HTML/PDF templates with Playwright/Chromium; browser/thermal/dot-matrix compatibility remains subject to device acceptance.
- Vitest, real PostgreSQL/Testcontainers, React Testing Library, Playwright, axe, and k6 evidence layers.
- OCI deployables, infrastructure as code, structured JSON telemetry, OpenTelemetry, and separate immutable audit.

The following remain `CONFIG`: exact package patches, actual supported PostgreSQL 17 minor compatibility, staging project/billing boundary, custom hostnames/DNS, exact IAM principals, monitoring notification channel, CI workload-identity principal, provider-specific restore command/procedure, auth TTLs and rate limits, cache/worker schedules, file limits/retention, and printer/device matrix. Cloud SQL sizing/storage/availability, backup/PITR, staging RPO/RTO, Cloud Run sizing, Pub/Sub parameters, and monitoring thresholds are locked as **future** staging defaults by STG-7D but are not active infrastructure. GCP Jakarta, Cloud Run, Cloud SQL PostgreSQL, Pub/Sub, and staging/production isolation remain accepted future design; the active pre-UAT environment is local and zero-cloud-cost. STG-6C remains prohibited. Production/official hosting and all production values remain deferred pending client review/UAT and approval.

`ADR-TBD-01` is **RESOLVED — LOCKED**. Musa Abdullah Muhammad is the primary accountable Technical Owner and development/staging/pilot primary on-call. He approves technical ADR changes, DB/API/security/runtime contract changes, production migrations and rollback plans, unresolved technical blockers, deployments to staging/pilot/production, and development/pilot incident escalation.

Production backup/on-call rotation is future `ADR-TBD-03` and must be defined before production go-live if additional coverage is required. Until explicitly recorded, do not assume any additional maintainer, backup, delegate, or on-call participant. This future item does not block F0-A.

F0-A Secure Tenant Context Spine is **ACCEPTED / LOCKED**. Treat its database/API/security/runtime boundary and evidence under `evidence/f0-a/` as the completed foundation baseline. Do not extend it into later product, public-catalog, migration, or operational modules without a new explicit authorization.

Technology choices may not change PostgreSQL-compatible semantics, `/api/v1`, OpenAPI 3.1, route/screen contracts, canonical states, permission/scope behavior, atomicity, or Acceptance Criteria.

## 9. Required Workflow for Every Coding Task

### Step 1 — Inspect

- Baca repository instructions dan current code.
- Baca PRD serta artefak authoritative task.
- Temukan requirement IDs, endpoint IDs, table names, screen IDs, command IDs, dan criterion IDs terkait.
- Periksa perubahan lokal; jangan menimpa pekerjaan user yang tidak terkait.

### Step 2 — State the contract

Sebelum edit, rangkum secara singkat:

- scope dan non-scope;
- authoritative sources;
- state transition;
- permission/scope;
- atomic write/effect;
- idempotency/concurrency;
- acceptance evidence.

### Step 3 — Implement vertical slice

- Mulai dari migration/schema bila data contract berubah.
- Implement server authorization dan validation sebelum mengandalkan UI.
- Gunakan locked command, transaction boundary, audit, dan outbox.
- Implement API/OpenAPI dan error contract.
- Implement UI states/action mapping.
- Tambahkan tests dengan stable Acceptance Criteria IDs.

### Step 4 — Verify

Minimum verification untuk mutation:

- allowed role + scope succeeds;
- missing permission and wrong scope fail without leak;
- invalid state fails;
- stale version fails;
- identical idempotent replay returns original result;
- same key/different body fails;
- injected intermediate failure rolls back all writes;
- ledger/cache/document reconcile;
- audit/outbox exist exactly as required;
- UI handles success, validation, approval, conflict, timeout, and safe retry.

### Step 5 — Report

Laporkan:

- files changed;
- requirement/criterion IDs fulfilled;
- migrations and compatibility impact;
- tests executed and results;
- remaining CONFIG/TBD/conflict;
- safe next slice.

Jangan menyatakan selesai hanya karena UI terlihat benar atau happy-path test lulus.

## 10. Coding Guardrails

### MUST

- Reuse canonical names from Lock Database/API.
- Enforce security at service/API boundary.
- Use database transaction for atomic posting.
- Derive projections from canonical records/ledgers.
- Preserve historical snapshot and origin linkage.
- Generate/propagate `request_id`, correlation, and posting/event identifiers.
- Redact sensitive values before log/audit/export.
- Make retries deterministic.
- Add negative tests and reconciliation assertions.
- Update OpenAPI, migration, test trace, and documentation together when contract changes.

### MUST NOT

- Create a second balance or source of truth.
- Trust client totals, price, cost, scope, approval, or status.
- Change status with generic CRUD.
- Hard-delete referenced master or transaction history.
- Reuse document numbers.
- Auto-balance discrepancy or silently repair partial failure.
- Let System Admin automatically inherit business approvals.
- Store secrets in source, logs, payload fixtures, or generic settings.
- Add endpoints/tables/states because they seem convenient without impact review.
- Treat a notification as approval.

## 11. Conflict and Change Protocol

Jika requirement tidak konsisten:

1. Identify exact file, section, and IDs.
2. Determine whether conflict concerns product scope, business rule, DB, API, UI, or acceptance.
3. Apply the most specific locked authority for that concern.
4. Never weaken security, ledger integrity, immutability, or tenant isolation.
5. If unresolved, stop only the affected implementation path; create a concise decision request with options and impacts.
6. After decision, update all affected artifacts, changelog, migrations, OpenAPI, and tests.

Do not resolve a specification conflict only in code or a private comment.

## 12. Definition of Done for AI Agent

A task is complete only when:

- requested behavior is implemented end-to-end;
- applicable P0 acceptance tests and negative paths pass;
- data/API/UI names match locked documents;
- state, permission, scope, idempotency, concurrency, audit, and outbox are handled;
- ledger/projection reconciliation passes when money or stock is affected;
- responsive/accessibility requirements pass for affected screens;
- no unrelated user changes are overwritten;
- docs/OpenAPI/migration/runbook are updated when required;
- unresolved CONFIG or technical choice is clearly reported.

## 13. Suggested Task Prompt Format

Use this template when assigning coding work:

```text
Read AI_CONTEXT.md, INDEX.md, all active governance amendments, and PRD_FINAL.md first.

Implement: <one vertical slice or requirement IDs>.
Primary references: <Business Rule IDs, tables, API/command IDs, screen IDs, Acceptance Criteria IDs>.
Scope: <included behavior>.
Non-scope: <excluded behavior>.
Configuration snapshot: <CFG IDs and test values, if relevant>.

Inspect the repository before selecting implementation patterns. Preserve unrelated changes.
Implement schema/API/UI/tests as required, verify permission/scope/state/idempotency/concurrency/atomicity/audit/outbox/reconciliation, and report evidence plus remaining decisions.
```

## 14. Current implementation authorization boundary

F0-A Secure Tenant Context Spine telah selesai dan **ACCEPTED / LOCKED**. Baseline ini mencakup repository/CI/test scaffold, organization context, identity/session/MFA, RBAC dan scope dengan DENY-wins, hostname boundary, optimistic concurrency, idempotency, audit, transactional outbox, bootstrap control, serta UI login/context/admin yang disetujui.

F0-B Approval Execution Spine telah selesai dan **ACCEPTED / LOCKED**. Baseline ini mencakup approval database/permission foundation, generic request service dan subject-adapter boundary, `CTL-01..03`, immutable policy/proposal snapshots, maker-checker, multi-step/min-approval execution, atomic subject activation, SLA/expiry worker, serta `/approvals` UI. Evidence final berada pada `evidence/f0-b/`. Jangan mengubah F0-A/F0-B yang locked dan jangan memulai F1-A Product/SKU/UOM, pricing, public catalog, legacy import, Sales/POS, inventory ledger, Transfer, Purchasing, Delivery, Return, Daily Cash, Reporting, atau production deployment sampai ada persetujuan eksplisit baru. Setiap perbaikan baseline locked harus tetap sempit, memiliki evidence regresi, dan mengikuti change protocol.

F1-A Canonical Product / SKU / UOM Master Spine telah selesai dan **ACCEPTED / LOCKED**. Baseline ini mencakup Category/Brand/Unit, Product/SKU dengan mandatory base SKU-unit, immutable effective-dated alternate conversion melalui F0-B maker-checker, permanent company-wide barcode registry, consolidated `/api/v1/master/...` OpenAPI/client, serta operations UI `/master/products`, `/master/products/{productId}`, dan `/master/reference`. Evidence final berada pada `evidence/f1-a/`. Jangan mengubah F0-A/F0-B/F1-A yang locked dan jangan memulai pricing, public catalog/publication, legacy import, inventory, POS/Sales, Purchasing, Delivery, Return, Daily Cash, Reporting, atau production deployment sampai ada persetujuan eksplisit baru.

F2-A Inventory & Warehouse Transfer Spine telah selesai dan **ACCEPTED / LOCKED**. Baseline ini mencakup immutable inventory ledger, canonical stock-balance projection, stock adjustment, stock opname, approval-time transfer reservation, exact paired dispatch/receipt melalui custody `IN_TRANSIT`, discrepancy resolution, scoped read/reconciliation API, generated client, serta Operations UI `/inventory/stock`, `/inventory/ledger`, `/inventory/adjustments`, `/inventory/opname`, dan `/inventory/transfers`. Evidence final berada pada `evidence/f2-a/`. Jangan mengubah F0-A/F0-B/F1-A/F2-A yang locked atau memulai Purchasing, POS/Sales, pricing, public catalog/publication, physical transfer return, maupun production deployment tanpa persetujuan eksplisit baru.

---

_End of AI_CONTEXT.md — read this file again whenever a new agent or session starts._
