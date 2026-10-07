# F2-A Inventory closure — implementation only

Baseline: main `9221937afc051d4b49b49665e74dda6fa32cf95e`. Historical F2-A acceptance, manifests, failed CI history, commits and stash are preserved. This additive closure is **not new acceptance evidence**. No verification campaign, active database ceremony, commit, push, release tag, or Purchasing work was performed.

## Audit and gap resolution

Authoritative reading: repository AGENTS/AI_CONTEXT/INDEX; active governance, PRD, BR-06/BR-07, database/API/wireframe/workflow/acceptance Inventory sections; F0-B execution, F1-A Product Master, F2-A stock adjustment and transfer addenda; migrations 000014–000020; historical F2-A scope/acceptance/hardening/config evidence. Existing service, controller, posting/approval adapter, read model, UI, native PostgreSQL, API/security/contract, database and browser tests were inspected. Installed Next.js client/page/search-params documentation was read before UI changes.

| Concern / trace                                   | Existing locked foundation                                                                                                              | Closure work                                                                                                                                                                                                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INV-01 stock, INV-02 ledger; AC-INV-01 scope/read | Company and warehouse/DENY-scoped filters, exact decimal strings, bounded cursor pagination, freshness metadata                         | Stock/ledger reads now use the hardened bound API session transport; balance row timestamp/latest-ledger evidence and scoped ledger navigation; failed reads hide cached evidence                                                                                    |
| INV-03 reservation evidence                       | Canonical reservations already created/consumed/released by transfer commands                                                           | Added read-only endpoint, catalog permission, strict query/closed schema/generated client, active remaining and historical evidence UI                                                                                                                               |
| Summary/reconciliation                            | Existing canonical scoped summary and source posting evidence                                                                           | Inventory overview, custody availability explanation, anomalies, open discrepancy counts, freshness and reconciliation navigation                                                                                                                                    |
| INV-10–17 adjustment                              | DRAFT → PENDING_APPROVAL → APPROVED → POSTED / CANCELLED; separate generic approval status; immutable posted lines                      | Retained workflow/atomic posting, wrote real HTTP maker-checker/post/replay/reject/return/rollback regression coverage; localized distinct version/state/policy conflict feedback                                                                                    |
| INV-20–30 opname                                  | DRAFT → COUNTING → REVIEW → PENDING_APPROVAL → APPROVED → POSTED; snapshot drift/freeze and exact variance                              | Retained snapshot/post invariants, wrote real HTTP count/review/checker/post/idempotency coverage, safe conflict/read/session UX                                                                                                                                     |
| TRF-01–10 transfer                                | Approval reservation, partial dispatch SHIPPED, final IN_TRANSIT, partial/complete receipts, explicit completion, paired ledger posting | Added zero transfer-attributed transit guard per SKU at completion; retained item/reservation/discrepancy blockers; receiving workspace/link and lifecycle gating                                                                                                    |
| Discrepancy / migration 000020                    | Append-only original discrepancy and immutable dispatch/receipt; F0-B proposal/activation; canonical disposition                        | Usable resolution-request UI with discrepancy version/idempotency; full typed request response; parent-transfer lock before discrepancy lock; shortage can only consume its own transfer's transit                                                                   |
| Four inventory F0-B adapters                      | Generic policy hierarchy, DENY, immutable policy snapshot, independent final checker                                                    | Checker read/action authorization validates both source and destination warehouse scope, including destination DENY. Unsupported non-empty conditions fail closed instead of matching every object; empty approved baseline remains supported; no threshold invented |
| Local authority/config                            | Approved master/checker ceremonies and canonical IAM/session/audit/outbox helpers                                                       | Opt-in closed INVENTORY_OPERATOR authority profile and separate explicit inventory policy/custody configuration, development/local-only, replay fingerprints, drift stop, no SYSTEM_ADMIN business permission expansion                                              |

## Architecture and database

