# TB Putra SR - Implementation Documentation Package v0.1

Paket ini adalah source of truth berbasis Markdown untuk perencanaan, prompting, coding, pengujian, migrasi, dan release TB Putra SR Unified Retail & Distribution System.

## Mandatory Reading Order

1. [AI_CONTEXT.md](<AI_CONTEXT.md>) - aturan kerja untuk AI/coding agent.
2. [PUBLIC_WEB_ADDENDUM_v1.0.md](<00-governance/PUBLIC_WEB_ADDENDUM_v1.0.md>) - locked amendment untuk website publik, katalog, branding demo, dan WhatsApp inquiry.
3. [MIGRATION_CUTOVER_ADDENDUM_v1.0.md](<00-governance/MIGRATION_CUTOVER_ADDENDUM_v1.0.md>) - locked amendment untuk legacy import, demo/production data, opening balance, migration, dan cutover.
4. [TECHNICAL_CONTRACT_ADDENDUM_v1.0.md](<00-governance/TECHNICAL_CONTRACT_ADDENDUM_v1.0.md>) - active locked delta untuk auth/session, tenant hostname, publication administration, DEC-001..DEC-011, serta DEC-F0A-OWNER-01/02.
5. [F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md](<00-governance/F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md>) - active locked additive contract untuk approval execution, CTL-01..03, dan DEC-F0B-01 SLA/expiration.
6. [F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md](<00-governance/F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md>) - active locked additive contract untuk Product/SKU/UOM, revisioned conversions, dan permanent barcode namespace.
7. [F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md](<00-governance/F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md>) - active locked narrow override untuk state separation, submit/resubmit, dan event stock adjustment.
8. [F2A_TRANSFER_ADDENDUM_v1.0.md](<00-governance/F2A_TRANSFER_ADDENDUM_v1.0.md>) - active locked reconciliation untuk partial dispatch/receipt, reservation, completion, paired in-transit posting, dan discrepancy transfer.
9. [ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md](<00-governance/ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md>) - accepted technology/runtime architecture.
10. [ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md](<00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md>) - active/locked zero-out-of-pocket-cloud-cost policy; local pre-UAT adalah target aktif dan STG-6C dilarang.
11. [ADR-0002_STAGING_INFRASTRUCTURE.md](<00-governance/ADR-0002_STAGING_INFRASTRUCTURE.md>) - accepted future GCP staging architecture decision; not provisioned dan tanpa provisioning authority.
12. [GCP_STAGING_TECHNICAL_DESIGN_v1.0.md](<00-governance/GCP_STAGING_TECHNICAL_DESIGN_v1.0.md>) - future provider-specific STG-6B topology, identity, connectivity, secrets, dan provisioning dependency design.
13. [STAGING_CONFIGURATION_DECISION_PACK_v1.0.md](<00-governance/STAGING_CONFIGURATION_DECISION_PACK_v1.0.md>) - approved/locked future cloud-staging defaults; owner-supplied configuration tetap CONFIG/TBD dan bukan provisioning authority.
14. [PRD_FINAL.md](<08-prd/PRD_FINAL.md>) - scope produk, requirement, dependency, dan release gate.
15. Baca dokumen authoritative yang relevan pada indeks di bawah.
16. Tautkan implementasi serta test evidence ke ID yang dikunci.

## Source of Truth by Concern

Laporan stok DEMO quantity-only mengikuti [STOCK_DEMO_REPORT_ADDENDUM_v1.0.md](00-governance/STOCK_DEMO_REPORT_ADDENDUM_v1.0.md), owner approved 14 Oktober 2026. Berlaku hanya implementasi/pengujian lokal terisolasi; tidak memberi izin publikasi source, UAT atau grant usaha.

Purchasing Core work must additionally read [F4 Purchasing Core Addendum v1.0](00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md), **LOCKED — OWNER APPROVED** on 2026-10-07. It supplies additive PO commands, sent evidence, non-activation RETURN projection, partial per-line/quantity receipt reversal (F4-DEC-011A) and dependency boundaries. Implementation is authorized; final verification and source-control publication await separate owner approval.

F4-DEC-009A (owner approved 2026-10-08) resolves the batch/expiry configuration gate. Local preparation is documented in [F4 local UAT](09-runbooks/F4_LOCAL_UAT.md); execution requires the separate verification/active-UAT approval.

