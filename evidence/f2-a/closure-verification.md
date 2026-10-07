# F2-A automated verification — 2026-10-07

**F2-A AUTOMATED VERIFICATION: FAIL — NOT READY FOR CLOSURE**

Owner authorized this campaign. Phases 1–8 passed before the active local TBPSR release/ceremonies. Phase 9 configuration, replay, sessions, reads, audit/outbox and local publication passed, but the required active business transaction smoke is blocked. This additive record does not rewrite historical F2-A acceptance evidence.

Baseline HEAD remains `9221937afc051d4b49b49665e74dda6fa32cf95e`. No commit, push, history rewrite, stash mutation, cloud deployment, paid infrastructure or Purchasing work was performed. Credentials stayed in the existing local environment or process memory. No operational ad-hoc SQL was used; active inspection was read-only.

## 1. Static/source validation

PASS. Canonical OpenAPI generation/lint and generated-client freshness passed. API, Operations UI and relevant package typechecks passed (24 tasks); build passed (17 tasks). Changed-files ESLint, changed-files Prettier and `git diff --check` passed. Source and diff inspection found zero local credential/private-key/token/artifact findings. No repository-wide formatting was run.

The generated API client has a legitimate reservation API change (85 added lines); it was retained. Only the two Next-generated `next-env.d.ts` development route import changes were restored after proving the exact generated-only difference against HEAD. Ignored `.local`, build, coverage, Playwright traces/reports and portable runtime files are excluded from source-control changes.

## 2. Migration 000021

PASS on clean disposable PostgreSQL 17.9 and active TBPSR. All 21 migration files are ordered, checksums verified, `inventory.reservation.read` exists exactly once, and `stock_reservations_updated_cursor_idx` exists. Clean migration/release replay applied zero additional migrations. The clean migrated database initially had zero companies/policies: migration did not seed business authority or approval configuration.

## 3. Disposable PostgreSQL verification

PASS. A separately labelled PostgreSQL 17.9 container was used for native, destructive fixture, fault-injection and race tests. Active TBPSR was never supplied as the native-test database. Final native campaign: **95 PASS, 0 FAIL, 2 conditional browser SKIP**, 13 files. Both browser conditions were exercised separately. Clean migration, checksum, replay and release checks also passed. Only the owned disposable verification container was removed afterward; active TBPSR and its historical audit/outbox were retained.

## 4. F2-A domain totals

Focused domain suite: **43 PASS, 0 FAIL**, five files. Covers reads/reservations, adjustment, opname and transfer state/evidence, company/scope isolation, normalized quantities, OCC, immutable terminal evidence, idempotency, balance/ledger effects and rollback. Additional real HTTP/native tests exercise receiving and approval-backed shortage resolution. Counts throughout this record overlap; they must not be added as unique tests.

## 5. Security/RBAC totals

Focused approval/ceremony/security suite: **82 PASS, 0 FAIL**, six files. IAM/context/session suite: **34 PASS, 0 FAIL**, three files. Final affected native authority/checker suite: **32 PASS, 0 FAIL**, two files. The non-system INVENTORY_OPERATOR has exactly 20 intended ALLOW permissions. SYSTEM_ADMIN retained its administrative authority and MASTER_DATA_ADMIN retained its F1-A authority.

## 6. Maker-checker approval

PASS in the disposable real Nest/native harness, with normal authentication, CSRF/origin checks, guards, company context and subject scope enforcement. All four inventory actions cover pending/no early effect, independent checker approval, self-approval denial, scope denial, stale subject, duplicate request/retry and audit/outbox. REJECT and RETURN across all four actions were verified without stock activation: final augmented HTTP suite **24 PASS, 0 FAIL, 1 conditional browser SKIP** (browser executed separately).

Actions: `inventory.adjustment.post`, `inventory.opname.post`, `inventory.transfer.approve`, `inventory.transfer.discrepancy.resolve`. Adjustment/opname require separate posting after approval. Transfer approval reserves stock; discrepancy approval applies its canonical resolution atomically. No F0-B bypass or self-approval was introduced.

## 7. Concurrency/atomicity

PASS. Focused native race campaign: **32 PASS, 0 FAIL**, four files. Double adjustment/opname posting, concurrent dispatch/receipt, duplicate commands, parent transfer locking, overlapping discrepancy resolution, rollback and per-transfer/SKU custody isolation retain one canonical effect. These checks were rerun as part of the final 95-test native campaign after the last production fix.

