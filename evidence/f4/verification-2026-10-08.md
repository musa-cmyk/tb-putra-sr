# F4 Purchasing Core automated verification - 2026-10-08

All phases 0-10 completed locally. Required isolated tests and active TBPSR smoke pass after contract-preserving fixes. This is verification evidence for checkpoint review; no commit, push or tag was created.

## 1. Preflight and working-tree safety

- Baseline HEAD and origin/main: 638ae7b01ff05727c4e5d08ed866f7ec37994eb4.
- All 54 original Purchasing WIP paths remain present. Their ignored original recovery copies still match all 54 baseline manifest fingerprints. Current source includes intentional completion and verification fixes; it was not reset or replaced with those copies.
- Reviewed implementation checkpoint, PRD, Purchasing business rules/workflow, API/database/acceptance locks, additive F4 contract and F4-DEC-009A, F0-B approval and F2-A Inventory boundaries.
- Used owned disposable PostgreSQL 17.9 and the official local Pub/Sub emulator. Active runtime work began only after phases 1-9 passed. No cloud provisioning or paid services.
- Previous coverage/browser artifacts were preserved under the ignored campaign preexisting directory. Every failed command has a distinct retained log.

## 2. Static, typecheck and build

| Check                                             | Final result                           | Evidence label                                          |
| ------------------------------------------------- | -------------------------------------- | ------------------------------------------------------- |
| Full lint                                         | 24/24 tasks PASS                       | phase10-authority-lint                                  |
| Full typecheck, including API/UI/database/tooling | 24/24 tasks PASS                       | phase10-authority-typecheck                             |
| Package/application build                         | 17/17 tasks PASS                       | phase10-authority-build                                 |
| Changed source ESLint                             | PASS; also included in final full lint | phase9-changed-eslint-final                             |
| Changed supported source Prettier                 | PASS; new authority files rechecked    | phase9-final-prettier-final; phase10-authority-prettier |
| OpenAPI lint and canonical generation/freshness   | PASS                                   | phase1-generate; phase9-openapi                         |
| Git whitespace and actual-secret inspection       | PASS                                   | source-safety-final.json                                |

Only changed files were formatted. SQL is not supported by the installed Prettier parser; SQL was checked by both migration engines, native regression and git diff --check. Repository Markdown ignore conventions were respected; this new report is checked separately. Next build changed generated next-env references; only the campaign-owned changes were restored from preflight bytes. No repository-wide formatting.

## 3. Migrations 000022-000023

PASS on disposable PostgreSQL 17.9: canonical release applied the complete 23-file forward chain; verify passed; release replay applied zero migrations. Clean database contained zero companies, approval policies and receipt policies, proving no business defaults.

Both additive migrations later applied to active TBPSR through official db:release (2 applied), followed by db:verify. Final active checksum verification also PASS (phase10-db-verify-final). No applied F2 migration was edited. The additive migration regression checks exactly 19 new tables, 98 catalog permissions and zero seeded business grants/configuration.

## 4. PostgreSQL-native totals

- Canonical pnpm test:postgres: **124 PASS, 0 FAIL, 0 SKIP**, including both Purchasing native suites: 45 original and 37 completion cases (82 F4).
- F4 native plus real Nest HTTP run: **103 PASS** = 82 native + 21 HTTP. These overlap the aggregate Vitest totals below and are not added again.
- New receipt-policy authority native/CLI suite: **20 PASS, 0 FAIL, 0 SKIP**. Includes native concurrent provisioning and actual supported CLI replay on the disposable database.
- Bootstrap affected regression run: **60 PASS** before the three final CLI/concurrency additions. Its overlapping cases are not counted as extra unique cases.

## 5. Supplier, PO, GR and invoice domain

PASS: suppliers/contacts, primary-contact conflict, OCC/idempotency, active master and purchase-UOM revalidation at submit/final activation, decimal scales and frozen commercial snapshots; PO RETURN/resubmit, REJECT, cancellation/expiry, sent evidence/CLOSE and concurrency.

PASS: partial/concurrent receiving, exact-once posting, warehouse/quarantine ownership, reason semantics, missing non-PO/over-receipt configuration fail-closed, partial/full/repeated/cumulative reversal, Purchase Return physical double-reduction guard, immutable GR lineage and rollback.