Subsequent owner approval on 2026-10-08 authorized the completed verification and active local UAT recorded in [F4 verification evidence](evidence/f4/verification-2026-10-08.md). The current source-control checkpoint authorizes focused commits, normal push to `origin/main` and final CI inspection; it does not authorize a release tag or another module.

| Concern | Authority |
|---|---|
| Website/katalog publik, public API/data exposure, branding demo, WhatsApp inquiry | Public Website Integration Addendum v1.0 |
| Environment/seed, legacy import, migration, opening balances, reconciliation, cutover/rollback | Migration & Cutover Addendum v1.0 |
| Auth/session persistence and transport, protected `SYSTEM_ADMIN` continuity, affected-session reauthentication, trusted hostname resolution, protected publication API, DEC-001..DEC-011 state/enum resolution | Technical Contract Addendum v1.0 |
| Approval request/action execution, CTL-01..03, maker-checker runtime, SLA/overdue, optional expiration, and `DEC-F0B-01` | F0-B Approval Execution Addendum v1.0 |
| Product/SKU/UOM revisions, normalization, company-wide permanent barcode namespace, F1-A API/UI boundary, and `DEC-F1A-01..04` | F1-A Product Master Addendum v1.0 |
| Stock-adjustment state separation, submit/resubmit, approval outcome projection, and `DEC-F2A3-01..03` | F2-A Stock Adjustment Addendum v1.0 |
| Transfer partial dispatch/receipt, approval-time reservation, completion, paired in-transit posting, discrepancy, and `DEC-F2A5-01..05` | F2-A Transfer Addendum v1.0 |
| Technology stack, runtime/deployment architecture, repository and testing model | ADR-0001 — Technology Stack & Runtime Architecture |
| Active local pre-UAT environment, zero-cloud-cost boundary, Pub/Sub emulator, local recovery simulation, and STG-6C prohibition | Zero-Cost Local Pre-UAT Policy v1.0 and Local Pre-UAT Staging Simulation runbook |
| GCP staging provider, topology, exposure, IAM, secrets, database, Pub/Sub, image flow, and provisioning dependency design | ADR-0002 and GCP Staging Technical Design v1.0 |
| Approved future cloud-staging sizing, backup/recovery, Cloud Run, Pub/Sub, monitoring, generated-URL binding, and pending owner-supplied cloud values | STG-7D Staging Configuration Decision Pack v1.0; future design only and STG-6C remains unauthorized |
| Product scope, goals, priority, release | PRD Final |
| F4 Purchasing Core commands, PO RETURN projection, sent evidence, GR correction, numbering and Finance boundaries | F4 Purchasing Core Addendum v1.0; only its explicit limited overrides supersede older text |
| Observable behavior and test evidence | Acceptance Criteria |
| Screen, route, UI state, responsive behavior | Wireframe |
| Endpoint, payload, permission, error, event | Lock API |
| Table, field, relation, constraint, ledger | Lock Database |
| Business invariant, approval, rule precedence | Business Rules |
| Actor flow and operational handoff | Workflow per Modul |
| Feature existence, origin, priority, dependency | Feature Matrix |
| Initial decision rationale | Decision Draft |

Untuk topik yang secara eksplisit dicakup active amendments, addendum terkait mengalahkan pernyataan lama yang bertentangan—termasuk PRD `NG-08` untuk public website, definisi state/enum yang secara spesifik ditetapkan oleh DEC-001..DEC-011, pemisahan SLA/expiration yang ditetapkan DEC-F0B-01, kontrak Product/SKU/UOM dan barcode yang ditetapkan DEC-F1A-01..04, serta transfer reconciliation yang ditetapkan DEC-F2A5-01..05. ADR-0001 authoritative hanya untuk pilihan teknologi/runtime dan tidak dapat mengubah perilaku produk. Untuk hal lain, authority lama tetap berlaku. Security, tenant isolation, ledger integrity, posted-data immutability, server authorization, dan audit tidak dapat dikalahkan oleh konfigurasi atau UI. Jika dua artefak locked benar-benar bertentangan di luar override tersebut, hentikan bagian terdampak dan ajukan change request; jangan memilih diam-diam.

