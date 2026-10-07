# F2-A active runtime configuration remediation — 2026-10-07

**F2-A ACTIVE RUNTIME REMEDIATION: PASS — READY FOR FINAL CLOSURE REVIEW**

This additive record preserves the previous [blocked campaign](closure-verification.md), its failure history, and historical acceptance/governance documents.

## 1. Exact configuration requirement

The locked warehouse-transfer contract and service require distinct source/destination warehouses (BR-07, AC-TRF-01), with normal locations belonging to the correct company/branch/warehouse. Existing original operations-bootstrap source hierarchy and company virtual IN_TRANSIT/QUARANTINE locations are reused. The missing minimum was one destination warehouse, one normal destination stock location and one INVENTORY reason.

## 2. Second warehouse

Necessary. Distinct locations inside the original warehouse cannot satisfy the transfer contract. No new business decision was needed.

## 3. Reason semantics

One active `module=INVENTORY` reason covers adjustment, opname, transfer and discrepancy. The schema has no reason category/type column; discrepancy `SHORT_RECEIPT` and resolution `CONFIRM_SHORTAGE` are separate locked domain values. No tolerance, threshold, costing, negative override or commercial default was introduced.

## 4. Supported ceremony

`pnpm bootstrap:uat-inventory-config`, with the explicit opt-in Compose job `bootstrap-uat-inventory-config`. The operations-bootstrap database service checks explicit development/local PostgreSQL, active company/protected administrator, original bootstrap hierarchy, DENY, exact fixture semantics and replay drift. One atomic transaction creates/adopts only the closed fixtures plus canonical audit/outbox/permanent replay evidence. Application startup never invokes it; no authority/policy/session/stock writes occur.

The dedicated cold image build failed on npm registry download timeouts; its retry was interrupted by host refresh. Source build and locked local runtime checks passed. Active execution used the existing validated bootstrap-operations image and read-only mounts of validated source/root package manifest, executing the same supported command. No environment file was mounted/copied and no substitute dependency was installed. The API custody fix used the validated API build in a local offline overlay of the existing image, replacing only the compiled service file. Normal future builds incorporate the source change.

## 5. Active objects

Created exactly `UAT-F2A-DEST` (active, existing source branch, sales issue disabled), `UAT-F2A-DEST-STOCK` (active normal sellable destination-owned location), and `UAT-F2A` (active INVENTORY reason, no required note/attachment). Source/custody/history reused. Active counts: two active warehouses; one fixture warehouse/location/reason; one active INVENTORY reason; one configuration audit, outbox and replay marker; 21 unchanged migrations.

## 6. Replay

First and identical replay passed. IDs/counts/evidence/ledger/balance/revoked-session counts stayed unchanged on replay. Both fresh maker/checker sessions remained valid. No duplicate business evidence or unnecessary session revocation. Canonical F1-A SKU and existing SYSTEM_ADMIN/MASTER_DATA_ADMIN authority remained unchanged.

## 7. Targeted verification

- Final native affected suites: **79 PASS, 0 FAIL**, six files, one conditional browser case skipped in this invocation. Includes 25 configuration tests, existing operations bootstrap, policy setup, HTTP/maker-checker and portable/native transfer regressions.
- After correcting a test fixture's inferred document type, HTTP native rerun: **25 PASS, 0 FAIL**, one conditional browser case skipped.
- Final real browser/native HTTP rerun: **26 PASS, 0 FAIL, 0 SKIP**. The conditional browser case was exercised.
- Local orchestration: **10 PASS, 0 FAIL**.
- Typecheck: **24/24 tasks PASS**; operations bootstrap build **4/4 PASS**; affected API build **6/6 PASS**.
- Changed-files ESLint/Prettier, `git diff --check` and secret-sensitive inspection passed; zero secret/artifact findings. No repository-wide formatter was run.

There are **90 unique targeted automated tests PASS, 0 FAIL** (79 affected native/portable cases + one separately exercised browser case + ten orchestration cases), plus **77 PASS, 0 FAIL** in the final resumed active smoke. Configuration first/replay and adjustment proposal/post/retry checks completed before the resumed smoke and their evidence was retained. Overlapping reruns are not counted as additional unique tests. The original phases 1–8 campaign was not repeated. Disposable native databases were separate from active TBPSR; destructive fixture/fault-injection SQL never targeted active data.

## 8. Active adjustment