Reuse existing Nest InventoryModule, AccessPolicyService, generic F0-B registry/action service, IdempotencyService, AuditService, OutboxService and InventoryPostingService. Posting remains transactionally append-only ledger + balance + source evidence + audit/outbox; exact decimal conversion and deterministic row/advisory locks remain server-side. Application retries preserve CSRF, auth boundary, context revision, OCC and stable idempotency. Presentation is not authorization.

New migration `000021_f2a_reservation_read.sql` inserts only the INV-03 system permission catalog entry and a `(company_id, updated_at DESC, id DESC)` reservation cursor index. Migrations 000014–000020 remain unchanged. No business role/policy/location/balance seed in migration. Migration has not been applied to the active database.

The transfer transit query joins company-scoped immutable ledger to canonical dispatch/receipt/discrepancy event lineage and IN_TRANSIT location, grouped per SKU. It includes all receipt pairs, not just the first receipt-line pointer. It prevents cross-transfer custody spending and cross-SKU netting. Discrepancy activation serializes on the same parent transfer lock as receipt/completion. Failed activation rolls back approval action/status, movement and evidence together.

InventoryPostingCommand and transaction/batch ports continue to support future purchasing/sales/delivery/return posting without importing or implementing those modules.

## Authority and explicit policy configuration

Maker role: `INVENTORY_OPERATOR`, non-system, exact 20 permissions, existing explicit COMPANY ALLOW with DENY preserved. It does not receive checker permissions. Changed authority uses canonical security epoch/session revocation and atomic audit/outbox; identical replay does not revoke a fresh session. Existing MASTER_DATA_ADMIN and SYSTEM_ADMIN permissions are preserved.

Checker role: reuse the established independent `CONVERSION_CHECKER`, non-system, exact two generic approval permissions. Existing COMPANY ALLOW and no conflicting roles/scopes are required. No self-approval or new checker credential ceremony is introduced.

Four COMPANY policies: `inventory.adjustment.post`, `inventory.opname.post`, `inventory.transfer.approve`, `inventory.transfer.discrepancy.resolve`; module inventory, `{}`, step 1, min 1, checker role, self=false, no TTL/SLA/effective end. Setup authenticates a live administrator and uses canonical configuration commands; it does not silently reconcile incompatible policy/step/identity drift.

The opt-in policy setup also creates/adopts the two mandatory non-sellable company virtual custody locations, IN_TRANSIT and QUARANTINE, atomically audited/outboxed and fingerprinted. No opening stock is seeded. Incompatible existing custody stops. F1-A defaults/actions/replay remain independent. CLI closes its own ceremony login; policy configuration does not revoke other sessions. Nothing runs at startup.

Execution order and safe disposable database requirements: [F2-A local UAT runbook](../../09-runbooks/F2A_LOCAL_UAT.md).

## Operations screens and error states

Inventory overview `/inventory`; stock balances `/inventory/stock`; scoped history `/inventory/ledger`; reservation history `/inventory/reservations`; adjustment list/detail; opname list/detail; transfer list/detail; receiving `/inventory/transfers/{id}/receive`; discrepancy resolution request and existing generic approval linkage. Existing app shell, responsive cards/tables, locale, permissions and design primitives are reused.

Loading, empty, populated, permission failure, session failure/refresh, server failure/retry, validation, OCC version conflict, lifecycle/config state conflict, missing effective policy and pending/approved/rejected/returned workflow notices are represented. State conflict is never automatically called stale version. Unknown server internals are redacted. No cached evidence/actions are rendered after a failed latest detail/read. Discrepancy actions submit a proposal with the discrepancy's OCC version; they do not approve or directly activate stock. Receipts remain unavailable for partial SHIPPED transfers. Reservations expose no arbitrary release command.

Quantities remain decimal strings; overview distinguishes operational available stock from transit/custody. Balance timestamps are labeled as balance updates, not claimed to be ledger event times; filtered ledger provides canonical event timestamps, source reference and correlation evidence.

## Test sources written, not executed