PASS: invoice DRAFT creation/read/version, exact frozen quantity/price/discount/tax matching, cumulative allocation and duplicate/race protection, deterministic MISMATCH and scope/DENY checks. Finance POST remains intentionally unavailable and does not create an obligation.

## 6. F4-DEC-009A batch/expiry policy

PASS: explicit company/SKU/effective intervals, both flags independently required or both false, company isolation, missing/inactive/expired/non-applicable policy rejection, overlap exclusion, adjacent periods, current posting-time resolution, missing metadata, policy changes after draft, immutable policy proof, authorization/OCC/audit and no historical defaults/backfill.

The campaign exposed timestamp precision loss in proof creation. The fix copies the locked policy fields directly with INSERT ... SELECT, preserving PostgreSQL microseconds; integrity triggers remain enforced. Active runtime also proved missing policy conflict, required metadata validation, successful tracked receipt and rollback of final reversal approval when physical allocation is unavailable.

## 7. Maker-checker, RBAC and session security

PASS: tenant/branch/warehouse authorization, explicit DENY, invoice linked-GR scopes, no implicit SYSTEM_ADMIN business authority, current active session and session epoch, independent checker, same-user rejection even with checker permission in native tests, immutable approval snapshots, expiry/EXPIRED, multi-step/RETURN/cancellation and atomic audit/outbox.

Production queries incorrectly referenced users.security_epoch, which does not exist. Queries now use the canonical user_sessions security epoch and compare it to actor/token epoch while preserving active user/session, revocation, expiry, permission, scope and locking checks. New native regressions reject mismatched maker/checker epochs.

## 8. Concurrency and atomicity

PASS on native PostgreSQL: simultaneous submission and number allocation; duplicate approval; cancellation versus approval; concurrent partial/over-receipt attempts; duplicate posting; partial reversal cumulative race; competing invoice quantity allocation; policy replacement versus posting; immutable-parent reassignment; precommit evidence failures and rollback.

Old/new parent guards, original inventory lineage, stock invariants and exact-once effects remain enforced. Native receipt-authority concurrency additionally commits one authority change and returns one replay.

## 9. API/OpenAPI and compatibility

PASS: contract suites and canonical generated-client freshness. Supplier/contact, PO lifecycle/history, receiving options/queue, GR/reversal, invoice create/detail/list and receipt-policy schemas include required version and lineage fields. All 94 baseline path items and 145 baseline schemas were preserved by additive comparison; F4 adds 27 path items and 39 schemas.

Historical PO approval delegates to generic F0-B and retains both domain and approval authority/OCC. Canonical posted event is purchase.goods_receipt.posted; no duplicate legacy event or stock posting. The generated client was generated canonically, not hand-edited. Default diff alignment exaggerates YAML/client block movement; the additions are substantive, not CRLF-only noise.

## 10. Operations UI/component results

Purchasing component suite: **17 PASS**. Covers overview, supplier/contact, PO/detail/RETURN revision, queue, GR/detail/lineage, invoices/detail, receipt-policy workflow and relevant loading/empty/forbidden/session/validation/OCC/state/approval states. Full coverage also passes previous F0/F1/F2 UI suites and session renewal/revocation cases.

Async SKU selection fixtures now wait for real UI readiness. Two older Inventory UI harnesses paste opaque UUIDs rather than typing one character at a time; their assertions and timeout limits were preserved. No F2 application behavior changed.

## 11. Real HTTP and Playwright

- F4 real Nest authenticated HTTP against disposable PostgreSQL: **21 PASS**, including supplier -> PO -> independent approval -> GR -> canonical Inventory -> matched draft invoice. Production guards are exercised.
- Full Playwright: **46 PASS, 0 FAIL, 0 SKIP, 0 FLAKY** across desktop/mobile (23 logical scenarios, two projects). F4 contributes two logical UI scenarios/four project executions.
- F4 Playwright uses controlled API responses for UI behavior; it does not prove real Inventory posting. Real database posting is proven separately by native/HTTP tests and active HTTPS smoke.
- Native real-browser/HTTP UAT regression: **41 PASS**, including existing F1-A/F2-A real Operations browser maker/checker flows. These cases overlap Vitest coverage/opt-in totals.
- The active F4 smoke below uses real HTTPS through Caddy, normal credentials/session cookies/CSRF, independent users and the active PostgreSQL stack; no mocked API or direct stock edits.