PASS. Dedicated SKU `UAT-F2AUTO-F4159485` started without stock. Proposal PENDING_APPROVAL, unapproved post denied, maker self-approval denied, independent approval without early movement, then explicit post +20 PCS. Identical retry kept one posting/ledger/audit/outbox; posted document rejected edits. PCS scale-zero quantities were submitted as integers, preserving existing unit validation.

## 9. Active opname

PASS. Frozen DRAFT snapshot captured 20 PCS; count 21 produced +1 variance. Review became pending without movement, maker denial/checker approval preceded separate posting. Posting/retry produced one canonical +1 effect. Terminal count edit denied.

## 10. Active transfer/receipt

PASS. Valid source/destination, REQUESTED without movement/reservation, independent final approval reserved 4 PCS, dispatch moved source 21→17 and transit 0→4. Receipt accepted 3 and recorded shortage 1, destination 0→3, transit 4→1. Dispatch/receipt retries produced no duplicate effects. Explicit completion occurred after resolution/reconciliation; terminal cancel denied. Reservation CONSUMED with zero remainder.

## 11. Active discrepancy

PASS. Canonical reason-backed SHORT_RECEIPT quantity 1. Unresolved discrepancy blocked completion. CONFIRM_SHORTAGE proposal left transit unchanged until checker approval; maker self-approval denied. Approval atomically resolved the discrepancy and consumed one transfer-attributed transit PCS. All dispatch/receipt headers/items remained identical.

## 12. Reconciliation

PASS. Seven ledger rows, five postings, net ledger/balance sum exactly 20 PCS: adjustment +20, opname +1, paired dispatch/receipt zero-sum, confirmed shortage −1. Every location balance matches its ledger: source 17, destination 3, transit 0, quarantine 0. No unresolved reservation remains.

## 13. Security

PASS. Normal HTTPS, trusted local CA, session cookies, CSRF, bearer and idempotency/OCC paths were used. Independent non-system maker INVENTORY_OPERATOR and checker CONVERSION_CHECKER with exactly two approval permissions. Both live contexts included source/destination. Wrong company contexts were denied; checker inventory creation/dispatch/receipt were denied; four maker self-approval attempts were denied; four canonical checker approvals/actions exist. Native regression also proves destination DENY blocks approval/reservation. No SYSTEM_ADMIN business authority or security bypass was added.

## 14. Audit/outbox

PASS. One atomic configuration audit/outbox/marker. Adjustment/opname document, posting, ledger, balance and audit transaction evidence verified; outbox creation timestamps matched that transaction (publication legitimately updates outbox rows later). Shortage approval/discrepancy/resolution/posting/ledger/transit balance/audit share a committed transaction. Required domain audit/outbox events each exist exactly once. Selected configuration/document events: **12/12 published locally, zero pending, zero errors**. No cloud service was used.

## 15. Defects and preserved failures

The native receipt-versus-shortage race failed on a later schedule after previously passing. Receipt already serialized on the parent domain lock but relied on pooled company transit balance; after shortage approval, another transfer's custody could fund an excessive receipt. The narrow fix checks aggregated physical receipt quantity per SKU against transfer-attributed custody under that existing lock before any posting. A deterministic HTTP regression proves approval-first receipt rejection without consuming unrelated custody or writing receipt evidence; the original concurrent assertion remains unchanged. All affected tests passed afterward.

Changed MJS lint initially lacked the typed-rule exemption/Node globals required by the existing ESLint setup. Added an MJS-only configuration; TypeScript type-aware lint remains enabled. The added test fixture type was corrected after lint identified it.

Active harness failures were preserved and resumed using the same SKU/documents: scale-zero PCS payload rejected trailing decimal scale; JSONB object-key ordering required semantic response comparison; an adjustment proof query wrongly assumed a header posting column rather than canonical posting reference. These were verification-harness corrections, not production validation changes. A browser rerun first failed before tests because the disposable PostgreSQL loopback port changed after Docker restart; updating its verified binding yielded 26 PASS. Interrupted runs, approval-review usage interruption and the registry image-build failure remain in local records. Prior blocked evidence was not rewritten.

## 16. Remaining blocker and boundaries

No remaining functional blocker or required test failure. Cold registry access remains an environment build caveat with the validated local execution fallback documented. Only labelled disposable verification databases and the dedicated browser-server process tree were removed/stopped; active fixtures and historical evidence remain. No commit/push, history rewrite, stash mutation, destructive active operation, secret publication, new migration or Purchasing work.

