# Pricing Foundation — local implementation and verification

Date: 2026-10-11. Status: initial-version foundation verified locally; not full
Pricing/POS completion, not deployed, not applied to active UAT.

## Baseline and preservation

- GitHub `main` verified with `git ls-remote` and fetched at
  `a65f74356aa2b2abc66d54c45f5b94789ba8907e`.
- Implementation uses separate worktree `pricing-foundation`, branch
  `feat/pricing-foundation`, with that unchanged HEAD. No commit/publication.
- Original `feat/customer-master-1a2` remains at
  `595fc3e7c73171005e377d1e8b3a0a72f5368cb0` with its two original READY Check WIP.
- Original WIP SHA-256 remains
  `4e4b97bf726c6234cf92046e9ddf4694f8161a20fde02305b9bc216473e79a9a`
  (`infra/docker/local-pre-uat.mjs`) and
  `8af1e12e517fab3cb106bf402cfb52eee98a61ae01635e2811dce7515a6a86f7`
  (`infra/docker/test/local-pre-uat.test.mjs`).
- Stash `2074f7feed1232d9838ceccd1f513037e68db8f6` and all five existing tags
  are unchanged. Existing backups are untouched.
- Original migrations 000001–000025, LOCKED documents, IAM roles/assignments,
  Inventory, Purchasing and Customer production implementation are unchanged.
- Active UAT containers retain their IDs; PostgreSQL
  `a578af68b931` remains healthy with `tbpsr-f0a_postgres-data`. No UAT database
  commands, migration, bootstrap, build/recreate/restart or business smoke writes.

## Authority and implementation boundary

Required entry points: AGENTS.md, AI_CONTEXT.md, INDEX.md, active amendments and
PRD_FINAL.md. Relevant contracts:

| Authority | Implementation/evidence | Boundary |
| --- | --- | --- |
| PRD-ADM-002/003/004; BR-02.03/04/05 | Canonical list/items, master validation, immutable active versions and effective dates | Deactivation and supersession are deferred |
| Database Lock, Master Data section | Canonical names, numeric(19,2), composite company FKs, active effective-range exclusion | No duplicate price master or production business defaults |
| API Lock, master.price_list | Canonical resource/nested item paths, permission, If-Match and Idempotency-Key | No Sales/public price projection |
| Master Data Workflow, master.price.changed | Existing audit/outbox services, atomic draft/approval evidence | No parallel event or approval engine |
| F0B-ADAPTER-001; BR-02.04 | One selling/minimum version, independent configured final approval | No seeded approval role, policy, step, threshold or self approval |
| BR-03.01/02/03; PRD-SAL-004 | Store explicit priority/customer-type/branch; protect minimum price | Price resolver, discounts and below-floor Sales approval are not implemented |
| MST-04; AC-GEN-001..011/014..019/028 | `/master/pricing`, scoped UI, exact values, errors, responsive/accessibility checks | This is not a declaration that every future Pricing/POS criterion is closed |

The owner delegated the choice between approval models. The selected model is
one selling-price/minimum-price version through F0-B. See
`00-governance/PRICING_FOUNDATION_OWNER_DECISION_2026-10-11.md`; existing LOCKED
documents were not edited.

## Features and API/permission mapping

| Route/API | Permission | Result |
| --- | --- | --- |
| `/master/pricing`; GET `/api/v1/price-lists` and `/{id}` | `master.price_list.read` | Scoped list/detail, safe empty/error/forbidden states |
| POST `/api/v1/price-lists` | `master.price_list.create` | Explicit company-owned header/configuration, no price activation |
| PATCH `/api/v1/price-lists/{id}` | `master.price_list.update` | Empty-header changes only; populated history cannot be rewritten |
| GET `/api/v1/price-lists/{id}/items` | `master.price_list.read` | Exact decimal values, immutable history, derived currently_effective |
| POST `/api/v1/price-lists/{id}/items` | `master.price_list.create` | Inactive item draft with valid sales SKU/unit covering its period |
| PATCH `/api/v1/price-lists/{id}/items/{itemId}` | `master.price_list.update` | OCC-protected inactive draft; pending/active changes fail closed |
| POST `/api/v1/price-lists/{id}/items/{itemId}/requests` | `master.price_list.update` | Subject `master.price_list_item`, action `master.price_list.activate_item`, module `master` |
| Existing `/api/v1/approvals` detail/actions and `/approvals/{id}` | Existing approval read/action permission, captured role, current scope | Final independent APPROVE activates atomically; negative decisions have no price effect |