## 12. Full regression and deduplicated totals

Final coverage command: pnpm test:coverage --maxWorkers=2 --reporter=default --reporter=json --outputFile=.local/f4-verification-20261008/phase10-authority-coverage.json.

**717 PASS, 0 FAIL, 133 conditional SKIP; 850 cases discovered.** Every conditional case passed in its explicit opt-in run. Deduplicating by test file, full name and parameter occurrence gives **850 unique Vitest cases PASS, 0 unresolved**. Repeated runs and overlapping targeted suites are not added to that number.

F4-specific Vitest coverage is 184 cases (82 native, 21 HTTP, 24 quantity, 11 ceremonies, 9 contract, 17 UI, 20 receipt-authority), plus one additive migration case: 185. These are already within the 850. Playwright 46 project executions and Node orchestration 10 cases are reported separately.

| Coverage   | Result             |
| ---------- | ------------------ |
| statements | 79.1% (7631/9647)  |
| branches   | 71.7% (5652/7882)  |
| functions  | 78.81% (1890/2398) |
| lines      | 81.35% (7202/8853) |

F0-A identity/IAM/session, F0-B approvals/expiry, F1-A master/SKU-unit, F2-A Inventory/ledger/adjustment/opname/transfer/discrepancy, idempotency/audit/outbox regression all pass.

## 13. Production dependency audit and orchestration

pnpm audit --prod: **0 vulnerabilities** (245 dependencies + 77 optional, 322 total). No dependency/lockfile change was introduced by verification. Final local orchestration tests: **10 PASS, 0 FAIL, 0 SKIP**. Local Pub/Sub emulator integration: **1 PASS**, separately included in the deduplicated Vitest total.

## 14. Active TBPSR migration and ceremonies

Active runtime has 23 verified migrations, latest 000023; all 14 readiness checks are true. Before ceremony, migrations/startup created no Purchasing business defaults.

| Explicit active configuration     | Verified count/shape                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PURCHASING_OPERATOR               | 1 active non-system role, exact 27 ALLOW permissions, 1 effective maker assignment                                          |
| Existing scope                    | Existing user COMPANY ALLOW, no new role scope or conflicting DENY                                                          |
| Purchasing approval policies      | 4 active COMPANY policies and 4 active steps; condition {}, no end/expiry, step 1/minimum 1, CONVERSION_CHECKER, self=false |
| Numbering                         | 3 explicit local-only document sequences                                                                                    |
| Reason                            | 1 active LOCAL-UAT-PURCHASING reason                                                                                        |
| Separate receipt-policy authority | 1 non-system LOCAL_UAT_F4_RECEIPT_POLICY role, exact read/create ALLOWs, 1 maker assignment, no role scope                  |
| Explicit SKU receipt policies     | 2 policies for new fixture SKUs only: plain=false/false; tracked=true/true                                                  |

Approval actions are purchase.order.approve, purchase.receipt.non_po, purchase.receipt.over_receive and purchase.receipt.reverse. Policies do not enable unconfigured allowance/tolerance behavior.

All original authority/policy/config ceremonies ran once and replayed once. Their configuration/evidence footprints are identical across replay. Stored replay metadata describes the first transaction; no fresh-session revocation occurred on replay. Actual changed authority canonically revoked affected maker sessions and required reauthentication; checker sessions remained valid.

The supported IAM workflow correctly refused to grant receipt-policy permissions not held by its administrator. The owner then explicitly approved a separate local-only bootstrap boundary. pnpm bootstrap:uat-receipt-policy was implemented and verified before active use. It adopted the canonical empty role from the denied IAM attempt, wrote one authority audit/outbox/marker, and replayed without duplication or revocation. SYSTEM_ADMIN, MASTER_DATA_ADMIN, PURCHASING_OPERATOR, INVENTORY_OPERATOR and checker profiles were not expanded.

## 15. Active transactional smoke

**65 checks PASS, 0 remaining failures**, including recovered checkpoints. Fixtures: one new product, two SKUs, one supplier/contact, two POs, four GR drafts (three posted and one intentionally blocked), three linked reversal counters and one matched draft invoice. No historical fixture was reused for stock mutation.

