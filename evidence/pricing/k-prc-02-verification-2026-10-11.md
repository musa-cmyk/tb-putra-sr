# Pricing Batch 1B.4 ? targeted verification

Status: PARTIAL. Safe internal evaluation/snapshot boundary verified; manual Sales activation
remains unavailable. No full repository campaign, UAT mutation or Git publication performed.
Base/HEAD: a65f74356aa2b2abc66d54c45f5b94789ba8907e, feat/pricing-foundation.

## Source preservation

Pre-edit source matched the 1B.3 manifest: 31 files, 6 modified + 25 untracked, zero mismatches.
New private physical backup: D:/Webite/checkpoint-backups/pricing-1b4-wip-20261011T180052-c72cd8b8.
manifest.json SHA-256: 158d3c37340ba7feaaa02bdf7affc2e60b0f81b9c93982c9fe670fd4f172bf1c.
31/31 backup checksums match, inheritance disabled, access restricted to current user and SYSTEM.
No .env, credentials, node_modules or runtime database data is included.

Four existing WIP files were deliberately extended: manual-price.service.ts, pricing.module.ts,
pricing-contract.postgres.integration.test.ts and package.json. Other 27 original WIP files
remain byte-identical, including migrations 000026?000028, OpenAPI/client and UI. Six files
added: internal contract, unit/native tests, additive owner record, design map and this evidence.
No migration 000029 is needed or created. No locked historical governance file is changed.

## Executed results (this batch, unique cases)

| Suite | PASS | FAIL | SKIPPED | Environment |
|---|---:|---:|---:|---|
| manual-price.contract.test.ts | 21 | 0 | 0 | Vitest |
| pricing-manual.postgres.integration.test.ts | 59 | 0 | 0 | PostgreSQL 17.9 disposable |
| pricing-contract.postgres.integration.test.ts | 29 | 0 | 0 | PostgreSQL 17.9 disposable |
| pricing-lifecycle.postgres.integration.test.ts | 30 | 0 | 0 | PostgreSQL 17.9 disposable |
| pricing.postgres.integration.test.ts | 31 | 0 | 0 | PostgreSQL 17.9 disposable |
| pricing.http.integration.test.ts | 8 | 0 | 0 | Nest/HTTP + PostgreSQL 17.9 disposable |
| F0-B request/read/action integration | 33 | 0 | 0 | Existing PGlite integration harness |
| **Unique total** | **211** | **0** | **0** | 149 native + 8 native HTTP + 54 unit/integration |

The first green native run had 98 cases; the final manual/contract run had 88. The repeated
29 contract cases are counted once. Tests from earlier batches are not added to these totals.
Each native runner records SHA-256 of the tested source; JSON/log evidence remains in .local.

- .local/pricing-1b4-unit-results.json
- .local/pricing-1b4-native-tests-2026-10-11T11-11-50-488Z.json
- .local/pricing-1b4-manual-final-tests-2026-10-11T11-19-10-997Z.json
- .local/pricing-1b4-f0b-regression-results.json
- .local/pricing-1b4-verification.json (deduplicated totals and resource identity/cleanup)

API typecheck and build PASS. Changed-source ESLint PASS after fixing fixture promise/method
usage. Changed-file Prettier, git diff --check and secret-sensitive source inspection checked
at final reconciliation. Canonical OpenAPI generation to an ignored temporary target matched
the existing generated client; tracked output was not overwritten.

## Failure evidence retained

Initial new native run: 50 failures in beforeEach, caused by two synthetic permission entries
sharing module/action. Fixture now derives distinct canonical module/action pairs from code.
Second run: 49 PASS, 1 FAIL. Revoked-session fixture lacked required revocation_reason; it now
supplies a non-secret synthetic reason. Production constraints/security were not changed.
Final rerun: 59 manual + 29 contract PASS. Earlier JSON/log files remain intact:

- .local/pricing-1b4-manual-tests-2026-10-11T11-13-57-513Z.json
- .local/pricing-1b4-manual-tests-2026-10-11T11-15-52-327Z.json

Initial ESLint found five fixture-only issues, corrected without weakening assertions.
PowerShell blocked the pnpm.ps1 wrapper; pnpm.cmd ran the checks without changing execution policy.

## Isolation and database verification

Every runner used a fresh pricing_test_* database, uniquely named test container/volume,
bridge network (not the UAT Compose network), loopback ephemeral host port and the verified
local postgres:17.9 image. Container/database/version/volume identity was checked before tests.
The canonical release and migration checksum verifier ran through 000028 on disposable databases.
Company-safe FKs, effective period conflicts, OCC/concurrency, source revalidation, audit/outbox
rollback and idempotency were exercised by the native suites. All four disposable runs removed
only their verified test containers/volumes. Active tbpsr and its protected volume were never
used as a target. No authority/approval/reason business configuration was added to UAT.

## Coverage boundaries and remaining dependencies

The synthetic authority/discount providers test server-owned output validation; they are not
production policy setup. New coverage includes missing/zero limits, role/permission/DENY,
revoked/expired/stale sessions, company/branch, reason applicability/note/attachment, net floor
after both discount stages, source/UOM precision, material fingerprint invalidation and zero writes.
Native Pricing and F0-B regression prove existing independent/multi-step checker, expiry,
revocation, policy snapshot drift, concurrent action, replay conflict and atomic rollback.
Those results are NOT evidence of a persisted manual Sales approval lifecycle.

NOT RUN: UI/Chromium (UI unchanged), actual manual Sales approval/checker/activation/concurrency,
manual configuration schema/overlap/authoring (business format unspecified), active UAT,
full repository campaign and GitHub CI. No new public endpoint is exposed.
All internal projections remain usable_for_sale=false, final_authorized_price=null.

Pending owner technical contract: manual permission mapping, limit units/basis/precedence and
canonical configuration workflow, manual reason module, special below-floor Sales/F0-B
permission/subject/action codes, real Sales line/discount/attachment boundary. Numeric prices,
limits, roles, tax/rounding and business policies remain CONFIG and are not defaulted.
Safest next step: review one additive contract resolving those identifiers and formats, then
implement against a real Sales subject. Current source can be reviewed as a PARTIAL fail-closed
checkpoint; it is not a completed manual-price/Sales release.

HEAD, branch, staging, stash/tags, Customer/READY Check WIP and old backups remain untouched.
No commit/push/PR, UAT service change, migration, Sales/POS write, financial or stock effect.