Minimum price is exposed only to Pricing Master authority or the assigned
approval checker. Generic approval readers cannot view the sensitive proposal;
generic audit/outbox do not contain raw price values. No role names are hardcoded
in authorization. Selected session context and explicit COMPANY/BRANCH/DENY are
rechecked server-side. Related product/SKU/unit/customer-type read permissions are
needed for data-driven UI selection; none are granted automatically.

Migration 000026 is additive source only. It creates price_lists/items, composite
FKs and effective interval exclusions; prevents identity/lineage reparenting,
deletion, direct activation, active-version mutation and pending-draft mutation.
DB activation requires matching final independent F0-B evidence and exact
price/list/SKU/unit/date lineage. Service transactions include current session,
master revalidation, OCC/idempotency, audit and outbox. No ledger/balance changes.

## Actual verification in this task

| Verification | PASS | FAIL | SKIPPED | Notes |
| --- | ---: | ---: | ---: | --- |
| Native Pricing PostgreSQL security/integration | 31 | 0 | 0 | Real PG 17.9; concurrency, isolation, FK, active overlap, OCC/replay, rollback, approval and immutable history |
| Native Pricing HTTP/Nest/production guards | 5 | 0 | 0 | Real Nest DI and PostgreSQL, signed in-memory test session, 401/403/200/201/409/422, strict fields and ETag |
| Pricing UI + Customer UI + SQL migration registry | 37 | 0 | 0 | Three files; Pricing's eight cases rerun after final accessibility fix |
| Product Master/Detail UI, Product/SKU and Customer API regressions | 94 | 0 | 0 | Six affected files; no subsequent changes to their implementation |
| Pricing Chromium responsive/accessibility | 9 | 0 | 0 | 360×640, 820×1180, 1280×900; one worker, zero retries |

Totals exclude repeated debugging executions: 167 distinct Vitest cases and nine
Playwright viewport executions. Full repository coverage/CI, UAT Pricing smoke,
Linux browser campaign and POS transactions: NOT RUN, outside this local slice.

Additional checks PASS: API/Operations typecheck, API with workspace dependency
build, optimized Operations build (includes `/master/pricing`), changed-source
ESLint/Prettier, OpenAPI lint, canonical generation freshness and git diff --check.
No repository-wide formatter, lockfile change or framework upgrade. Next build's
generated next-env.d.ts change was restored to its baseline content.

Native target validation precedes migration: explicit disposable opt-in,
`pricing_test_*` database, localhost ephemeral port, PostgreSQL 17.9, unique
container/volume label and bridge network (not the Compose UAT network).
Final database `pricing_test_1fc7c97acb`, container
`8d306284ebc89ba272a2a6591dd54eb8b233275f9af690333b5d8ad76b4f97e2`, port 57828.
Migrations 000001–000026 and file checksums verified. Only the identified disposable
container/volume were removed after tests; cleanup is recorded. Canonical
`test:postgres` now includes both Pricing native files; CI's existing ephemeral
`tbpsr_test` path remains the only allowed CI fallback.

Reproduction commands used:

```text
node .local/run-pricing-native.cjs
pnpm exec vitest run --no-file-parallelism apps/operations-web/test/pricing-ui.test.tsx apps/operations-web/test/customer-master-ui.test.tsx packages/database/test/migrations.test.ts
pnpm exec vitest run apps/operations-web/test/product-master-ui.test.tsx apps/operations-web/test/product-detail-ui.test.tsx apps/api/test/security/customer-master.integration.test.ts apps/api/test/security/customer-lifecycle.integration.test.ts apps/api/test/security/product-sku.integration.test.ts apps/api/test/contract/customer-master.http.integration.test.ts
pnpm exec playwright test --config .local/pricing-playwright.config.mjs
pnpm --filter @tbpsr/api... build
pnpm --filter @tbpsr/api-client build
pnpm --filter @tbpsr/operations-web build
pnpm --filter @tbpsr/api typecheck
pnpm --filter @tbpsr/operations-web typecheck
pnpm openapi:lint
pnpm openapi:generate
```