- Plain PO 10 PCS: draft/submit/approval had zero stock effect; independent checker approval; first receipt 4 PCS; identical posting retry exact-once; second receipt 6 PCS; PO RECEIVED at 10.
- Invoice: first 4-PCS receipt matched exact frozen price/tax/quantity, DRAFT/version 1; no Finance or stock effect.
- Approved partial reversal: 2 PCS from the second receipt, zero effect before approval, exact opposite canonical posting after approval, original GR immutable, PO returned to PARTIAL_RECEIVED/net 8.
- REJECT of a separate 1-PCS correction: zero stock and PO-progress effect.
- Tracked PO 1 PCS: missing metadata returned field validation and no stock; explicit batch/expiry posted 1 PCS.
- Tracked reversal: final APPROVE returned DEPENDENCY_UNAVAILABLE, decision rollback kept PENDING and stock unchanged. Independent REJECT closed the approval without physical effect.
- Maker self-approval attempts and unrelated checker Purchasing/invoice actions were denied. Normal HTTPS authentication, company context, idempotency keys, CSRF and OCC remained enforced.

Two generic REJECTED approvals leave their immutable counter status REQUESTED with terminal approval_status REJECTED; neither counter is POSTED. The original GR remains POSTED historical evidence.

## 16. Stock, ledger, audit and outbox reconciliation

| Dedicated SKU | Canonical ledger      | Balance    | Movements |
| ------------- | --------------------- | ---------- | --------- |
| Plain         | +4 +6 -2 = 8.0000 PCS | 8.0000 PCS | 3         |
| Tracked       | +1 = 1.0000 PCS       | 1.0000 PCS | 1         |

Four distinct canonical posting IDs; three immutable receipt-policy proofs. Selected business entities have 19 audit records and 19 outbox records. All **68/68 company outbox events created during Phase 10**, including ceremonies/IAM/session evidence, were published to the local official emulator: zero pending and zero errors.

Before/after read-only comparison passed for the entire baseline Inventory ledger fingerprint, stock quantities/versions, adjustment/opname/transfer identities/statuses/versions, warehouse/location ownership and locked role assignments/permissions. Historical F2 balances remain source 17.0000, destination 3.0000 and in-transit 0.0000. No active F1 master update command was issued; only dedicated new F4 product/SKUs were created.

## 17. Defects discovered and repaired

| Classification                 | Root cause and narrow repair                                                                                                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production SQL                 | Nonexistent users.security_epoch caused 42703 in Purchasing/approval/config paths. Use canonical session epoch with all current-session security checks retained.                                                                                                                             |
| Production precision           | JavaScript Date truncated policy effective timestamp microseconds and triggered immutable-proof rejection. Copy locked PostgreSQL policy fields directly.                                                                                                                                     |
| Test discovery                 | Ignored .local recovery snapshots were accidentally discovered as tests. Limit discovery to repository apps/packages/tools test trees.                                                                                                                                                        |
| Fixture/contract               | Stale fixture OCC updates, immutable expiry mutation, old migration/catalog assumptions and old all-Purchasing prohibition. Use valid versioned fixtures/new due request; preserve F2 assertions through 21 and add separate F4 migration assertions; allow exact approved Purchasing routes. |
| UI/HTTP harness                | Async options, supplier lineage fixture and memory-only browser session/navigation assumptions. Wait for options, use fixture supplier and canonical in-app navigation/login responses.                                                                                                       |
| Environment/performance        | Missing pinned Chromium; parallel heavy builds/navigation and per-character UUID typing exceeded unchanged timeouts. Install pinned browser, run final browser campaign with one worker, paste opaque IDs in two legacy tests.                                                                |
| Local runtime packaging        | Linux overlay had stale generated-client dist. Copy canonical freshly built client artifact; Linux build passed. No source client hand-edit.                                                                                                                                                  |
| Active authority configuration | No actor held newly added receipt-policy permissions; IAM correctly rejected delegation. Owner-approved separate least-privilege local bootstrap implemented, documented and tested (20 PASS). No IAM bypass.                                                                                 |
| Active private verifier        | Incorrect role-scope/replay-metadata assumptions and PostgreSQL collation/JSON-key order comparisons. Verify existing user scope, stored replay semantics and structural equality.                                                                                                            |
| Active harness recovery        | Completed harness sessions reached session cap; close only four proven owned completed sessions through official exact-ID/OCC revocation. Normal limits retained. Missing read-only SQL terminator fixed before target revocation.                                                            |
| Active HTTP harness            | Generic approval returns locked HTTP 201, not 200. Read-only proof showed exactly one committed approval; continuation adopted it without replay. First GR retry similarly recovered from proven semantic equality/one posting without reposting.                                             |

