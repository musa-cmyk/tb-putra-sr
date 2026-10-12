# Pricing Batch 1B.3 — K-PRC-01 verification

Date: 2026-10-11 (Asia/Jakarta). Implementation status: **PARTIAL**.
Customer contracts and configured-source resolution are implemented and verified
locally. Manual evaluation is a safe proposed-only boundary, not a completed Sales
command. No price snapshot is usable for sale yet.

## Contract delta and remaining decisions

Owner authorized specific-customer contracts and manual transaction prices.
Design before code: [k-prc-01-design.md](k-prc-01-design.md).
Authority: BR-02.03/04/05, BR-03.01..07, BR-04.09, PRD-SAL-004, CMD-01/02,
canonical price_lists/items and F0B-ADAPTER-001. No locked document was modified.

Remaining CONFIG/dependencies: current manual override authority/limits, canonical
reason-module applicability, below-minimum Sales approval subject/action and real
Sales line transaction ownership. No numerical limit, approval role/threshold,
reason, business price or production configuration was seeded. Numeric priority
direction/tie semantics remain unapproved; equal specificity is blocked.

## Baseline and backup

Pricing worktree/branch: pricing-foundation / feat/pricing-foundation.
HEAD and read-only remote main: a65f74356aa2b2abc66d54c45f5b94789ba8907e.
All 26 prior WIP matched the Batch 1B.2 manifest before edits. Physical backup:
`../checkpoint-backups/pricing-1b3-wip-1791702122423/manifest.json`.
26 source/backup SHA-256 checks matched; no secrets/.env/build artifacts included.
The initial backup attempt stopped on a status-string parsing error before copying
files; its empty unique directory was retained. Corrected backup completed before
any code edit. No prior backup/evidence was overwritten.

Original Customer worktree HEAD 595fc3e7c73171005e377d1e8b3a0a72f5368cb0,
two READY Check WIP hashes, stash 2074f7feed1232d9838ceccd1f513037e68db8f6
and all five tags remain unchanged. Migrations 000001..000027 remain byte-identical.
No staged files, commit, push, PR, merge, cloud, deployment, or POS implementation.

## Storage, approval and security

Reuse canonical price_lists/items, not a new aggregate or Pricing engine.
List adds paired customer_id/contract_reference, prohibits simultaneous customer
and segment. Company-safe FK, active canonical customer, optional scoped branch,
SKU/sales unit and effective dates are validated. Item amounts remain numeric(19,2).
Derived contract_customer_id/contract_branch_id preserve immutable applicability.
Cross-list GiST exclusion prevents active overlap for identical company/customer/
branch/SKU/unit. Differing references cannot disguise an applicability collision.

Same F0-B subject master.price_list_item and action master.price_list.activate_item.
Contract payload schema 2 captures customer/reference/branch; schema 1 remains
supported for non-contract history. Current masters/parent version revalidate at
request and final activation. Only final independent approval activates the exact
pair. Successor/end-date, audit/outbox and idempotency are atomic. Negative outcomes
and expiry never activate; customer inactivation blocks final approval and retains
historical records. Standalone contract deactivation remains unavailable.

Maker uses master.price_list.create/update plus customer read for contract
authoring; contract master reads additionally require master.customer.read.
Read filtering hides contract records when that permission is absent. Configured
checker roles retain approval-only captured proposal review. Company/branch scope,
explicit DENY, session/role/permission revocation and maker separation are enforced.
Generic master audit/outbox excludes contract reference and customer personal data.
No generic F0-B, IAM, Customer, Inventory or Purchasing production code changed.

## Resolver matrix

| Source             | Applicability / result                                                                                                            |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Manual transaction | Explicit per-line evaluation only; never a Price List candidate; cannot produce approved/final sale price here                    |
| CONTRACT           | Exact active canonical customer, optional branch, valid approved version, effective [from,to); branch-specific beats company-wide |
| CUSTOMER_SEGMENT   | Canonical customer type, branch specificity, effective approved version                                                           |
| BRANCH_OVERRIDE    | Applicable branch, approved/effective version                                                                                     |
| GLOBAL_STANDARD    | Applicable approved/effective global version                                                                                      |

No applicable approved contract (including draft/pending/future/expired price)
permits lower-tier fallback. Invalid applicable active evidence or unresolved
equal-specificity ambiguity blocks resolution. Wrong customer/company/unit/context
never causes a hidden fallback. No zero default or historical fallback is invented.
Exact source/approval/version/context/effective metadata is snapshot-ready.
resolution_complete=true means configured list sources were evaluated;
usable_for_sale=false with SALES_TRANSACTION_BOUNDARY_UNAVAILABLE remains mandatory.