The ignored local runner creates/verifies/removes its own disposable resources;
it keeps generated test credentials only in memory. The local Playwright config
uses production Next on port 3010 and a fixture API boundary, with backend fallback
4999. Browser API fixtures are synthetic, not active transactions. Real authorization
and activation are separately proved by native HTTP/service tests.

## Failure evidence and artifacts

Initial failures were preserved, diagnosed and corrected:

- Optional TS properties and built generated-client types: fixed/rebuilt, final
  API/UI typecheck and build PASS.
- ESLint typing issues in new source/fixtures: fixed without rule exemptions.
- New revocation fixture omitted mandatory revocation_reason: corrected only the
  disposable test fixture; production session constraint remained intact.
- New browser fixture used English login label, omitted the official context
  response/CSRF boundary, and used unsupported datetime fill syntax; corrected
  against actual application behavior.
- Locator mismatch on select label/StatusBadge decoration/Next route announcer:
  use real accessible control names and scope to the application main region.
- Axe page-has-heading-one on Pricing forbidden view: actual Pricing UI fixed with
  a meaningful page heading while retaining session guard and zero price reads.
  Axe rules, overflow assertions, permissions, timeout/retries were not weakened.
- Final privacy review found subject-level historical checker visibility could
  authorize exposure of a different proposal. Pricing rendering now requires the
  exact proposal's captured role. Regression proves RETURN/edit/resubmit preserves
  old checker access to old evidence but rejects access to the new minimum price.

Ignored `.local/pricing-native-*.log/.json` retain initial PASS, failure and final
PASS plus source hashes. `.local/pricing-playwright-*-failure` preserve failed
traces/snapshots/report; `.local/pricing-playwright.json` records the final nine
PASS with zero skipped/unexpected/flaky. `test-results/pricing/` contains six
full-page screenshots. Mobile/tablet screenshots were inspected.
`.local/pricing-source-manifest.json` contains source SHA-256; secret-sensitive
changed/untracked inspection found no real key/token/env artifact. These local
artifacts are ignored, not proposed source files.

## Changed source inventory

Modified: apps/api/src/app.module.ts; app-header.tsx; package.json;
packages/api-contract/openapi/v1/openapi.yaml; packages/api-client/src/generated.ts;
packages/database/test/migrations.test.ts.

Added: owner decision record; migration 000026; Pricing module/controller/service/
schema/approval adapter (five files); native fixture/security/HTTP tests (three);
Pricing page/workspace/CSS (three); Pricing UI test; Pricing E2E test; this evidence.
Total: 22 source/document files. Existing locked modules/contracts remain intact.

## Deferred requirements and safest next slice

- Active-price supersession/end-dating/deactivation are not emulated by PATCH.
  Add the history-preserving F0-B version transition and canonical reason/reference
  checks in a separate slice. Open-ended active versions currently cannot be replaced.
- Read resolver for POS/public/contract prices is absent. Implement locked
  BR-03.01 precedence/BR-03.02 specificity with ambiguity rejection; never select
  an arbitrary priority winner. Do not start POS transactions yet.
- Actual price values, approval steps/roles, tax/rounding, discount limits and public
  publication remain configuration/dependencies. No generic business authority was
  added to SYSTEM_ADMIN or the Customer reviewer.
- The UI submits initial drafts/proposals. Open-approval edits still rely on canonical
  server STATE_CONFLICT; comprehensive approval history/resubmit/supersession UI is
  a later slice. No claim of complete Pricing lifecycle.
- Future UAT migration/authority/policy configuration and Git publication require
  separate owner approval. This task stopped before them.