## Generated Project Documents

| Document | File | Purpose |
|---|---|---|
| Coding Agent Instructions | [AGENTS.md](<AGENTS.md>) | Persistent repository entry point untuk Codex |
| AI Context | [AI_CONTEXT.md](<AI_CONTEXT.md>) | Session entry point dan coding guardrails |
| Public Website Integration Addendum v1.0 | [PUBLIC_WEB_ADDENDUM_v1.0.md](<00-governance/PUBLIC_WEB_ADDENDUM_v1.0.md>) | Limited override dan implementation contract untuk public website |
| Migration & Cutover Addendum v1.0 | [MIGRATION_CUTOVER_ADDENDUM_v1.0.md](<00-governance/MIGRATION_CUTOVER_ADDENDUM_v1.0.md>) | Legacy file import, data hygiene, opening balance, reconciliation, dan production cutover |
| Technical Contract Addendum v1.0 | [TECHNICAL_CONTRACT_ADDENDUM_v1.0.md](<00-governance/TECHNICAL_CONTRACT_ADDENDUM_v1.0.md>) | Active locked additive/limited override contract untuk Gate 0 technical gaps, canonical state decisions, dan F0-A owner closeout |
| F0-B Approval Execution Addendum v1.0 | [F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md](<00-governance/F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md>) | Active locked additive/limited override contract untuk approval execution, CTL-01..03, dan DEC-F0B-01 |
| F1-A Product Master Addendum v1.0 | [F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md](<00-governance/F1A_PRODUCT_MASTER_ADDENDUM_v1.0.md>) | Active locked additive/limited override contract untuk DEC-F1A-01..04 dan Product/SKU/UOM spine |
| F2-A Stock Adjustment Addendum v1.0 | [F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md](<00-governance/F2A_STOCK_ADJUSTMENT_ADDENDUM_v1.0.md>) | Active locked narrow override untuk DEC-F2A3-01..03 dan F2-A.3 stock-adjustment workflow |
| F2-A Transfer Addendum v1.0 | [F2A_TRANSFER_ADDENDUM_v1.0.md](<00-governance/F2A_TRANSFER_ADDENDUM_v1.0.md>) | Active locked narrow reconciliation untuk DEC-F2A5-01..05 dan F2-A.5 transfer workflow |
| ADR-0001 — Technology Stack & Runtime Architecture | [ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md](<00-governance/ADR-0001_TECHNOLOGY_STACK_RUNTIME_ARCHITECTURE.md>) | Accepted TypeScript modular-monolith architecture and runtime/deployment boundaries |
| Zero-Cost Local Pre-UAT Policy v1.0 | [ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md](<00-governance/ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md>) | Active/locked local pre-UAT boundary; prohibits STG-6C and all billable cloud provisioning until new explicit Technical Owner authorization |
| ADR-0002 — Staging Infrastructure | [ADR-0002_STAGING_INFRASTRUCTURE.md](<00-governance/ADR-0002_STAGING_INFRASTRUCTURE.md>) | Accepted GCP/Jakarta/Cloud Run/Cloud SQL/Pub/Sub future staging architecture; not provisioned and does not authorize provisioning |
| GCP Staging Technical Design v1.0 | [GCP_STAGING_TECHNICAL_DESIGN_v1.0.md](<00-governance/GCP_STAGING_TECHNICAL_DESIGN_v1.0.md>) | STG-6B future provider-specific service/job, connectivity, IAM, secret, Cloud SQL, Pub/Sub, image, and provisioning design; no resources created |
| STG-7D Staging Configuration Decision Pack v1.0 | [STAGING_CONFIGURATION_DECISION_PACK_v1.0.md](<00-governance/STAGING_CONFIGURATION_DECISION_PACK_v1.0.md>) | Approved/locked future Cloud SQL, backup/PITR, Cloud Run, Pub/Sub, monitoring, IAM-boundary, and generated-URL defaults; exact owner inputs remain CONFIG/TBD and STG-6C remains unauthorized |
| PRD Final v0.1 | [PRD_FINAL.md](<08-prd/PRD_FINAL.md>) | Implementation-ready product baseline |
| Staging Database Migration Failure Recovery Runbook | [STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md](<09-runbooks/STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md>) | Provider-neutral containment, forward-fix/restore decision, escalation, and evidence procedure for failed `db:release` |
| Local Pre-UAT Staging Simulation | [LOCAL_PRE_UAT_STAGING_SIMULATION.md](<09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md>) | Local PostgreSQL 17/Pub/Sub-emulator topology, ZERO-COST-3 start/status/stop procedure, recovery drill, and later E2E targets; Docker-native orchestration verification pending |