- New local inventory authority tests: exact non-system permissions, F1-A/SYSTEM_ADMIN preservation, canonical revocation and fresh-session replay, local/production target fail-closed, explicit permission DENY/rollback.
- New real Nest/Fastify HTTP suite with production auth/company/permission guards: isolated maker/checker login, policy absent, four policies/two custody, setup replay, adjustment approve/separate post/OCC/idempotency, reject/return non-activation, opname freeze/count/review/post, partial dispatch/final receipt/approved shortage/complete/reservation/audit/outbox, cross-transfer false shortage rejection, unsupported policy conditions, outbox rollback, reservation permission/filter/DENY/cursor failure, checker destination DENY with no reservation/action activation. Native-only receipt-versus-shortage race uses separately configured disposable PostgreSQL.
- New configuration integration suite: F1-A/F2-A coexistence/replay independence; condition/expiration/inactive/future/self-approval drift; outbox fault atomic rollback; inactive custody refusal.
- New API contract tests for closed INV-03 response, permission/scope/read-only operation and catalog-only migration; migration inventory expectation updated. Generated client regenerated by `pnpm openapi:generate`, not hand-edited.
- New UI transport/error tests: stock/ledger expired read refresh through bound API session with CSRF/idempotency/context; auth replacement discards old-context evidence; localized safe version/state/policy/validation/permission/session/idempotency errors.
- New overview/reservation UI tests: exact decimal rendering, permission-aware navigation, lineage/read-only history, filtering/cursor/loading/empty/forbidden/server failure.
- Existing stock/ledger fixtures now bind a realistic session; stale adjustment expectations updated. Transfer UI additions cover resolution-request OCC/idempotency/non-activation, version versus missing policy and receiving lifecycle. Browser closure scenarios cover overview/reservation navigation/read-only lineage/mobile accessibility/safe retry; existing stock browser route updated for new overview navigation.
- Existing native posting/adjustment/opname/transfer concurrency/rollback/invariants, generic approval/security/expiration, historical API/DB/UI/browser suites are retained for the deferred campaign. New portable fixtures can also use disposable native PostgreSQL; they must not target canonical UAT data.

No PASS/FAIL totals are asserted. No test, lint, typecheck, build, E2E, coverage, or runtime ceremony has been run for this closure. Canonical client generation and changed-file source formatting are implementation operations only, not verification evidence. Installed Node was 24.19.0; use locked 24.20.0 for the approved campaign.

## Governance and remaining items

No locked governance decision changed and no new business decision was invented. Policy thresholds/tolerance/negative override/costing remain CONFIG/PENDING; unsupported conditions fail closed. Manual reservation release (INV-04), external reversal (INV-13), physical-return workflow, Purchasing/Sales/Delivery/Returns implementation remain outside accepted scope. Existing cumulative quantity constraints remain service-enforced as historical acceptance documents prescribe; no destructive migration is introduced.

No known implementation blocker from source audit. Runtime/test correctness remains unverified until the owner authorizes execution. Native fixtures, locked runtime tooling and approved organization/configuration are prerequisites for that campaign, not grounds to invent company configuration now. Active DB, local credentials, canonical fixtures and stash are untouched.

FINAL AUTOMATED VERIFICATION HAS NOT BEEN RUN — awaiting owner approval.

## Subsequent owner-approved closure checkpoint — 2026-10-07