## 17. git diff --stat

The exact final tracked diff and separate untracked inventory appear in [working-tree evidence](closure-runtime-remediation-working-tree.txt). Git's normal diff stat excludes untracked files; both views preserve the complete existing WIP.

## 18. git status --short

See the same exact [working-tree evidence](closure-runtime-remediation-working-tree.txt). Baseline HEAD `9221937afc051d4b49b49665e74dda6fa32cf95e` and stash `2074f7feed1232d9838ceccd1f513037e68db8f6` remain unchanged. Ignored local runtime/build/browser/verification artifacts and credentials are excluded.

## Final source-control checkpoint — 2026-10-07

The owner authorized the final checkpoint after functional closure. All original 68 WIP files were classified in the appended working-tree audit. No unrelated file, secret, local environment, runtime/coverage/browser artifact or temporary database is included. The canonical generated reservation client was regenerated and compared exactly; its contract change is intentional. Only the two Next-generated route import changes were safely restored.

Final local gates:

- PostgreSQL 17.9 clean migration, checksum, release and replay through 000021: PASS.
- Full coverage: **616 PASS, 0 FAIL**, with 49 conditional cases exercised separately.
- Native campaign: **128 PASS, 0 FAIL**; both conditional browser cases subsequently exercised.
- Real browser/native/configuration rerun: **66 PASS, 0 FAIL, 0 SKIP**.
- Official local Pub/Sub emulator: **1 PASS**. All **665 distinct Vitest cases** were exercised successfully across these invocations; overlapping reruns are not added.
- Full desktop/mobile Playwright: **42 PASS, 0 FAIL**. Orchestration: **10 PASS, 0 FAIL**.
- API/Operations/package typecheck: **24/24 tasks PASS**. Full build: **17/17 tasks PASS**.
- OpenAPI/canonical generated freshness, changed-files ESLint/Prettier, diff and secret-sensitive checks: PASS. Production dependency audit: **zero vulnerabilities**.
- Previously completed active runtime: **77 checks PASS**; exact stock/ledger reconciliation, immutable evidence and local audit/outbox publication remain verified. This checkpoint created no additional active stock fixture.

The first checkpoint coverage invocation failed one CLI guard test: its default 5-second test budget was shorter than its two independently bounded 15-second subprocesses. The test now has a 40-second outer budget; child deadlines and every exit/stdout/stderr/security assertion are unchanged. Focused CLI, native/configuration/browser and full coverage reruns passed. No production behavior changed during this checkpoint. The earlier custody defect, failed verification records and failed run/log history are preserved.

Focused source commits:

- `b5ab4b7c7a71f6266399050b0bdf6bebaa8bae4b` — fix: harden inventory approvals and transfer custody
- `36996b86d14563f2095f40b0c73087ee5d8f6255` — feat: complete F2-A inventory reads and operations UI
- `77017710ccfb9f884e5f2a3f4501a7659ebede83` — feat: add explicit local F2-A UAT ceremonies

Historical acceptance/manifest/failed verification records are not rewritten. The existing `f2-a-v1` tag points to historical acceptance commit `4300d8fded5a2d6315e156f6839abdd3d45c9adb` and is preserved. A different new tag name requires an owner decision; no tag is moved or invented. Existing stash remains untouched. Purchasing remains unauthorized.

Local gates are PASS. Normal push and final-HEAD GitHub Actions are the remaining source-control closure gate; their results will be recorded additively after completion.

## Source-control CI confirmation — 2026-10-07

The four focused source/evidence commits were pushed normally to `origin/main`, ending at `d2f269b456f22cd0445e7d317db538bbee5d2f30` (`docs: record F2-A closure verification and preserved failures`). GitHub Actions [run 37627555010](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/37627555010) completed **SUCCESS** for that exact HEAD. Migration release, PostgreSQL regressions, OpenAPI/generated freshness, format, lint, typecheck, coverage, production dependency audit, builds and full Playwright E2E all passed.

This confirmation is additive evidence only. Its documentation commit will be pushed normally and its own final-HEAD Actions result must pass before the final closure report. No history, failed evidence, historical tag or stash was rewritten; no application behavior or active stock fixture changed. There is no remaining functional blocker. Purchasing has not started.