## 8. API/contracts

PASS. Focused combined API/contract/UI campaign: **253 PASS, 0 FAIL, 3 conditional SKIP**. API checks: **64 PASS**; OpenAPI/generated-client package checks: **17 PASS**. Real Nest resolution and HTTP checks preserve real security semantics. Conditional native/CLI/browser checks were run with their infrastructure separately.

## 9. Operations UI

PASS. **172 PASS** in the combined focused campaign, including 29 session-renewal cases. Loading/empty/populated/error states, validation, forbidden, VERSION_CONFLICT, STATE_CONFLICT, missing approval, session renewal, server failure and approval status visibility are covered. Four real QueryClient populated-cache/refetch-failure cases prove stale data is hidden for overview, reservations, stock and ledger.

## 10. Playwright

PASS. Required F2-A desktop/mobile campaign: **26 PASS, 0 FAIL**. Full repository Playwright: **42 PASS, 0 FAIL**. Real transport/browser campaigns also passed: F1-A suite **15 PASS** and corrected F2-A suite **17 PASS**, including one real browser case in each. Real routes cover login/context, inventory overview, ledger, reservations, adjustment, opname, transfer, dispatch, receipt workspace, discrepancy/resolution and approval visibility. Mock browser tests verify UI/command transport; native HTTP and real browser tests verify actual service effects.

## 11. Full regression

Canonical `pnpm test:coverage` with bounded worker concurrency: **592 PASS, 0 FAIL, 47 conditional SKIP** (639 tests; 66 executed files and 10 conditional files). Coverage: statements 81.31%, branches 74.86%, functions 81.19%, lines 83.53%. Final native suite 95 PASS; full Playwright 42 PASS; local orchestration 9 PASS; builds 17/17 and typechecks 24/24 passed. F0-A, F0-B, F1-A, session/IAM, Reference Master, Product/SKU, barcode and SKU-unit maker-checker regressions passed.

## 12. Production dependency audit

PASS. `pnpm audit --prod --json`: zero vulnerabilities, 322 production dependencies (245 regular, 77 optional).

## 13. Active TBPSR release and ceremony

PASS. Canonical local pre-UAT start/release applied migration 000021 and verified all 21 checksums. Stack services, HTTP readiness and Operations HTTPS were READY. Tenant/operations/F1-A bootstrap replay remained canonical.

Explicit `bootstrap:uat-inventory` created one active non-system operator role with 20 ALLOW permissions, one effective assignment, existing COMPANY ALLOW and zero conflicting DENY. Its authority change revoked one affected maker session; the old session was rejected and a normal fresh login acquired the authority. The independent checker session remained usable.

Explicit `uat:inventory:approval:setup` created exactly four effective COMPANY-scoped `module=inventory` policies, `{}` conditions, no overlap, expiration, TTL or SLA. Each has exactly one active step: CONVERSION_CHECKER, step 1, minimum 1, self-approval false. It created exactly two active company virtual non-sellable locations: IN_TRANSIT and QUARANTINE, without stock.

Identical replay of both ceremonies preserved role/permission/assignment/scope/policy/step/custody/idempotency and business evidence counts. Both fresh maker/checker sessions remained usable. The authority replay response retains the original revocation result; it did not perform another revocation.

There is one authority audit/outbox, one inventory setup audit/outbox and two custody audit/outbox entries, plus four policy and four step creation audit/outbox entries. Two ceremony idempotency markers exist, one each. All four authority/setup/custody outbox events were published to the local emulator; zero pending events and zero outbox errors remained. The conditional emulator integration itself passed **1/1**.

## 14. Active runtime smoke

Partial PASS: **47 checks PASS, 0 executed-check FAIL**. Real validated local HTTPS/cookies/CSRF authentication verified maker/checker separation, authority revocation, fresh login, ceremony replay and authorized overview, balance, ledger, reservations, reconciliation, adjustment list, opname list, transfer list and checker inbox reads. Checker inventory access was denied. UAT-SKU-001 and existing F1-A/admin authority stayed unchanged. Configuration and reads left zero ledger rows and zero balance rows.