One unsafe rerun was rejected by automatic approval review. The safe continuation checked saved/current state, adopted completed replay results and added duplicate guards before execution. No operation bypassed that rejection.

## 18. Reruns and failure preservation

Original failing native/unit/UI/browser/coverage/runtime commands remain in .local/f4-verification-20261008/logs and runs.jsonl. No failed history or evidence was removed. Final native, HTTP, UI, Playwright, canonical PostgreSQL, CLI, emulator, coverage, lint/typecheck/build, formatting, orchestration and active checks pass.

After production SQL/proof fixes the affected 103-case native/HTTP run and full phase-9 regression passed. After the owner-approved authority addition: native bootstrap regressions 60 PASS, final receipt-authority CLI/native 20 PASS, full lint/typecheck/build and full coverage passed before active application. Active smoke resumed only from read-only-proven committed checkpoints; it did not recreate fixtures, rerun completed ceremonies or duplicate physical transactions.

## 19. Conditional skips and exact disposition

| Coverage skip gate                                 | Cases | Required opt-in execution                                     |
| -------------------------------------------------- | ----: | ------------------------------------------------------------- |
| Native PostgreSQL suites                           |   124 | phase9-postgres: all 124 PASS                                 |
| Existing CLI/native configuration gates            |     3 | phase9-optin-cli: all 26 PASS, including these 3              |
| Existing browser/native ceremony gates             |     3 | phase9-native-browser: all 41 PASS, including these 3         |
| Official Pub/Sub emulator                          |     1 | phase9-emulator: PASS                                         |
| New receipt-authority CLI/native concurrency gates |     2 | phase10-receipt-authority-cli: all 20 PASS, including these 2 |
| Total                                              |   133 | All executed successfully; 0 unresolved                       |

The coverage invocation intentionally has no disposable URL/opt-in flags, preventing accidental active-database access. A conditional skip is not treated as a pass until its separately recorded real execution passes. Both required F4 PostgreSQL suites are wired into the canonical command.

## 20. Remaining blockers and intentional gates

No remaining verification blocker. Receipt-policy authority provisioning is resolved by the explicit owner decision documented in the F4 addendum and runbook.

Approved intentional boundaries remain: production numbering, tax computation/rounding, costing, approval bands, tolerance, non-PO allowance and financial settlement stay CONFIG/PENDING. Physical batch reversal without canonical allocation, unverified attachment requirements and Finance POST fail closed. Public Purchase Return/settlement remains deferred by F4-DEC-014. Tests prove these boundaries; they are not silently skipped or enabled.

## 21. git diff --stat

Tracked changes relative to HEAD only; Git does not include untracked F4 source in this command. Complete expanded file inventory is preserved in checkpoint-before-report.json and source-safety-final.json. The latter also includes this report.

```text
 AI_CONTEXT.md                                      |    5 +
 INDEX.md                                           |    5 +
 apps/api/src/app.module.ts                         |    2 +
 apps/api/src/local-uat/approval-setup.cli.ts       |   20 +-
 apps/api/src/local-uat/approval-setup.ts           |   36 +-
 .../modules/approvals/approval-action.service.ts   |  143 +-
 .../modules/approvals/approval-request.service.ts  |    7 +
 .../modules/approvals/approval-subject-adapter.ts  |    8 +
 apps/operations-web/app/components/app-header.tsx  |    3 +
 .../test/inventory-adjustment-ui.test.tsx          |   18 +-
 .../test/inventory-ledger-ui.test.tsx              |   13 +-
 package.json                                       |    6 +-
 packages/api-client/src/generated.ts               | 6785 ++++++++++++-------
 packages/api-contract/openapi/v1/openapi.yaml      | 6896 ++++++++++++++------
 packages/api-contract/test/contract.test.ts        |   25 +-
 packages/database/src/types.ts                     |    4 +-
 packages/database/test/migrations.test.ts          |   74 +-
 tools/bootstrap-uat-authority/src/bootstrap.ts     |  108 +-
 vitest.config.ts                                   |    2 +-
 19 files changed, 9820 insertions(+), 4340 deletions(-)
```

