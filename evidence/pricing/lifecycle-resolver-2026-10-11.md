# Pricing Batch 1B.2 — lifecycle and configured-source resolver

Date: 2026-10-11. Execution status: PARTIAL (full Sales/POS resolution remains
blocked on absent manual/contract source and undefined numeric tie semantics).
Local implementation only; no active UAT mutation or source publication.

## Recovery and preservation

GitHub main was verified read-only at
`a65f74356aa2b2abc66d54c45f5b94789ba8907e`. Pricing HEAD/branch are unchanged:
`feat/pricing-foundation`, same SHA. All 22 prior WIP files matched their initial
SHA-256 manifest before edits. Their bytes and manifest were preserved in
`.local/pricing-1b2-preserved-1791697101209/`; previous evidence remains intact.
The historical foundation report is not relabeled as a new test campaign.

The original Customer worktree still has exactly its two READY Check WIP,
unchanged hashes and HEAD `595fc3e7c73171005e377d1e8b3a0a72f5368cb0`.
Stash `2074f7feed1232d9838ceccd1f513037e68db8f6` and all five tags are unchanged.
Migrations 000001–000026 retain their pre-batch bytes; no staged source.
No active DB migration, bootstrap, business write, role change, UAT restart,
commit, push, PR, merge, deployment, cloud or POS execution.

## Contract and supported lifecycle

Authority: BR-02.03/04/05, BR-03.01..07, PRD-ADM-002/003/004,
PRD-SAL-004, Database Lock price_lists/items, API Lock nested pricing resources,
Master Data Workflow `master.price.changed`, F0B-ADAPTER-001 and MST-04.

- Canonical inactive draft contains one exact selling/minimum price pair.
- The same `master.price_list_item` / `master.price_list.activate_item` adapter
  freezes predecessor ID/version, current list/SKU/sales-unit and effective dates.
- Final independent APPROVE shortens the predecessor end-date to the successor
  start and activates the successor in one transaction, including generic F0-B
  request/action, audit, outbox and idempotency. No ledger/stock effects.
- Only future, strictly later starts within the predecessor period can supersede.
  Original amounts, SKU/unit/list identities and approval payloads stay immutable.
  The old row's current OCC version advances for its validity revision; original
  activation/version/period remain captured in immutable request/audit evidence.
- Negative outcomes never activate or end-date. RETURN/REJECT resubmission uses
  the existing generic predecessor request link. There is no second engine.
- Parent/list advisory lock precedes current item/predecessor row locks during
  final activation. Captured predecessor OCC detects competing successors.
  Exclusion/unique indexes plus an initially deferred commit guard prevent overlap,
  two activated successors, and a partial predecessor-only commit.
- Current sessions, roles, scopes, DENY, expiry, captured policy steps and
  independent checker semantics remain canonical F0-B. Policy drift cannot
  replace an already captured role/minimum threshold.

Standalone end-dating/deactivation and populated-header editing remain fail-closed.
No new cancellation command, policy, role, threshold or business default is seeded.

## Internal resolver and dependencies

`PricingResolverService.resolveConfiguredLists()` is a repeatable-read internal
read model, protected by current Pricing read authority. Customer or customer-type
input also requires its corresponding read permission. It validates active
company-owned branch/customer/type/SKU/product/unit and effective canonical sales UOM.

Implemented precedence: customer type/segment (branch-specific is more specific),
then branch override, then global standard. Only active, effective, independently
approved versions with matching price/list/SKU/unit/date and captured step evidence
are eligible. Missing price, wrong context, invalid evidence and equal-specificity
ambiguity produce safe canonical errors. Stored integer priority is returned as
metadata; its undefined direction is not invented as a tie-breaker.

The snapshot includes exact decimal strings, context, list/item/current versions,
tier, interval/data-as-of, approval request/policy version and captured approvers.
Money comparisons use integer cents (BigInt), never binary floating-point money.
Below-floor values return APPROVAL_REQUIRED; unconfigured discount authority is
zero. No price override, discount allocation, tax or Sales approval is granted.

**Manual/contract source is absent from current schema/application.** Every result
explicitly has `resolution_complete=false`, `usable_for_sale=false`, and
`unavailable_tiers=[MANUAL_CONTRACT]`. The complete-resolution boundary throws
STATE_CONFLICT. No endpoint, speculative table, silent fallback or POS caller exists.
Customer-specific contracts, discount/override action/policy, tax rounding and
numeric priority ties remain dependencies/configuration, not approved defaults.

## Migration, API and UI

Forward-only source `000027_pricing_version_lifecycle.sql`: nullable predecessor
ID/version, same-company restrict FK, paired/positive lineage checks, unique active
successor, approved-only end-dating, reciprocal activation and deferred commit guard.
No historical backfill. Applied/verified only in disposable PostgreSQL 17.9.
Generic F0-B, IAM, Inventory, Purchasing and Customer production code are unchanged.