## Manual boundary

Internal ManualPriceService.evaluate, no endpoint or Sales row. Current
sales.order.create and Pricing/customer authority, current scope, canonical original
resolver snapshot and source OCC are checked. Canonical company-owned active reason,
requires_note and requires_attachment are enforced. Attachment reasons block until
canonical Sales attachment linkage exists. A server-owned authority provider port
returns null by default; raw client limits/original prices are rejected.
Synthetic test configuration exercises exact reduction/increase limits, not a
production policy or grant. Below-floor requires separate special approval;
supplied approval IDs cannot impersonate a Sales adapter that is not implemented.
Output is PROPOSED, unusable for sale, with actor/line/context/original/reason,
authority reference and stable idempotency fingerprint. Evaluation writes nothing.
Persisted line OCC/replay/audit/outbox and approved override activation belong to
future canonical CMD-01/02 transactions; they are explicitly not claimed complete.

## Migration, API and UI

Forward-only 000028_pricing_customer_contract.sql applied only on disposable PG.
No backfill, hard delete, automatic grant, seed or UAT migration.
Existing Price List/item paths gain optional customer/reference fields, customer
filter, derived contract item lineage. OpenAPI/client generated canonically.
Semantic comparison against backup: 12 changed Pricing-only schema/query paths,
zero changes to unrelated API contracts. No public resolver/manual/POS endpoint.

/master/pricing reuses current design/session/client components: permission-gated
customer selector/reference, source/customer lineage, scope-sensitive caches,
history, exact price fields, pending controls and safe state/conflict errors.
Contracts cannot masquerade as customer-type/manual lists. PATCH preserves omitted
contract fields instead of applying create-time null defaults.

## Final targeted results

| Check                                           | PASS | FAIL | SKIPPED |
| ----------------------------------------------- | ---: | ---: | ------: |
| Native PG Pricing foundation/lifecycle/resolver |   61 |    0 |       0 |
| Native PG contract/manual boundary              |   29 |    0 |       0 |
| Final HTTP/Nest/production guards/PG            |    8 |    0 |       0 |
| Pricing UI                                      |   16 |    0 |       0 |
| Migration registry regression                   |   14 |    0 |       0 |
| Chromium Windows executions                     |   15 |    0 |       0 |

**128 distinct final Vitest PASS, 0 FAIL, 0 SKIPPED; 15 Chromium PASS.**
The native 97-case campaign includes seven HTTP cases; the final eight-case HTTP
campaign supersedes those seven rather than double-counting them.
Old 236/12 Batch 1B.2 results are preserved but are not new Batch 1B.3 coverage.

API/Operations typecheck, API workspace build, optimized Operations build,
changed-files ESLint/Prettier, OpenAPI lint/freshness and git diff --check: PASS.
Chromium: one worker, no retries, 360/820/1280; title/overflow and axe assertions
retained. Contract screenshots at all viewports; mobile/tablet visually inspected.
Full repository coverage, Linux browsers, CI, active-UAT Pricing and POS: NOT RUN.

Native evidence: .local/pricing-1b3-native-2026-10-11T07-18-22-517Z.json/.log,
97 tests; DB pricing_test_35dcf608a2, PostgreSQL 17.9, loopback port 59361,
dedicated container 2e9b825f4e887dba409afce2a7ad1590db634bacfa8da118c0c7d15fd4891a75
and volume tbpsr-pricing-test-data-35dcf608a2. Final HTTP evidence:
.local/pricing-1b3-http-final-2026-10-11T07-21-50-534Z.json/.log, eight tests;
DB pricing_test_37100a93a4, loopback port 63143, dedicated volume
tbpsr-pricing-test-data-37100a93a4. Canonical migration release/verify checksums
000001..000028 ran only on disposable targets. Resources identity-checked and removed.

Other evidence: .local/pricing-1b3-ui-migration.json, pricing-1b3-playwright.json/.log,
pricing-1b3-browser-source.json, pricing-1b3-integrity.json, source-manifest and
OpenAPI freshness/secret-inspection JSON; static/build logs use pricing-1b3 prefix.
Screenshots: test-results/pricing-1b3/. Failed first native run (89 PASS/2 FAIL)
and original Batch 1B.2 failures are preserved. Fixes: migration test count now 28;
self-approval asserts one canonical denied audit with zero action/event effect.
Initial static failures were stale API-client dist and typed lint findings; final
generation/build/typecheck/lint passed. No retry/assertion/axe weakening.

## Acceptance and checkpoint