## 22. git status --short

```text
 M AI_CONTEXT.md
 M INDEX.md
 M apps/api/src/app.module.ts
 M apps/api/src/local-uat/approval-setup.cli.ts
 M apps/api/src/local-uat/approval-setup.ts
 M apps/api/src/modules/approvals/approval-action.service.ts
 M apps/api/src/modules/approvals/approval-request.service.ts
 M apps/api/src/modules/approvals/approval-subject-adapter.ts
 M apps/operations-web/app/components/app-header.tsx
 M apps/operations-web/test/inventory-adjustment-ui.test.tsx
 M apps/operations-web/test/inventory-ledger-ui.test.tsx
 M package.json
 M packages/api-client/src/generated.ts
 M packages/api-contract/openapi/v1/openapi.yaml
 M packages/api-contract/test/contract.test.ts
 M packages/database/src/types.ts
 M packages/database/test/migrations.test.ts
 M tools/bootstrap-uat-authority/src/bootstrap.ts
 M vitest.config.ts
?? 00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md
?? 09-runbooks/F4_LOCAL_UAT.md
?? apps/api/src/local-uat/purchasing-config.ts
?? apps/api/src/modules/purchasing/
?? apps/api/test/contract/purchasing-ceremonies.integration.test.ts
?? apps/api/test/contract/purchasing.http.integration.test.ts
?? apps/api/test/helpers/
?? apps/api/test/security/purchasing-completion.postgres.integration.test.ts
?? apps/api/test/security/purchasing.postgres.integration.test.ts
?? apps/api/test/unit/
?? apps/operations-web/app/master/suppliers/
?? apps/operations-web/app/purchasing/
?? apps/operations-web/test/purchasing-ui.test.tsx
?? e2e/purchasing-core-ui.spec.ts
?? evidence/f4/
?? packages/api-contract/test/purchasing-contract.test.ts
?? packages/database/migrations/000022_f4_purchasing_core.sql
?? packages/database/migrations/000023_f4_purchasing_integrity.sql
?? packages/database/src/purchasing-types.ts
?? tools/bootstrap-uat-authority/src/purchasing.ts
?? tools/bootstrap-uat-authority/src/receipt-policy.ts
?? tools/bootstrap-uat-authority/test/receipt-policy.test.ts
```

This new verification report is inside the already listed untracked evidence/f4/ directory. All source remains uncommitted; staging was not changed.

## 23. Preservation, evidence and checkpoint boundary

- HEAD/origin/main remain 638ae7b01ff05727c4e5d08ed866f7ec37994eb4.
- Existing stash unchanged: 2074f7feed1232d9838ceccd1f513037e68db8f6, stash@{0}, backup approval WIP before laptop migration.
- Existing F2 tag reference unchanged: 4300d8fded5a2d6315e156f6839abdd3d45c9adb, refs/tags/f2-a-v1.
- No F2 production source/migration changed. Two F2 test-harness input improvements retain assertions; all native/full UI/browser regressions pass and active historical data comparisons pass.
- No reset, clean, rebase, stash alteration, history rewrite, commit, push or tag. No other vertical slice started. Credentials/.env were not committed or copied into reports.
- Full private sanitized logs, JSON results, source-safety checks, migration state, active manifests and immutable recovery evidence: .local/f4-verification-20261008/. These are ignored runtime artifacts, not checkpoint source.
- Primary machine-readable results: deduplicated-results-final.json, full-coverage-summary-final.json, active-configuration-result.json, active-receipt-authority-result.json, active-smoke-result.json, active-final-readonly.json and source-safety-final.json in that directory.
- Active local stack remains READY with dedicated F4 UAT evidence preserved. Disposable local verification infrastructure remains isolated; no database was dropped or destructively reset.

F4 AUTOMATED VERIFICATION: PASS — READY FOR SOURCE-CONTROL CHECKPOINT REVIEW