No new public path. Existing item create accepts optional predecessor ID/version;
read responses add predecessor and effective latest approval ID/status. PATCH
cannot reparent or rewrite predecessor lineage. OpenAPI/client generated canonically.
Same permission mapping as foundation: master.price_list read/create/update; checker
uses captured role plus approval.request.read/action.create and current scope.

`/master/pricing` adds successor drafting from immutable rows without choosing a
different SKU/UOM, exact monetary defaults, retained history, current server approval
status and disabled edit/proposal controls for PENDING/IN_REVIEW. Existing shared
components, query scope resets, session recovery and canonical command client remain.

## New verification

Final native/browser source checksums match the tested current source: zero mismatches.
Native final: 67 PASS, 0 FAIL, 0 SKIPPED (31 foundation + 30 lifecycle/resolver + 6 HTTP).
Native cases include multi-step/final-only activation, independent/self-deny,
revocation/DENY, policy drift, pending/negative/expiry, future/as-of boundary,
repeated supersession, concurrent checker/successor, overlap/OCC/replay,
deferred-guard rejection, audit/outbox rollback, company/customer/unit privacy and
exact money. Expiry injects only the fixture's request-origin clock; command expiry
is evaluated by actual PostgreSQL time, with no sleeps or immutable-row rewriting.

Intermediate failures are preserved: invalid CANCEL actor/scoped-not-found fixture
expectation, incomplete fault-injection version, and environment timeout/OOM.
The memory-failed parallel regression is not counted as completed coverage.
Subsequent campaigns use one worker without retries; assertions/axe remain enabled.

## Acceptance status and next step

AC-GEN authorization/scope/validation/OCC/idempotency/atomicity/history and Pricing
master lifecycle assertions are covered by the final local evidence below.
BR-03.01/02: PARTIAL overall, supported configured tiers tested; manual/contract
and unresolved numeric priority not approved. BR-03.03/04: safe boundary tested,
Sales exception/discount policy deferred. BR-03.05/06/07 and POS transaction
acceptance are DEFERRED; no tax, invoice-discount allocation or sale is implemented.

Safe next slice: approve the canonical manual/contract price source/applicability
and any required equal-specificity numeric priority semantics before enabling a
Sales/POS resolver. Local source checkpoint may be reviewed only after final checks;
GitHub publication and active UAT require separate authorization.

## Final verification results

| Check | PASS | FAIL | SKIPPED | Evidence |
| --- | ---: | ---: | ---: | --- |
| Native Pricing PostgreSQL | 61 | 0 | 0 | 31 foundation + 30 lifecycle/resolver |
| Native HTTP/Nest/real guards | 6 | 0 | 0 | Auth/company/permission guards, real DB |
| Other targeted regressions | 156 | 0 | 0 | Product/SKU, Customer, F0-B, migration registry |
| Final Pricing UI | 13 | 0 | 0 | Successor, pending and RETURN/REJECT lineage |
| Chromium viewport executions | 12 | 0 | 0 | 360/820/1280, one worker, zero retries, axe/overflow |

Distinct final Vitest cases: **236 PASS, 0 FAIL, 0 SKIPPED**. The sequential
167-case regression contains 11 Pricing UI cases; those are replaced by the final
13-case run for totals. They are not counted twice. Chromium: **12 PASS**.

API/Operations typecheck PASS. API build PASS (six workspace tasks, three cache
hits); optimized Operations build PASS. Changed-file ESLint/Prettier PASS;
OpenAPI lint/generation freshness PASS; git diff --check PASS. Secret-sensitive
inspection: 26 WIP files, zero detected secret patterns or secret paths.
No repository-wide formatting. Only generated next-env.d.ts was restored after
build, matching repository CRLF checkout with zero semantic change.

Native final evidence:

- `.local/pricing-1b2-native-2026-10-11T06-22-38-629Z.json` and `.log`.
- Disposable DB `pricing_test_f47009446b`, localhost port 54136, PostgreSQL 17.9.
- Container `5076c4d6addda8d2be642860b0d0e91611d27db319b4517bee756c01a05d857c`;
  dedicated volume `tbpsr-pricing-test-data-f47009446b`, bridge network, outside UAT.
  Both removed after identity-checked cleanup.
- Canonical release/verify applied source migrations 000001-000027 with matching
  checksums only on disposable databases. Critical concurrency cases were executed.

Other local artifacts:

- `.local/pricing-1b2-regression-sequential.json/.log` (167 PASS).
- `.local/pricing-1b2-ui-final.json` (13 PASS).
- `.local/pricing-1b2-playwright.json/.log` (12 expected; zero unexpected/flaky/skipped).
- `.local/pricing-1b2-browser-source.json` and `.local/pricing-1b2-source-manifest.json`.
- `.local/pricing-1b2-api-build.log` and `.local/pricing-1b2-operations-build.log`.
- `.local/pricing-1b2-eslint.log`, `.local/pricing-1b2-prettier.log`,
  `.local/pricing-1b2-openapi-freshness.json`, `.local/pricing-1b2-secret-inspection.json`.