## Operational Runbooks

F2-A additive closure source audit and implementation record: [closure-implementation.md](evidence/f2-a/closure-implementation.md). Verification is deferred pending owner approval; historical accepted evidence is unchanged.

| Runbook | Scope | Status |
|---|---|---|
| [Staging Database Migration Failure Recovery](<09-runbooks/STAGING_DATABASE_MIGRATION_FAILURE_RECOVERY.md>) | Failed staging `db:release`/`db:verify`; no provider-specific restore command | ACTIVE |
| [Local Pre-UAT Staging Simulation](<09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md>) | Zero-cost local runtime topology, PostgreSQL 17, Pub/Sub emulator, deterministic startup/status/stop, recovery drill, E2E targets, and evidence classification | ZERO-COST-3 ORCHESTRATION IMPLEMENTED — DOCKER-NATIVE VERIFICATION PENDING |
| [F2-A Local Inventory UAT](09-runbooks/F2A_LOCAL_UAT.md) | Explicit inventory authority, four F0-B policies, virtual custody, isolated maker-checker verification and replay | IMPLEMENTATION ONLY — OWNER APPROVAL REQUIRED BEFORE EXECUTION |

## Public Web Reference Assets

| Asset | File | Usage |
|---|---|---|
| Existing public demo homepage | [demo-homepage-public.png](<assets/public-web/demo-homepage-public.png>) | Baseline arah visual website publik; bukan production image |
| Supplied Putra SR logo | [logo-putra-sr.png](<assets/public-web/logo-putra-sr.png>) | Reference brand asset sampai ada approved replacement |

Reference assets hanya mengarahkan public-facing design. Internal operational UI tetap mengikuti Wireframe v0.1.

## Source Document Index

