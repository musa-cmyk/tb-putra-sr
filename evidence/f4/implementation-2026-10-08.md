# F4 Purchasing Core implementation checkpoint - 2026-10-08

Implementation complete at source level; owner-approved final automated verification is pending. This document does not claim runtime, migration, integration, or UAT PASS.

## Recovery and authority

HEAD and local origin/main remain 638ae7b01ff05727c4e5d08ed866f7ec37994eb4. All 54 original F4 WIP paths remain present. The ignored recovery snapshot matches all original manifest hashes. Existing WIP was continued without resetting, cleaning, reparenting Git history or rebuilding the slice from zero.

Owner Option 1 is recorded as F4-DEC-009A in 00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md. It resolves CMD-08/F4-DEC-009: explicit company/SKU/effective-period batch_required and expiry_required booleans; both false allowed; no applicable policy or ambiguity blocks posting; no production defaults or historical backfill.

Authorities: PRD_FINAL; locked Purchasing business rules, workflow, Database/API/Wireframe/Acceptance Criteria; Technical Contract and F0-B/F1-A/F2-A addenda; additive F4 owner decisions. Relevant acceptance paths include AC-PUR-01/02 and generic authorization/idempotency/OCC/atomicity criteria; API CMD-08, CMD-14, PUR-07; F4-DEC-001..015/009A/011A.

## Audit findings resolved

| Finding | Source implementation now present | Verification state |
|---|---|---|
| P0-1 PO master revalidation | Submit and final activation revalidate supplier, branch/warehouse, active SKU/product/base and purchase UOM, effective conversion, precision, commercial totals and explicit supported tax configuration under transaction locks. | Static checks passed; native regressions written. |
| P0-2 domain cancellation | Uses canonical F0-B action service, request-first locking, current session/security epoch, domain permission/scope, OCC, canonical EXPIRED materialization, cancellation action/audit/outbox. Expiry commits alone, abandons command claim and reports conflict; explicit retry can withdraw PO. | Native expiry/multi-step/rollback cases written. |
| P0-3 immutable-parent attack | Forward migration 000023 uses OLD parent for UPDATE/DELETE, NEW for INSERT; independent identity/parent guards prevent reparenting PO/GR/reversal/contact rows. Invoice/evidence history is append-only. | Native immutable-parent cases written; migration not applied. |
| P0-4 scope/ownership | Invoice list/detail/create/replay/post check all linked GR company/branch/warehouse contexts, DENY wins. Quarantine destination ownership is revalidated at posting. F2 non-warehouse location shape retained. | HTTP/native scope cases written. |
| P0-5 reason semantics | Active Purchasing reasons enforce requires_note and requires_attachment. Missing attachment is validation failure; unverified arbitrary reference cannot satisfy canonical attachment requirement. | Native failure/rollback cases written. |
| P0-6 Inventory boundary | GR/reversal use InventoryPostingService transaction port exclusively. No direct ledger or balance writes in Purchasing business code. | Existing exact-once/reconciliation tests retained. |
| P1-7 contacts | Nested and standalone supplier contact read/mutation endpoints, explicit controller injection, canonical authorization/OCC. | Real Nest HTTP cases written. |
| P1-8 PO lifecycle | Draft/revision, submit/resubmit, frozen proposal, F0-B RETURN projection, REJECT, cancel, CLOSE, append-only sent evidence, detail histories and OCC. | Native/HTTP/UI cases retained and extended. |
| P1-9 GR | Draft/post, partial/concurrent PO receiving, active master/precision checks, location/reason inspection, quarantine/discrepancies, controlled non-PO/over-receipt approvals and atomic progress. | Native/HTTP/UI cases written. |
| P1-10 batch/expiry | Authorized policy CRUD; company/SKU scope; overlap exclusion plus serialized application checks; posting-time resolution and immutable policy evidence with DB lineage validation. No seed/backfill. | HTTP/native/UI/contract cases written. |
| P1-11 posted event | Single purchase.goods_receipt.posted event follows Lock API CMD-08 (success 200). No established old-event consumer found; no duplicate emitted and historical outbox is not rewritten. | Contract/native assertions written. |
| P1-12 invoice matching | Serializes with PO/GR corrections; cumulative line reservations; exact frozen PO net price/discount/tax allocation and separate net/tax checks; incomplete commercial verification is MISMATCH. | Native matching/concurrency/rollback cases written. |
| P1-13 API response | Invoice create includes version_no and declared fields, ETag; policy/contact/options/history schemas and generated client aligned. | Source typechecks/contract cases written. |
| P1-14 compatibility | Historical PO approve delegates to generic F0-B, requiring locked domain permission plus generic authority and both document/request versions. Canonical goods-receipts and master supplier UI routes retain WIP aliases. | Real HTTP replay/OCC cases written. |
| P1-15 numbering | Company/type serialization, branch precedence, period counters, allocation uniqueness and history across successor config; used identity/format immutable. | Native rollover/successor/concurrency cases written. |
| P1-16 Purchase Return | F4-DEC-014 internal transaction-bound physical integration port retained; public return/settlement remains deferred within the additive Core scope. | Native downstream double-reduction guard retained. |
| UI-17..21 | Supplier/contacts, PO, GR, receiving queue, invoice and detail views; commercial quantities/UOM/prices/discount/tax/progress/locations/metadata/inventory evidence; data-driven reasons/locations; barcode lineage; loading/empty/forbidden/error/OCC/state/approval/session states and scope-keyed isolation. Explicit receipt-policy screen added. | UI/Playwright source written; no browser campaign run. |
| Tests-22..26 | Native PostgreSQL, real Nest authenticated HTTP, unit, contract, ceremony replay, UI and Playwright cases; both native suites wired into canonical test:postgres. OpenAPI generation is deterministic. | Written/static-compiled only. |
| UAT-27 | Local-only opt-in authority, approval and numbering/reason ceremonies preserved; explicit receipt-policy workflow; replay/drift checks and runbook updated. | No ceremony executed against active DB. |

