# Customer reviewer local UAT authority — 2026-10-10

Status: LOCAL-PASS. Owner explicitly approved implementation and provisioning of
`LOCAL_UAT_CUSTOMER_REVIEWER` for the existing verified local administrator only.
Base HEAD: `d0070d5943d4b1c6390509593da1c21f0c8ecae6`;
branch: `feat/customer-master-1a1`. No commit/push or Batch 1A.2 work.

## Implementation and contract

Dedicated `pnpm bootstrap:uat-customer-reviewer` uses the existing transactional
UAT authority bootstrap, IAM continuity lock, canonical audit/outbox and affected
session revocation. No application/backend/UI/schema/API contract changes were
needed. No Docker build/restart or active migration was repeated.

References: BR-01.01/05/08, AC-ADM-01-02..05, AC-MST-02-02,
DEC-F0A-OWNER-01/02 and the explicit owner authorization. The local-only guard
checks development mode, local PostgreSQL URL, database name `tbpsr` and actual
database identity. Resolve company/administrator from existing canonical inputs;
require active protected administrator, effective COMPANY ALLOW, no COMPANY DENY.

Non-system role contains exactly `master.customer.read` and
`master.customer_type.read`, both ALLOW. Reject conflicting role identity/state,
extra/DENY permissions, another recipient, new role scope and scheduled/ending
assignments. Existing roles, including SYSTEM_ADMIN, retain their exact grants.

## Disposable verification

Independently created PostgreSQL 17.9 server, temporary storage and localhost-only
port; no active UAT volume or credentials. Canonical release applied 24 migrations
on that disposable server only; subsequent precheck applied zero migrations.

Final focused campaign: **83 PASS, 0 FAIL, 0 SKIPPED**, four files:

| Suite | PASS |
| --- | ---: |
| Customer reviewer native/HTTP/security/CLI | 31 |
| Existing F1-A authority regression | 26 |
| Existing Inventory authority regression | 6 |
| Existing receipt-policy authority regression | 20 |

Includes exact grants, protected role preservation, cross-tenant/DENY rejection,
real login and Nest production guards, forbidden Customer create/update, actual
DB identity, rollback/outbox failure, concurrent serialization, CLI execution and
replay, token-family revocation and fresh/unrelated session preservation.

Initial run: 61 PASS / 20 FAIL. New test harness used nonexistent `user_scopes.id`
and `user_roles.version_no`; corrected to canonical composite keys/fields. Two
existing CLI cases also hit Windows esbuild memory allocation failure. One worker
and `GOMAXPROCS=2` for the verification process resolved the resource failure.
Assertions were retained. Original failed log/JSON remain preserved separately.

Bootstrap typecheck, changed-files ESLint, changed-files Prettier and
`git diff --check`: PASS.

## Active UAT execution

Before execution: no reviewer role, no Customer grants and no ceremony evidence.
Target: existing local TBPSR company in PostgreSQL `tbpsr`; existing verified
bootstrap administrator. Normal authority ceremony executed once, followed by
one identical replay. No ad-hoc operational SQL.

| Verification | Count/result |
| --- | --- |
| Active non-system reviewer role | 1 |
| Exact read permission grants | 2 |
| Active administrator assignment | 1 |
| New scopes | 0 |
| Ceremony audit / outbox / idempotency result | 1 / 1 / 1 |
| Administrator sessions revoked on authority change | 1 |
| Duplicate authority/evidence or fresh-session revocation on replay | 0 |
| Existing business-table fingerprints preserved | 56 / 56 |
| Active authority/replay/HTTPS checks | 22 PASS |
| Real Chromium browser checks | 8 PASS |

Canonical session revocation increments security epoch/version, revokes the
refresh family/lineage and erases retry recovery. Unrelated sessions remain intact.
Real re-login yields both read permissions and no Customer create/update grants.
Both Customer endpoints return 200. Customer and Customer Type remain empty.

Chromium opens `/master/customers` through authorized navigation after genuine
login: Customer heading, empty state and Customer Type section are visible;
create buttons are absent. Both reads return 200. Full reload succeeds through
canonical session refresh. Screenshot captured after login; no login trace or
credential artifact. The harness blocks business mutations and issued none.
Both temporary verification sessions were logged out normally.

## Preservation and evidence

All 29 original WIP files are preserved byte-for-byte except `package.json`, whose
only additional change is the approved ceremony command. Removing that command
reproduces its original SHA-256. HEAD, branch, staging, stash and tags are unchanged.
No credential, `.env`, token, private key or customer data is included here.

Private execution logs, failed/passed test JSON, read-only verification snapshots,
source preservation manifest and browser screenshot are under the existing
private safety backup, in `customer-reviewer-20261010T045205Z-917e32ed`.

Remaining blocker: none for read-only Customer review. Creation/update authority
and Batch 1A.2 are outside this ceremony.

## Detailed owner-instruction verification

The subsequent detailed owner instruction was checked against the already
provisioned authority. No active ceremony, migration, build or restart was repeated.
The Customer-only bootstrap profile now verifies applied canonical migration
names/checksums through `000024` and all six Customer catalog permissions before
authority writes. An existing role with empty/partial permission membership is
rejected as drift rather than silently repaired. Other closed profiles retain
their existing behavior.

Fresh disposable PostgreSQL 17.9 verification: **95 PASS, 0 FAIL, 0 SKIPPED**:
Customer reviewer 43, F1-A authority 26, Inventory authority 6 and receipt-policy
authority 20. Added cases cover each missing catalog permission, missing/mismatched
`000024` metadata, partial/empty role drift, identical existing assignment without
revocation, and rollback on both audit and outbox faults. This replaces the 83-test
total as the latest focused result; the earlier failed/passed evidence remains.

Active verification used read-only probes: **14 PASS** for backup, database/volume,
migrations/catalog, administrator, unchanged roles/grants/assignments/scopes and
business data, unique ceremony evidence, canonical revocation and stack readiness.
The existing configuration remains one role, two read grants, one assignment,
zero new scopes and one ceremony audit/outbox/idempotency result each.

Latest Chromium review: **15 PASS**, including genuine re-login, Customer and
Customer Type empty states, absent create buttons, read responses 200, Product/PO/
Transfer API reads 200, all four Customer/Customer Type create/update probes 403,
screenshot, reload/session refresh and zero unexpected business commands. Its
own session was logged out normally. Seven post-browser read-only comparisons
also passed: roles, permissions, assignments, scopes, all 56 business tables,
ceremony evidence and revoked-session lineage remained unchanged.

Additional failed verification attempts are retained: a read-only catalog check
initially compared PostgreSQL collation order with JavaScript order; comparison
now checks the exact sorted set. A Node API probe could not resolve `ops.localhost`
while Chromium's explicit localhost mapping worked. The browser probe then
incorrectly called the Fetch response `status` property as a function. Both were
verification-harness defects; no application/DNS/security change or repeated
provisioning was used to resolve them. All denied-command assertions remain.

Follow-up logs, native test JSON, read-only snapshots and browser evidence are
preserved in `attachment-verification-20261010T051215Z` beneath the existing private
ceremony evidence. No full repository campaign or active native mutation test ran.