- Full-page screenshots in `test-results/pricing-1b2/`. Mobile/tablet successor
  screenshots were visually checked alongside automated overflow and axe checks.

Intermediate failures remain preserved: incorrect fixture CANCEL actor/scoped error,
fault-injection version, native timeout campaign and parallel regression OOM. They
are not reported as passing coverage. Sequential campaigns subsequently passed.
No assertion, axe rule, retry or timeout was weakened to hide a failure.

Full repository coverage, Linux browser campaign, CI and active UAT Pricing/POS:
**NOT RUN**. No claim of all POS criteria or production readiness.

## Applicable acceptance matrix

| IDs | Status for this slice | Evidence/boundary |
| --- | --- | --- |
| PRD-ADM-002/003/004; BR-02.03/04/05 | PASS locally for pair-version lifecycle | Final activation, future end-dating, immutable commercial lineage, repeated/concurrent supersession |
| AC-GEN-001/002/003/005/007..011/014 | PASS for tested Pricing paths | HTTP/PG guards, errors, direct API negatives, OCC/replay, rollback, exactly-once evidence |
| AC-GEN-004/006/015/016 | Applicable assertions PASS | Company/branch/current authority, maker-checker, protected minimum, redacted write evidence; no blanket claim for all generic audit/export paths |
| AC-GEN-017/018 | Pricing subset PASS | Exact prices/floor and UTC intervals/backdate rejection; POS tax/tender/quantity deferred |
| MST-04 UI | PASS locally for changed features | Responsive/axe/overflow, server pending controls, scope clearing and conflict handling |
| BR-03.01/02; PRD-SAL-004 | PARTIAL | Three configured tiers verified; absent manual/contract source and equal specificity fail closed |
| BR-03.03/04 | Safe boundary PASS; configuration deferred | Separate below-floor authority required; unconfigured discount limit zero |
| BR-03.05/06/07 and POS transaction acceptance | DEFERRED | Snapshot read model prepared; no sale, tax, discount allocation, settlement or Finance posting |
| AC-GEN-020..028 exports/storage/jobs/load/rate | NOT RUN here | Older campaigns are not relabeled as new evidence |

## Source and environment integrity

This batch changes 16 preserved files and adds four files: resolver, lifecycle
native tests, migration 000027 and this report. Total Pricing WIP: **26 files
(6 modified, 20 untracked)**, no staged files. The canonical test:postgres command
includes the new native suite. Full file checksums/line totals are in the source manifest.

Tracked diff: six files, 1086 insertions and one deletion; it excludes untracked
implementation. No unrelated source file is included.

UAT PostgreSQL retains ID `a578af68b931f8029fb1e3d64822e3eacd9b42f8e5944cf1a36836c258ffe09c`,
healthy, unchanged image and start time `2026-10-11T01:54:34.922949947Z`, unchanged
volume `tbpsr-f0a_postgres-data`. This verifies container metadata, not a new UAT
health/migration campaign. Active DB was not queried or mutated.

Local checkpoint candidate: ready for review **with documented PARTIAL resolver
scope**. Full Pricing/POS closure remains unavailable. No publication was performed.

Final git status --short --untracked-files=all:

    M apps/api/src/app.module.ts
     M apps/operations-web/app/components/app-header.tsx
     M package.json
     M packages/api-client/src/generated.ts
     M packages/api-contract/openapi/v1/openapi.yaml
     M packages/database/test/migrations.test.ts
    ?? 00-governance/PRICING_FOUNDATION_OWNER_DECISION_2026-10-11.md
    ?? apps/api/src/modules/pricing/pricing-approval.adapter.ts
    ?? apps/api/src/modules/pricing/pricing-resolver.service.ts
    ?? apps/api/src/modules/pricing/pricing.controller.ts
    ?? apps/api/src/modules/pricing/pricing.module.ts
    ?? apps/api/src/modules/pricing/pricing.schemas.ts
    ?? apps/api/src/modules/pricing/pricing.service.ts
    ?? apps/api/test/contract/pricing.http.integration.test.ts
    ?? apps/api/test/helpers/pricing.fixture.ts
    ?? apps/api/test/security/pricing-lifecycle.postgres.integration.test.ts
    ?? apps/api/test/security/pricing.postgres.integration.test.ts
    ?? apps/operations-web/app/master/pricing/page.tsx
    ?? apps/operations-web/app/master/pricing/pricing-workspace.module.css
    ?? apps/operations-web/app/master/pricing/pricing-workspace.tsx
    ?? apps/operations-web/test/pricing-ui.test.tsx
    ?? e2e/pricing-foundation.spec.ts
    ?? evidence/pricing/foundation-2026-10-11.md
    ?? evidence/pricing/lifecycle-resolver-2026-10-11.md
    ?? packages/database/migrations/000026_pricing_foundation.sql
    ?? packages/database/migrations/000027_pricing_version_lifecycle.sql