| Requirement                                                                    | Status                                                                                       |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| K-PRC-01 customer contracts; BR-02.03/04/05                                    | PASS locally for implemented canonical contract lifecycle                                    |
| BR-03.01/02 configured-source precedence/applicability                         | PASS locally; manual remains explicit, ambiguity blocked                                     |
| Applicable AC-GEN auth/scope/OCC/replay/atomicity/history/precision and MST-04 | PASS for tested Pricing paths, no blanket cross-module closure                               |
| BR-03.03/04, BR-04.09 manual boundary                                          | PARTIAL: safe validation/proposal tested; real authority and Sales special approval deferred |
| PRD-SAL-004 and CMD-01/02 transaction activation                               | PARTIAL/DEFERRED until real Sales transaction prerequisites                                  |
| BR-03.05/06/07 tax/discount allocation/sale snapshots, POS/Finance             | DEFERRED; no fake sale/saldo/posting                                                         |

Local source is ready for a scoped checkpoint review with PARTIAL dependencies.
No GitHub publication is authorized/performed. One minimum next step: finalize
canonical manual authority/reason applicability and below-floor Sales approval
contract before implementing CMD-01/02 consumption. Do not enable sale use yet.

## Final runtime observation

Preflight UAT PostgreSQL was healthy. The final read-only metadata check observed
the same container/image/volume/start time, but status exited, exit code 255,
finished at 2026-10-11 14:30:21 Asia/Jakarta, OOMKilled=false and restartCount=0.
Container ID a578af68b931f8029fb1e3d64822e3eacd9b42f8e5944cf1a36836c258ffe09c,
volume tbpsr-f0a_postgres-data, start time 2026-10-11T01:54:34.922949947Z.
Cause is unconfirmed; this is not evidence of a Pricing functional failure.
No UAT SQL, migration, stop/start/restart/recreate or recovery command was issued.
Test runners removed only their identity-verified differently named containers and
volumes. Native/browser tests completed before this observation. No claim of final
UAT READY or newly verified active data integrity is made. Separate owner-approved
runtime recovery is required before any future UAT activity.
Safe metadata: .local/pricing-1b3-uat-identity.json. No secret/environment dump.

## Source inventory

Final Pricing working tree: 31 WIP (6 modified, 25 untracked), staging empty.
This batch changes 17 existing WIP and adds five files: ManualPriceService,
native contract tests, migration 000028, design and this verification report.
Other nine original Pricing WIP are preserved. Full checksum inventory is in
.local/pricing-1b3-source-manifest.json; original backup still verifies 26/26.

Final git status --short:

     M apps/api/src/app.module.ts
     M apps/operations-web/app/components/app-header.tsx
     M package.json
     M packages/api-client/src/generated.ts
     M packages/api-contract/openapi/v1/openapi.yaml
     M packages/database/test/migrations.test.ts
    ?? 00-governance/PRICING_FOUNDATION_OWNER_DECISION_2026-10-11.md
    ?? apps/api/src/modules/pricing/manual-price.service.ts
    ?? apps/api/src/modules/pricing/pricing-approval.adapter.ts
    ?? apps/api/src/modules/pricing/pricing-resolver.service.ts
    ?? apps/api/src/modules/pricing/pricing.controller.ts
    ?? apps/api/src/modules/pricing/pricing.module.ts
    ?? apps/api/src/modules/pricing/pricing.schemas.ts
    ?? apps/api/src/modules/pricing/pricing.service.ts
    ?? apps/api/test/contract/pricing.http.integration.test.ts
    ?? apps/api/test/helpers/pricing.fixture.ts
    ?? apps/api/test/security/pricing-contract.postgres.integration.test.ts
    ?? apps/api/test/security/pricing-lifecycle.postgres.integration.test.ts
    ?? apps/api/test/security/pricing.postgres.integration.test.ts
    ?? apps/operations-web/app/master/pricing/page.tsx
    ?? apps/operations-web/app/master/pricing/pricing-workspace.module.css
    ?? apps/operations-web/app/master/pricing/pricing-workspace.tsx
    ?? apps/operations-web/test/pricing-ui.test.tsx
    ?? e2e/pricing-foundation.spec.ts
    ?? evidence/pricing/foundation-2026-10-11.md
    ?? evidence/pricing/k-prc-01-design.md
    ?? evidence/pricing/k-prc-01-verification-2026-10-11.md
    ?? evidence/pricing/lifecycle-resolver-2026-10-11.md
    ?? packages/database/migrations/000026_pricing_foundation.sql
    ?? packages/database/migrations/000027_pricing_version_lifecycle.sql
    ?? packages/database/migrations/000028_pricing_customer_contract.sql