The implementation-only snapshot above is historical. Subsequent owner-approved automated verification and active remediation passed. Final local checkpoint results and preserved failure evidence are recorded in the [additive final checkpoint](closure-runtime-remediation.md#final-source-control-checkpoint--2026-10-07). This pointer does not alter the earlier snapshot or historical acceptance.

## Exact changed file inventory

Source-control snapshot: 39 modified tracked files and 17 new source/test/document files. Paths are repository-relative; no local credential files or ignored edit helpers are included.

| Status   | Exact file                                                                                                                                                           |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modified | [09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md](../../09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md)                                                             |
| Modified | [INDEX.md](../../INDEX.md)                                                                                                                                           |
| Modified | [apps/api/src/local-uat/approval-setup.cli.ts](../../apps/api/src/local-uat/approval-setup.cli.ts)                                                                   |
| Modified | [apps/api/src/local-uat/approval-setup.ts](../../apps/api/src/local-uat/approval-setup.ts)                                                                           |
| Modified | [apps/api/src/modules/inventory/inventory-read.controller.ts](../../apps/api/src/modules/inventory/inventory-read.controller.ts)                                     |
| Modified | [apps/api/src/modules/inventory/inventory-read.service.ts](../../apps/api/src/modules/inventory/inventory-read.service.ts)                                           |
| Modified | [apps/api/src/modules/inventory/stock-adjustment-approval.adapter.ts](../../apps/api/src/modules/inventory/stock-adjustment-approval.adapter.ts)                     |
| Modified | [apps/api/src/modules/inventory/stock-opname-approval.adapter.ts](../../apps/api/src/modules/inventory/stock-opname-approval.adapter.ts)                             |
| Modified | [apps/api/src/modules/inventory/stock-transfer-approval.adapter.ts](../../apps/api/src/modules/inventory/stock-transfer-approval.adapter.ts)                         |
| Modified | [apps/api/src/modules/inventory/stock-transfer-discrepancy-approval.adapter.ts](../../apps/api/src/modules/inventory/stock-transfer-discrepancy-approval.adapter.ts) |
| Modified | [apps/api/src/modules/inventory/stock-transfer.service.ts](../../apps/api/src/modules/inventory/stock-transfer.service.ts)                                           |
| Modified | [apps/api/test/security/stock-transfer.integration.test.ts](../../apps/api/test/security/stock-transfer.integration.test.ts)                                         |
| Modified | [apps/api/test/security/stock-transfer.postgres.integration.test.ts](../../apps/api/test/security/stock-transfer.postgres.integration.test.ts)                       |
| Modified | [apps/operations-web/app/components/app-header.tsx](../../apps/operations-web/app/components/app-header.tsx)                                                         |
| Modified | [apps/operations-web/app/inventory/adjustments/[adjustmentId]/page.tsx](../../apps/operations-web/app/inventory/adjustments/%5BadjustmentId%5D/page.tsx)             |
| Modified | [apps/operations-web/app/inventory/adjustments/page.tsx](../../apps/operations-web/app/inventory/adjustments/page.tsx)                                               |
| Modified | [apps/operations-web/app/inventory/inventory-api.ts](../../apps/operations-web/app/inventory/inventory-api.ts)                                                       |
| Modified | [apps/operations-web/app/inventory/inventory-i18n.ts](../../apps/operations-web/app/inventory/inventory-i18n.ts)                                                     |
| Modified | [apps/operations-web/app/inventory/ledger/page.tsx](../../apps/operations-web/app/inventory/ledger/page.tsx)                                                         |
| Modified | [apps/operations-web/app/inventory/opname/[opnameId]/page.tsx](../../apps/operations-web/app/inventory/opname/%5BopnameId%5D/page.tsx)                               |
| Modified | [apps/operations-web/app/inventory/opname/page.tsx](../../apps/operations-web/app/inventory/opname/page.tsx)                                                         |
| Modified | [apps/operations-web/app/inventory/stock/page.tsx](../../apps/operations-web/app/inventory/stock/page.tsx)                                                           |
| Modified | [apps/operations-web/app/inventory/transfers/[transferId]/page.tsx](../../apps/operations-web/app/inventory/transfers/%5BtransferId%5D/page.tsx)                     |
| Modified | [apps/operations-web/app/inventory/transfers/page.tsx](../../apps/operations-web/app/inventory/transfers/page.tsx)                                                   |
| Modified | [apps/operations-web/app/inventory/transfers/transfer-i18n.ts](../../apps/operations-web/app/inventory/transfers/transfer-i18n.ts)                                   |
| Modified | [apps/operations-web/app/lib/api.ts](../../apps/operations-web/app/lib/api.ts)                                                                                       |
| Modified | [apps/operations-web/app/lib/i18n.tsx](../../apps/operations-web/app/lib/i18n.tsx)                                                                                   |
| Modified | [apps/operations-web/test/inventory-adjustment-ui.test.tsx](../../apps/operations-web/test/inventory-adjustment-ui.test.tsx)                                         |
| Modified | [apps/operations-web/test/inventory-ledger-ui.test.tsx](../../apps/operations-web/test/inventory-ledger-ui.test.tsx)                                                 |
| Modified | [apps/operations-web/test/inventory-stock-ui.test.tsx](../../apps/operations-web/test/inventory-stock-ui.test.tsx)                                                   |
| Modified | [apps/operations-web/test/inventory-transfer-ui.test.tsx](../../apps/operations-web/test/inventory-transfer-ui.test.tsx)                                             |
| Modified | [e2e/inventory-stock-ui.spec.ts](../../e2e/inventory-stock-ui.spec.ts)                                                                                               |
| Modified | [evidence/f2-a/README.md](../../evidence/f2-a/README.md)                                                                                                             |
| Modified | [package.json](../../package.json)                                                                                                                                   |
| Modified | [packages/api-client/src/generated.ts](../../packages/api-client/src/generated.ts)                                                                                   |
| Modified | [packages/api-contract/openapi/v1/openapi.yaml](../../packages/api-contract/openapi/v1/openapi.yaml)                                                                 |
| Modified | [packages/database/test/migrations.test.ts](../../packages/database/test/migrations.test.ts)                                                                         |
| Modified | [tools/bootstrap-uat-authority/src/bootstrap.ts](../../tools/bootstrap-uat-authority/src/bootstrap.ts)                                                               |
| Modified | [tools/bootstrap-uat-authority/src/config.ts](../../tools/bootstrap-uat-authority/src/config.ts)                                                                     |
| Added    | [09-runbooks/F2A_LOCAL_UAT.md](../../09-runbooks/F2A_LOCAL_UAT.md)                                                                                                   |
| Added    | [apps/api/src/modules/inventory/stock-transfer-evidence.ts](../../apps/api/src/modules/inventory/stock-transfer-evidence.ts)                                         |
| Added    | [apps/api/test/contract/uat-inventory-setup.integration.test.ts](../../apps/api/test/contract/uat-inventory-setup.integration.test.ts)                               |
| Added    | [apps/api/test/contract/uat-inventory.http.integration.test.ts](../../apps/api/test/contract/uat-inventory.http.integration.test.ts)                                 |
| Added    | [apps/operations-web/app/inventory/inventory-errors.ts](../../apps/operations-web/app/inventory/inventory-errors.ts)                                                 |
| Added    | [apps/operations-web/app/inventory/inventory-workspaces.tsx](../../apps/operations-web/app/inventory/inventory-workspaces.tsx)                                       |
| Added    | [apps/operations-web/app/inventory/page.tsx](../../apps/operations-web/app/inventory/page.tsx)                                                                       |
| Added    | [apps/operations-web/app/inventory/reservations/page.tsx](../../apps/operations-web/app/inventory/reservations/page.tsx)                                             |
| Added    | [apps/operations-web/app/inventory/transfers/[transferId]/receive/page.tsx](../../apps/operations-web/app/inventory/transfers/%5BtransferId%5D/receive/page.tsx)     |
| Added    | [apps/operations-web/test/inventory-closure-api.test.ts](../../apps/operations-web/test/inventory-closure-api.test.ts)                                               |
| Added    | [apps/operations-web/test/inventory-workspaces-ui.test.tsx](../../apps/operations-web/test/inventory-workspaces-ui.test.tsx)                                         |
| Added    | [e2e/inventory-closure-ui.spec.ts](../../e2e/inventory-closure-ui.spec.ts)                                                                                           |
| Added    | [evidence/f2-a/closure-implementation.md](../../evidence/f2-a/closure-implementation.md)                                                                             |
| Added    | [packages/api-contract/test/inventory-closure.test.ts](../../packages/api-contract/test/inventory-closure.test.ts)                                                   |
| Added    | [packages/database/migrations/000021_f2a_reservation_read.sql](../../packages/database/migrations/000021_f2a_reservation_read.sql)                                   |
| Added    | [tools/bootstrap-uat-authority/src/inventory.ts](../../tools/bootstrap-uat-authority/src/inventory.ts)                                                               |
| Added    | [tools/bootstrap-uat-authority/test/inventory.test.ts](../../tools/bootstrap-uat-authority/test/inventory.test.ts)                                                   |

## Git diff --stat snapshot

Tracked files only; Git does not include unstaged new files in this command. New files are listed above.

```text
09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md    |   2 +
 INDEX.md                                           |   3 +
 apps/api/src/local-uat/approval-setup.cli.ts       |  10 +-
 apps/api/src/local-uat/approval-setup.ts           | 147 ++++++++++++++++--
 .../modules/inventory/inventory-read.controller.ts |  30 ++++
 .../modules/inventory/inventory-read.service.ts    |  80 ++++++++++
 .../inventory/stock-adjustment-approval.adapter.ts |   3 +-
 .../inventory/stock-opname-approval.adapter.ts     |   2 +-
 .../inventory/stock-transfer-approval.adapter.ts   |  28 +++-
 .../stock-transfer-discrepancy-approval.adapter.ts |  22 ++-
 .../modules/inventory/stock-transfer.service.ts    |  12 +-
 .../security/stock-transfer.integration.test.ts    |   2 +-
 .../stock-transfer.postgres.integration.test.ts    |   2 +-
 apps/operations-web/app/components/app-header.tsx  |   6 +-
 .../inventory/adjustments/[adjustmentId]/page.tsx  |  16 +-
 .../app/inventory/adjustments/page.tsx             |  13 +-
 apps/operations-web/app/inventory/inventory-api.ts | 166 ++++++++++++++-------
 .../operations-web/app/inventory/inventory-i18n.ts |   6 +
 apps/operations-web/app/inventory/ledger/page.tsx  |  42 +++++-
 .../app/inventory/opname/[opnameId]/page.tsx       |  17 +--
 apps/operations-web/app/inventory/opname/page.tsx  |  15 +-
 apps/operations-web/app/inventory/stock/page.tsx   |  45 +++++-
 .../app/inventory/transfers/[transferId]/page.tsx  | 132 +++++++++++++---
 .../app/inventory/transfers/page.tsx               |  15 +-
 .../app/inventory/transfers/transfer-i18n.ts       |  16 ++
 apps/operations-web/app/lib/api.ts                 |   6 +-
 apps/operations-web/app/lib/i18n.tsx               |   2 +
 .../test/inventory-adjustment-ui.test.tsx          |   2 +-
 .../test/inventory-ledger-ui.test.tsx              |  10 +-
 .../test/inventory-stock-ui.test.tsx               |  10 +-
 .../test/inventory-transfer-ui.test.tsx            |  87 +++++++++++
 e2e/inventory-stock-ui.spec.ts                     |   2 +-
 evidence/f2-a/README.md                            |   2 +
 package.json                                       |   2 +
 packages/api-client/src/generated.ts               |  85 +++++++++++
 packages/api-contract/openapi/v1/openapi.yaml      |  86 +++++++++++
 packages/database/test/migrations.test.ts          |   1 +
 tools/bootstrap-uat-authority/src/bootstrap.ts     |  85 ++++++++---
 tools/bootstrap-uat-authority/src/config.ts        |   1 +
 39 files changed, 1032 insertions(+), 181 deletions(-)
```

## Git status --short snapshot

Expanded with `--untracked-files=all` to show every new file explicitly.

```text
M 09-runbooks/LOCAL_PRE_UAT_STAGING_SIMULATION.md
 M INDEX.md
 M apps/api/src/local-uat/approval-setup.cli.ts
 M apps/api/src/local-uat/approval-setup.ts
 M apps/api/src/modules/inventory/inventory-read.controller.ts
 M apps/api/src/modules/inventory/inventory-read.service.ts
 M apps/api/src/modules/inventory/stock-adjustment-approval.adapter.ts
 M apps/api/src/modules/inventory/stock-opname-approval.adapter.ts
 M apps/api/src/modules/inventory/stock-transfer-approval.adapter.ts
 M apps/api/src/modules/inventory/stock-transfer-discrepancy-approval.adapter.ts
 M apps/api/src/modules/inventory/stock-transfer.service.ts
 M apps/api/test/security/stock-transfer.integration.test.ts
 M apps/api/test/security/stock-transfer.postgres.integration.test.ts
 M apps/operations-web/app/components/app-header.tsx
 M apps/operations-web/app/inventory/adjustments/[adjustmentId]/page.tsx
 M apps/operations-web/app/inventory/adjustments/page.tsx
 M apps/operations-web/app/inventory/inventory-api.ts
 M apps/operations-web/app/inventory/inventory-i18n.ts
 M apps/operations-web/app/inventory/ledger/page.tsx
 M apps/operations-web/app/inventory/opname/[opnameId]/page.tsx
 M apps/operations-web/app/inventory/opname/page.tsx
 M apps/operations-web/app/inventory/stock/page.tsx
 M apps/operations-web/app/inventory/transfers/[transferId]/page.tsx
 M apps/operations-web/app/inventory/transfers/page.tsx
 M apps/operations-web/app/inventory/transfers/transfer-i18n.ts
 M apps/operations-web/app/lib/api.ts
 M apps/operations-web/app/lib/i18n.tsx
 M apps/operations-web/test/inventory-adjustment-ui.test.tsx
 M apps/operations-web/test/inventory-ledger-ui.test.tsx
 M apps/operations-web/test/inventory-stock-ui.test.tsx
 M apps/operations-web/test/inventory-transfer-ui.test.tsx
 M e2e/inventory-stock-ui.spec.ts
 M evidence/f2-a/README.md
 M package.json
 M packages/api-client/src/generated.ts
 M packages/api-contract/openapi/v1/openapi.yaml
 M packages/database/test/migrations.test.ts
 M tools/bootstrap-uat-authority/src/bootstrap.ts
 M tools/bootstrap-uat-authority/src/config.ts
?? 09-runbooks/F2A_LOCAL_UAT.md
?? apps/api/src/modules/inventory/stock-transfer-evidence.ts
?? apps/api/test/contract/uat-inventory-setup.integration.test.ts
?? apps/api/test/contract/uat-inventory.http.integration.test.ts
?? apps/operations-web/app/inventory/inventory-errors.ts
?? apps/operations-web/app/inventory/inventory-workspaces.tsx
?? apps/operations-web/app/inventory/page.tsx
?? apps/operations-web/app/inventory/reservations/page.tsx
?? apps/operations-web/app/inventory/transfers/[transferId]/receive/page.tsx
?? apps/operations-web/test/inventory-closure-api.test.ts
?? apps/operations-web/test/inventory-workspaces-ui.test.tsx
?? e2e/inventory-closure-ui.spec.ts
?? evidence/f2-a/closure-implementation.md
?? packages/api-contract/test/inventory-closure.test.ts
?? packages/database/migrations/000021_f2a_reservation_read.sql
?? tools/bootstrap-uat-authority/src/inventory.ts
?? tools/bootstrap-uat-authority/test/inventory.test.ts
```

HEAD remains `9221937afc051d4b49b49665e74dda6fa32cf95e`. Existing stash remains `2074f7feed1232d9838ceccd1f513037e68db8f6 stash@{0}`, untouched. No staging, commit, push, history rewrite or next feature slice.

FINAL AUTOMATED VERIFICATION HAS NOT BEEN RUN — awaiting owner approval.