## Migration, API and governance changes

- Existing uncommitted 000022 supplies the additive F4 Core tables/permissions; no applied F2 migration was edited.
- New forward-only 000023 adds company/SKU receipt policies, non-overlap and identity checks, immutable GR policy proof, integrity repairs and four policy permission catalog entries. It grants no role/business authority or default policy.
- Policy application routes: GET/POST /api/v1/master/skus/{skuId}/receipt-policies; PATCH /{id}; POST /{id}/deactivate. Current authorization, idempotency, OCC, audit and transactional outbox apply.
- New policy permissions: master.sku_receipt_policy.read/create/update/deactivate. Explicit authorized IAM configuration is required; none is automatically granted to SYSTEM_ADMIN or existing business roles.
- Full OpenAPI comparison preserves all 94 baseline path items and 145 schemas, plus outer metadata. F4 adds 27 path items, 39 schemas and the Purchasing tag. Histogram diff is additive for YAML/generated client; default Git matching heuristics exaggerate block moves.
- No production thresholds, tolerance, tax calculation, costing, non-PO allowance, numbering format, payment or settlement defaults were chosen.

## PO, GR, reversal and inventory invariants

PO operations have zero stock effect. Goods Receipt posting, policy proof, exact canonical Inventory posting, net PO progress, audit, outbox and idempotency result share the transaction. Rejected-at-dock quantity never enters normal stock.

Linked partial reversal uses the same command for single/multiple lines and full remaining quantities. Original GR remains immutable; cumulative prior reversals and canonical Purchase Return physical evidence reduce remaining capacity. Canonical inventory lineage and available stock are checked, concurrency is serialized, and net PO progress returns to existing receiving states. No presentation-only reversal states were added to goods_receipts.status. REJECT/RETURN approvals do not mutate stock.

The 17 original deterministic reversal scenarios remain in the native suite, including cumulative/concurrent limits, exact-once replay, original immutability, prior physical return, wrong lineage, negative-stock failure, rollback and audit/outbox atomicity.

## Remaining CONFIG and intentional dependency gates

No new material owner decision was identified. The batch/expiry blocker is resolved at source level. Final runtime confidence remains pending the separately authorized campaign.

- Approval bands, tolerance, price variance, tax computation/rounding, costing, non-PO allowance, production numbering and financial settlement stay CONFIG/PENDING.
- Batch/expiry physical reversals/returns fail closed until canonical Inventory allocation can prove physical batch lineage. No substitute allocation or negative-stock override is invented.
- Attachment-requiring reasons fail closed without a canonical attachment verification provider.
- Invoice drafts reserve linked quantities; undefined commercial fractional allocation is MISMATCH. Finance POST remains DEPENDENCY_UNAVAILABLE with DRAFT unchanged; no fake payable/settlement or invoice correction workflow is invented.
- Public Purchase Return is deferred by F4-DEC-014; the internal physical-evidence boundary is implemented.
- Local verification must explicitly configure each fixture SKU policy via the authorized workflow. No ceremony supplies it silently.