**Required active adjustment/opname/dispatch/receipt/discrepancy transaction smoke: BLOCKED, not executed.** TBPSR has one active warehouse and zero INVENTORY reason codes (including inactive inventory reasons). Adjustment/opname require an existing valid INVENTORY reason; transfers require two distinct valid warehouses and normal stock locations. Virtual custody cannot substitute for a warehouse. No dedicated business fixture was created because these prerequisites were absent.

## 15. Defects discovered

- Production: adjustment/opname adapters rejected their own pending or review proposal during canonical final APPROVE revalidation.
- Production: a newly added inventory role recipient could be omitted from the affected-session query, leaving the recipient's prior session active.
- Static/test defects: fixture typing, nonexistent fixture columns, outdated permission catalog expectation, incorrect expected concealment status, missing REJECT/RETURN comment, browser fixture origin, ambiguous loading locator and browser reload losing the intentionally memory-only session.
- Environment: installed Node differed from the locked version; Chromium was initially absent; competing Next dev instances shared a directory lock; host refresh stopped Docker and interrupted a coverage attempt.
- Verification-only helper: initial active read-only count used the wrong ledger table name; corrected before any ceremony or stock mutation.
- Configuration/governance gap: active TBPSR lacks required structural fixtures and a supported configuration workflow to create them.

## 16. Fixes made

Pending/review proposal revalidation now accepts those valid lifecycle states while retaining payload/version and terminal checks. Separate adjustment/opname posting remains mandatory. A newly assigned authority recipient is explicitly included in the canonical revocation set; a regression forces the follow-up lookup empty and proves revocation. No guard, role catalog, approval engine, idempotency, transaction, scope, audit or outbox semantics were weakened.

Typed-route links use the repository's URL-object convention. Fixtures use canonical schema/error/comment/origin semantics; browser navigation uses real SPA links; UI tests use specific loading locators and realistic paste input. Added stale-cache cases and desktop/mobile dispatch/receipt/discrepancy transport checks. Migration assertions now explicitly verify the 69-permission catalog, reservation permission and index. A checksum-verified portable locked Node and the pinned Chromium were installed locally; owned dev processes were sequenced and Docker restored through the supported local workflow.

## 17. Reruns and failed evidence

All corrected targets, affected suites and required broad regression reruns passed. Final coverage 592 PASS/0 FAIL, final native 95 PASS/0 FAIL, final full browser 42 PASS/0 FAIL. Failed static, native, HTTP, coverage, browser and environment attempts remain in ignored `.local/f2a-verification/logs/`, structured JSON and preserved Playwright traces/reports. An interrupted run is not counted as PASS. Source was not changed after the final production-fix regression; final documentation received changed-files formatting/checks.

## 18. Conditional tests and blocked scenarios

Coverage's 47 conditional skips were infrastructure gates, not waived failures: 44 native PostgreSQL/CLI/race tests require explicit disposable database flags; two real browser tests require the real-browser flag and port-13000 application; one Pub/Sub integration requires an emulator endpoint. All 47 exact test names were matched to passing separate campaigns (including the emulator check). No required browser scenario remains unexecuted.

The active transaction smoke is separately BLOCKED as described above; passing disposable tests do not replace that requirement. No assertions were removed and no failure was silently skipped.

## 19. Remaining blocker and decision

The active organization module exposes context selection/read, not warehouse or reason-code configuration CRUD. The only operations bootstrap creates the original one branch/warehouse/location; it uses a fixed replay boundary and rejects changed approved input. Reusing it for another warehouse would violate that boundary. Inventory ceremony intentionally creates policies/custody only, not reasons or normal warehouses.

Closure needs owner-approved additional warehouse/location and INVENTORY reason configuration through a supported explicit configuration ceremony/workflow, followed by the missing active transaction smoke. That workflow is not implemented by this verification task. No guessed names/reason semantics, ad-hoc inserts, bootstrap repurposing, opening balance seed or historical deletion was performed. This is the only remaining closure blocker; there are zero remaining executed automated test failures.

## 20–21. Working-tree snapshot

The exact final `git diff --stat`, `git status --short`, changed-file inventory and stash confirmation are recorded in [closure-verification-working-tree.txt](closure-verification-working-tree.txt). `git diff --stat` covers tracked changes only; the file inventory includes new files. Ignored runtime/evidence logs are excluded. All original WIP is retained. Stash `2074f7feed1232d9838ceccd1f513037e68db8f6` remains untouched.

**F2-A AUTOMATED VERIFICATION: FAIL — NOT READY FOR CLOSURE**