| No. | Document | Markdown | Source Pages | Method |
|---:|---|---|---:|---|
| 1 | Decision Draft v0.1 - Integrasi Sistem TB. Putra SR | [01-Decision_Draft_v0.1_TB_Putra_SR.md](<00-decision/01-Decision_Draft_v0.1_TB_Putra_SR.md>) | 10 | PDF geometry and table reconstruction |
| 2 | Feature Matrix and System Blueprint v0.1 - TB Putra SR | [02-Feature Matrix and System Blueprint v0.1 TB Putra SR.md](<01-feature-matrix/02-Feature Matrix and System Blueprint v0.1 TB Putra SR.md>) | 22 | PDF geometry and table reconstruction |
| 3 | Workflow per Modul v0.1 - Sales / POS | [03-A-Workflow_Per_Modul_v0.1_Sales_POS_TB_Putra_SR.md](<02-workflows/03-A-Workflow_Per_Modul_v0.1_Sales_POS_TB_Putra_SR.md>) | 10 | PDF geometry and table reconstruction |
| 4 | Workflow per Modul v0.1 - Payment & Piutang | [03-B-Workflow_Per_Modul_v0.1_Payment_Piutang_TB_Putra_SR.md](<02-workflows/03-B-Workflow_Per_Modul_v0.1_Payment_Piutang_TB_Putra_SR.md>) | 17 | PDF geometry and table reconstruction |
| 5 | Workflow per Modul v0.1 - Inventory | [03-C-Workflow_Per_Modul_v0.1_Inventory_TB_Putra_SR.md](<02-workflows/03-C-Workflow_Per_Modul_v0.1_Inventory_TB_Putra_SR.md>) | 16 | PDF geometry and table reconstruction |
| 6 | Workflow per Modul v0.1 - Purchasing | [03-D-Workflow_Per_Modul_v0.1_Purchasing_TB_Putra_SR.md](<02-workflows/03-D-Workflow_Per_Modul_v0.1_Purchasing_TB_Putra_SR.md>) | 12 | PDF geometry and table reconstruction |
| 7 | Workflow per Modul v0.1 - Delivery | [03-E-Workflow_Per_Modul_v0.1_Delivery_TB_Putra_SR.md](<02-workflows/03-E-Workflow_Per_Modul_v0.1_Delivery_TB_Putra_SR.md>) | 12 | PDF geometry and table reconstruction |
| 8 | Workflow per Modul v0.1 - Return | [03-F-Workflow_Per_Modul_v0.1_Return_TB_Putra_SR.md](<02-workflows/03-F-Workflow_Per_Modul_v0.1_Return_TB_Putra_SR.md>) | 13 | PDF geometry and table reconstruction |
| 9 | Workflow per Modul v0.1 - Daily Cash | [03-G-Workflow_Per_Modul_v0.1_Daily_Cash_TB_Putra_SR.md](<02-workflows/03-G-Workflow_Per_Modul_v0.1_Daily_Cash_TB_Putra_SR.md>) | 11 | PDF geometry and table reconstruction |
| 10 | Workflow per Modul v0.1 - Reporting | [03-H-Workflow_Per_Modul_v0.1_Reporting_TB_Putra_SR.md](<02-workflows/03-H-Workflow_Per_Modul_v0.1_Reporting_TB_Putra_SR.md>) | 11 | PDF geometry and table reconstruction |
| 11 | Workflow per Modul v0.1 - Master Data / Admin | [03-I-Workflow_Per_Modul_v0.1_Master_Data_Admin_TB_Putra_SR.md](<02-workflows/03-I-Workflow_Per_Modul_v0.1_Master_Data_Admin_TB_Putra_SR.md>) | 11 | PDF geometry and table reconstruction |
| 12 | Business Rules v0.1 - TB Putra SR | [04-Business_Rules_v0.1_TB_Putra_SR.md](<03-business-rules/04-Business_Rules_v0.1_TB_Putra_SR.md>) | 16 | Existing structured Markdown |
| 13 | Lock Database v0.1 - TB Putra SR | [05-Lock Database v0.1 TB Putra SR.md](<04-database/05-Lock Database v0.1 TB Putra SR.md>) | 58 | Existing structured Markdown |
| 14 | Lock API v0.1 - TB Putra SR | [06-Lock API v0.1 TB Putra SR.md](<05-api/06-Lock API v0.1 TB Putra SR.md>) | 26 | Existing structured Markdown |
| 15 | Wireframe v0.1 - TB Putra SR | [07-Wireframe v0.1 TB Putra SR.md](<06-wireframe/07-Wireframe v0.1 TB Putra SR.md>) | 34 | Existing structured Markdown |
| 16 | Acceptance Criteria v0.1 - TB Putra SR | [08-Acceptance Criteria v0.1 TB Putra SR.md](<07-acceptance-criteria/08-Acceptance Criteria v0.1 TB Putra SR.md>) | 51 | Existing structured Markdown |

## Package Verification

`MANIFEST.json` menyimpan sumber, SHA256, jumlah halaman, metode konversi, ukuran, hash hasil, metrik pemeriksaan, dan reference-asset integrity. PDF asli tetap menjadi arsip visual/approval; Markdown di paket ini dipakai untuk AI dan coding.

## Keputusan dan kontrak aktif LOCAL025

- [Persetujuan owner G2 / L025-APR-REC-01](00-governance/LOCAL025_APPROVAL_RECOVERY_OWNER_DECISION_2026-10-16.md): pemulihan eksplisit sesudah request terminal; tidak mengubah core F0-B.
- [Kontrak PENDING_APPROVAL, RETURN dan pemulihan](00-governance/LOCAL025_PENDING_APPROVAL_CONTRACT_2026-10-16.md): DEC-001/002, ON_CONFIRM efektif, otoritas, versi, idempotensi dan pembuktian sintetis.
- [Penerimaan G2 dan bukti bagian 7](evidence/local-completion/LOCAL025_BAGIAN_7_2026-10-16.md): hasil native, HTTP, browser, pemulihan dan upgrade; LOCAL025 penuh belum selesai.
- [Panduan review klien lokal](09-runbooks/REVIEW_PERSETUJUAN_PESANAN_LOKAL.md): galeri offline, urutan demo dan cara mengulang pengujian dengan data sintetis.