## Tests written, not executed

| Suite | Cases in source |
|---|---:|
| apps/api/test/contract/purchasing-ceremonies.integration.test.ts | 11 |
| apps/api/test/contract/purchasing.http.integration.test.ts | 20 |
| apps/api/test/security/purchasing-completion.postgres.integration.test.ts | 32 |
| apps/api/test/security/purchasing.postgres.integration.test.ts | 45 |
| apps/api/test/unit/purchasing-quantity.test.ts | 24 |
| apps/operations-web/test/purchasing-ui.test.tsx | 17 |
| e2e/purchasing-core-ui.spec.ts | 2 |
| packages/api-contract/test/purchasing-contract.test.ts | 9 |
| Total | 160 |

Counts expand literal parameterized cases; they are source inventory, not PASS totals. Zero tests were executed in this implementation task. No coverage, PostgreSQL, HTTP, UI, Playwright, full regression or active UAT campaign was run. Migrations 000022/000023 were not applied by this task.

Both native Purchasing suites are included in root test:postgres; existing CI invokes the canonical PostgreSQL command. No mock replaces the required native campaign.

## Static verification results

- PASS: TypeScript API source plus Purchasing test source (noEmit).
- PASS: Operations UI, database package, generated API client and UAT authority tooling typechecks.
- PASS: changed-files ESLint; affected UI files checked again after final edits.
- PASS: changed-files Prettier check; no repository-wide formatting. Ignored Markdown/generated sources follow repository conventions.
- PASS: OpenAPI lint and deterministic canonical client generation.
- PASS: semantic baseline API preservation (additive Purchasing tag allowed). The initial extra-strict outer-object comparison flagged the new tag; inspection confirmed the intentional additive tag, not a baseline change.
- PASS: git diff --check; original 54-path presence and recovery snapshot hash audit.
- Secret-sensitive inspection found no real credential material or environment/runtime artifact among candidate files. One connection-pattern match is a synthetic loopback test fixture, never sourced from local environment; it is not reported here. No .env was read/copied.

## Changed files

64 candidate files: 54 original WIP paths and 10 additional files. Existing original snapshot is ignored and unmodified.

- 00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md
- 09-runbooks/F4_LOCAL_UAT.md
- AI_CONTEXT.md
- INDEX.md
- apps/api/src/app.module.ts
- apps/api/src/local-uat/approval-setup.cli.ts
- apps/api/src/local-uat/approval-setup.ts
- apps/api/src/local-uat/purchasing-config.ts
- apps/api/src/modules/approvals/approval-action.service.ts
- apps/api/src/modules/approvals/approval-request.service.ts
- apps/api/src/modules/approvals/approval-subject-adapter.ts
- apps/api/src/modules/purchasing/document-number.service.ts
- apps/api/src/modules/purchasing/goods-receipt-approval.adapter.ts
- apps/api/src/modules/purchasing/goods-receipt.service.ts
- apps/api/src/modules/purchasing/purchase-order-approval.adapter.ts
- apps/api/src/modules/purchasing/purchase-order.service.ts
- apps/api/src/modules/purchasing/purchasing-kernel.service.ts
- apps/api/src/modules/purchasing/purchasing-quantity.ts
- apps/api/src/modules/purchasing/purchasing-read.service.ts
- apps/api/src/modules/purchasing/purchasing.controller.ts
- apps/api/src/modules/purchasing/purchasing.module.ts
- apps/api/src/modules/purchasing/purchasing.schemas.ts
- apps/api/src/modules/purchasing/sku-receipt-policy.service.ts
- apps/api/src/modules/purchasing/supplier-invoice.service.ts
- apps/api/src/modules/purchasing/supplier.service.ts
- apps/api/test/contract/purchasing-ceremonies.integration.test.ts
- apps/api/test/contract/purchasing.http.integration.test.ts
- apps/api/test/helpers/purchasing-native.fixture.ts
- apps/api/test/security/purchasing-completion.postgres.integration.test.ts
- apps/api/test/security/purchasing.postgres.integration.test.ts
- apps/api/test/unit/purchasing-quantity.test.ts
- apps/operations-web/app/components/app-header.tsx
- apps/operations-web/app/master/suppliers/[id]/page.tsx
- apps/operations-web/app/master/suppliers/page.tsx
- apps/operations-web/app/purchasing/goods-receipts/[id]/page.tsx
- apps/operations-web/app/purchasing/goods-receipts/page.tsx
- apps/operations-web/app/purchasing/invoices/[id]/page.tsx
- apps/operations-web/app/purchasing/invoices/page.tsx
- apps/operations-web/app/purchasing/orders/[id]/page.tsx
- apps/operations-web/app/purchasing/orders/page.tsx
- apps/operations-web/app/purchasing/page.tsx
- apps/operations-web/app/purchasing/purchasing-api.ts
- apps/operations-web/app/purchasing/purchasing-editor.tsx
- apps/operations-web/app/purchasing/purchasing-workspaces.tsx
- apps/operations-web/app/purchasing/receipt-policies/page.tsx
- apps/operations-web/app/purchasing/receipts/[id]/page.tsx
- apps/operations-web/app/purchasing/receipts/page.tsx
- apps/operations-web/app/purchasing/receiving/page.tsx
- apps/operations-web/app/purchasing/supplier-contacts.tsx
- apps/operations-web/app/purchasing/suppliers/[id]/page.tsx
- apps/operations-web/app/purchasing/suppliers/page.tsx
- apps/operations-web/test/purchasing-ui.test.tsx
- e2e/purchasing-core-ui.spec.ts
- evidence/f4/implementation-2026-10-08.md
- package.json
- packages/api-client/src/generated.ts
- packages/api-contract/openapi/v1/openapi.yaml
- packages/api-contract/test/purchasing-contract.test.ts
- packages/database/migrations/000022_f4_purchasing_core.sql
- packages/database/migrations/000023_f4_purchasing_integrity.sql
- packages/database/src/purchasing-types.ts
- packages/database/src/types.ts
- tools/bootstrap-uat-authority/src/bootstrap.ts
- tools/bootstrap-uat-authority/src/purchasing.ts

## Git evidence

Raw tracked diff stat (untracked source is listed above and in status):

~~~text
 AI_CONTEXT.md                                      |    5 +
 INDEX.md                                           |    5 +
 apps/api/src/app.module.ts                         |    2 +
 apps/api/src/local-uat/approval-setup.cli.ts       |   20 +-
 apps/api/src/local-uat/approval-setup.ts           |   36 +-
 .../modules/approvals/approval-action.service.ts   |  145 +-
 .../modules/approvals/approval-request.service.ts  |    8 +
 .../modules/approvals/approval-subject-adapter.ts  |    8 +
 apps/operations-web/app/components/app-header.tsx  |    3 +
 package.json                                       |    5 +-
 packages/api-client/src/generated.ts               | 6785 ++++++++++++-------
 packages/api-contract/openapi/v1/openapi.yaml      | 6896 ++++++++++++++------
 packages/database/src/types.ts                     |    4 +-
 tools/bootstrap-uat-authority/src/bootstrap.ts     |   89 +-
 14 files changed, 9690 insertions(+), 4321 deletions(-)
~~~

Git status --short:

~~~text
 M AI_CONTEXT.md
 M INDEX.md
 M apps/api/src/app.module.ts
 M apps/api/src/local-uat/approval-setup.cli.ts
 M apps/api/src/local-uat/approval-setup.ts
 M apps/api/src/modules/approvals/approval-action.service.ts
 M apps/api/src/modules/approvals/approval-request.service.ts
 M apps/api/src/modules/approvals/approval-subject-adapter.ts
 M apps/operations-web/app/components/app-header.tsx
 M package.json
 M packages/api-client/src/generated.ts
 M packages/api-contract/openapi/v1/openapi.yaml
 M packages/database/src/types.ts
 M tools/bootstrap-uat-authority/src/bootstrap.ts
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
~~~

Unchanged stash:

~~~text
2074f7feed1232d9838ceccd1f513037e68db8f6 stash@{0} On main: backup approval WIP before laptop migration
~~~

Unchanged F2-A tag:

~~~text
4300d8fded5a2d6315e156f6839abdd3d45c9adb refs/tags/f2-a-v1
~~~

F2-A implementation and applied migrations through 000021 were untouched. No active database mutation, transaction smoke, credential operation, commit, push, stash write, reset, rebase or clean was performed.

F4 IMPLEMENTATION COMPLETE - AWAITING OWNER-APPROVED VERIFICATION
