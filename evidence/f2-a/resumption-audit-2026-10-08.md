# F2-A safe resumption audit — 2026-10-08

**F2-A ACTIVE RUNTIME REMEDIATION: PASS — READY FOR FINAL CLOSURE REVIEW**

This is a recovery audit of already-completed work, not a new business smoke campaign. The earlier blocked campaign, failed reports, successful remediation, and checkpoint history remain unchanged. This session made no application source changes, ran no migration, replayed no database ceremony, and issued no stock command.

## Reconstructed last safe completed point

| Work                                     | Implemented                                                                            | Verified previously                                                                     | Executed on active TBPSR                                          | Current disposition                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Minimal inventory configuration ceremony | Complete; tracked in `7701771`                                                         | Configuration/native/orchestration coverage passed                                      | First execution and identical replay completed                    | One destination warehouse/location/reason and one evidence/replay set still exist |
| Adjustment                               | Complete                                                                               | Maker-checker, exact-once, terminal immutability and atomic evidence passed             | Dedicated fixture posted +20 PCS                                  | Original document POSTED; no repetition needed                                    |
| Opname                                   | Complete                                                                               | Snapshot/freeze/count/approval/post/retry passed                                        | Dedicated fixture posted +1 PCS                                   | Original document POSTED; no repetition needed                                    |
| Transfer/receipt/discrepancy             | Complete; custody fix tracked in `b5ab4b7`                                             | Scope, independent approval, custody race, immutable evidence and reconciliation passed | Dispatch 4, receive 3, independently resolve shortage 1, complete | Original transfer COMPLETED and discrepancy RESOLVED                              |
| F2-A final checkpoint                    | Complete                                                                               | Preserved final local gates and subsequent green CI evidence                            | No additional active fixture                                      | Current HEAD `5e776d4fef4eafe5401e70205a19b5d59396ac31`                           |
| Newer F4 Purchasing WIP                  | Partially implemented; contract, migration, services, UI, ceremonies and tests written | Contract/client generation ran; final automated verification not run                    | Not executed; active schema has no 000022 migration               | Preserved without edits; not resumed by this F2-A request                         |

The interruption occurred during later F4 implementation, after F2-A remediation and its checkpoint had completed. The newly attached F2-A prompt describes an earlier blocker that is no longer present. The appropriate continuation was to inspect committed state and restore the existing runtime, not repeat configuration or transactional smoke.

## 1. Exact configuration requirement

The locked warehouse-transfer contract requires distinct source/destination warehouses, with company/branch/warehouse-owned normal stock locations. Existing source hierarchy and virtual custody are reused. Minimum missing configuration was one destination warehouse, one normal destination location and one INVENTORY reason; all already exist.

## 2. Second warehouse

Required by BR-07 / AC-TRF-01 and canonical transfer validation. Two locations within the original warehouse do not replace the distinct-warehouse requirement. Active TBPSR currently has two active warehouses.

## 3. Reason-code requirement

One active `module=INVENTORY` reason suffices for these fixtures. The reason schema has no category/type column. `SHORT_RECEIPT` and `CONFIRM_SHORTAGE` are separate discrepancy/resolution domain values, not extra reason codes. No business tolerance, costing or negative-stock default was added.

## 4. Ceremony/tool

The existing `pnpm bootstrap:uat-inventory-config` implementation remains unchanged in `tools/bootstrap-operations/src/inventory-uat-config.ts`, with its CLI, opt-in Compose job, regression tests and runbook. Its development/local-target checks, canonical source resolution, atomic evidence, permanent replay marker and drift rejection were already implemented and tested.

## 5. Configuration created/adopted

Previous execution created exactly `UAT-F2A-DEST`, `UAT-F2A-DEST-STOCK` and `UAT-F2A`. Current read-only verification finds one of each, valid source/destination ownership, one active INVENTORY reason and two active warehouses. Existing source/custody objects are retained. This session created/adopted zero business configuration objects.

## 6. Replay/idempotency

Previous first/replay commands both exited successfully on 2026-10-07. Current database retains one configuration audit, one outbox event and one permanent marker, whose fixture identities match preserved evidence. Replay was unnecessary and was not performed again. This audit revoked no session and created no additional document, ledger row, approval or business evidence.

## 7. Automated verification totals

Previously completed remediation: **90 unique targeted automated tests PASS, 0 FAIL**: 79 affected native/portable cases, one separately exercised conditional browser case and ten orchestration cases. The successful native report is `remediation-defect-native.json` (79 PASS, 0 FAIL); the successful browser rerun is `remediation-defect-real-browser-rerun.json` (26 PASS, 0 FAIL, 0 SKIP). Overlapping reruns are not counted again.

Previous active smoke: **77 checks PASS, 0 FAIL**. Subsequent checkpoint evidence records 616 coverage cases, 128 native cases, 66 real-browser/native rerun cases, 42 Playwright scenarios and ten orchestration cases passing; the documented distinct Vitest total is 665. These are historical results, not tests newly run on the unverified F4 working tree.

This resumption: **57 read-only recovery/readiness checks PASS, 0 FAIL**. No automated regression campaign or transactional smoke was rerun.

Some older variants contain failures or malformed redacted JSON. They are preserved. Recovery selected the valid successful rerun records and retained failed variants, including the initial 615 PASS / 1 FAIL checkpoint coverage report and its later 616 PASS / 0 FAIL report. No historical report was repaired or overwritten.

## 8. Active adjustment

Original fixture remains POSTED with exactly one +20 ledger effect and one posting audit/outbox set. Its approval/post/retry/security/immutability proof remains in the successful active result. No new adjustment was created or posted.

## 9. Active opname

Original fixture remains POSTED. Previous snapshot of 20, count 21, +1 variance, independent approval and separate exact-once posting remain verified. No new count or opname was created.

## 10. Active transfer/receipt

Original transfer remains COMPLETED, with exactly one dispatch and one receipt. Previous dispatch 4 PCS, receipt acceptance 3 PCS and retry proofs are preserved. No new dispatch or receipt was performed.

## 11. Active discrepancy

Original shortage remains RESOLVED with exactly one resolution. Previous independent approval consumed the transfer-attributed remaining one PCS; immutable dispatch/receipt evidence and denial/non-activation proofs are preserved. No new resolution was requested or approved.

## 12. Stock/ledger reconciliation

Current read-only SQL confirms seven dedicated-fixture ledger rows, five postings, net ledger and balance sum **20.0000 PCS**, zero balance/ledger mismatches and zero unresolved reservations. Source is **17.0000**, destination **3.0000**, transit **0.0000**, quarantine **0**; reserved quantities are zero. This exactly matches the preserved successful smoke result.

## 13. Maker-checker/security

Current authority verification finds one non-system INVENTORY_OPERATOR role with 20 ALLOW permissions, one independent active checker with the non-system CONVERSION_CHECKER role and exactly the two generic approval permissions, one checker COMPANY ALLOW, no conflicting checker DENY or other effective checker role assignment, and four effective inventory policies. Each action has exactly one COMPANY policy with `{}`, no unintended expiry, one active step, minimum one approval and self-approval disabled. Prior HTTP/native denial and maker-checker tests are retained; no guard or authority was changed.

## 14. Audit/outbox

Current fixture domain audit and outbox events remain exactly once; all eleven selected document/domain outbox events are published with zero errors. Including configuration, the preserved selected publication proof remains 12/12. The configuration audit/outbox/marker count is 1/1/1. Prior atomicity evidence remains unchanged.

## 15. Defects/failure evidence

No new production defect was found or fixed. The previously fixed cross-transfer pooled-transit custody race and all failed runs remain documented in the remediation record.

The first new read-only audit used an incorrect reservation column name and exited before returning its result. Only the ignored inspection script was corrected to the canonical `stock_transfer_id`; the read-only transaction could not write and its connection closed. The diagnostic failure is saved separately. No application assertion, permission or security rule was relaxed.

## 16. Remaining blocker and runtime

No F2-A functional blocker or ambiguous partial transaction remains. Before restoring application containers, PostgreSQL reported recovery complete, zero prepared transactions and zero other open transactions. Active migrations remain exactly 21, ending at 000021; 000022 was not applied.

Docker Desktop and all existing runtime containers had been stopped. This session started the existing daemon, PostgreSQL, local emulator, its existing idempotent infrastructure-only topic initializer, and existing API/worker/dispatcher/UI/gateway containers. No image was rebuilt, container recreated, migration/setup job invoked, or F4 WIP source mounted. All fourteen pre-UAT health/readiness checks now pass. Runtime is **READY**.

The newer F4 implementation remains incomplete/unverified WIP, outside this resumption scope. Its existence is not a F2-A runtime failure and is not presented as passing current source tests.

## Working-tree origin classification

- F4 contract/discoverability: modified `AI_CONTEXT.md`, `INDEX.md`; new F4 addendum.
- F4 API integration: modified `apps/api/src/app.module.ts`; new Purchasing service/controller/module files.
- F4 additive approval ports: modified the three generic approval files. They remain unverified F4 WIP; no existing F2-A source change was made during this resumption.
- F4 ceremonies/authority: modified local approval setup/CLI, root `package.json`, authority bootstrap; new Purchasing bootstrap/configuration files.
- F4 database/API models: modified database `types.ts`, OpenAPI and generated client; new migration 000022 and Purchasing table types. Generated changes remain intact pending F4 review.
- F4 Operations UI: modified app header; new Purchasing pages/components and contacts editor.
- F4 verification sources: new API quantity/native/HTTP/ceremony fixtures and tests, contract tests, UI tests and Playwright scenarios. Written, not final-run.
- This recovery: only this new evidence document is added to the visible working tree. Inspection scripts/results/failure notes remain ignored under `.local/f2a-verification/`.
- F2-A configuration, Inventory production sources, Compose/orchestration and prior evidence have no pre-existing tracked diff. No unrelated WIP was discarded or reformatted.

No credential/environment content was printed, copied into this report, committed or changed. No commit, push, history rewrite, checkout/reset/clean, or stash mutation occurred. Stash identity remains `2074f7feed1232d9838ceccd1f513037e68db8f6`. The source-control HEAD remains unchanged. A read-only `git diff --check` passed; no repository-wide formatter ran.

## 17. git diff --stat

The exact snapshot is appended below. It measures pre-existing tracked F4 WIP and excludes untracked files, including this recovery record.

## 18. git status --short

The exact final snapshot and complete individual untracked-file inventory are appended below. Only the recovery evidence record was added during this session; all prior WIP remains present.

### Exact tracked diff stat

```text
 AI_CONTEXT.md                                      |    3 +
 INDEX.md                                           |    3 +
 apps/api/src/app.module.ts                         |    2 +
 apps/api/src/local-uat/approval-setup.cli.ts       |    9 +-
 apps/api/src/local-uat/approval-setup.ts           |   13 +-
 .../modules/approvals/approval-action.service.ts   |    9 +-
 .../modules/approvals/approval-request.service.ts  |   28 +
 .../modules/approvals/approval-subject-adapter.ts  |    5 +
 apps/operations-web/app/components/app-header.tsx  |    1 +
 package.json                                       |    3 +
 packages/api-client/src/generated.ts               | 3664 ++++++++----
 packages/api-contract/openapi/v1/openapi.yaml      | 6292 +++++++++++++-------
 packages/database/src/types.ts                     |    4 +-
 tools/bootstrap-uat-authority/src/bootstrap.ts     |   29 +-
 14 files changed, 7005 insertions(+), 3060 deletions(-)
```

### Exact final short status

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
 M package.json
 M packages/api-client/src/generated.ts
 M packages/api-contract/openapi/v1/openapi.yaml
 M packages/database/src/types.ts
 M tools/bootstrap-uat-authority/src/bootstrap.ts
?? 00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md
?? apps/api/src/local-uat/purchasing-config.ts
?? apps/api/src/modules/purchasing/
?? apps/api/test/contract/purchasing-ceremonies.integration.test.ts
?? apps/api/test/contract/purchasing.http.integration.test.ts
?? apps/api/test/helpers/
?? apps/api/test/security/purchasing.postgres.integration.test.ts
?? apps/api/test/unit/
?? apps/operations-web/app/purchasing/
?? apps/operations-web/test/purchasing-ui.test.tsx
?? e2e/purchasing-core-ui.spec.ts
?? evidence/f2-a/resumption-audit-2026-10-08.md
?? packages/api-contract/test/purchasing-contract.test.ts
?? packages/database/migrations/000022_f4_purchasing_core.sql
?? packages/database/src/purchasing-types.ts
?? tools/bootstrap-uat-authority/src/purchasing.ts
```

### Complete untracked inventory

```text
00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md
apps/api/src/local-uat/purchasing-config.ts
apps/api/src/modules/purchasing/document-number.service.ts
apps/api/src/modules/purchasing/goods-receipt-approval.adapter.ts
apps/api/src/modules/purchasing/goods-receipt.service.ts
apps/api/src/modules/purchasing/purchase-order-approval.adapter.ts
apps/api/src/modules/purchasing/purchase-order.service.ts
apps/api/src/modules/purchasing/purchasing-kernel.service.ts
apps/api/src/modules/purchasing/purchasing-quantity.ts
apps/api/src/modules/purchasing/purchasing-read.service.ts
apps/api/src/modules/purchasing/purchasing.controller.ts
apps/api/src/modules/purchasing/purchasing.module.ts
apps/api/src/modules/purchasing/purchasing.schemas.ts
apps/api/src/modules/purchasing/supplier-invoice.service.ts
apps/api/src/modules/purchasing/supplier.service.ts
apps/api/test/contract/purchasing-ceremonies.integration.test.ts
apps/api/test/contract/purchasing.http.integration.test.ts
apps/api/test/helpers/purchasing-native.fixture.ts
apps/api/test/security/purchasing.postgres.integration.test.ts
apps/api/test/unit/purchasing-quantity.test.ts
apps/operations-web/app/purchasing/invoices/[id]/page.tsx
apps/operations-web/app/purchasing/invoices/page.tsx
apps/operations-web/app/purchasing/orders/[id]/page.tsx
apps/operations-web/app/purchasing/orders/page.tsx
apps/operations-web/app/purchasing/page.tsx
apps/operations-web/app/purchasing/purchasing-api.ts
apps/operations-web/app/purchasing/purchasing-editor.tsx
apps/operations-web/app/purchasing/purchasing-workspaces.tsx
apps/operations-web/app/purchasing/receipts/[id]/page.tsx
apps/operations-web/app/purchasing/receipts/page.tsx
apps/operations-web/app/purchasing/receiving/page.tsx
apps/operations-web/app/purchasing/supplier-contacts.tsx
apps/operations-web/app/purchasing/suppliers/[id]/page.tsx
apps/operations-web/app/purchasing/suppliers/page.tsx
apps/operations-web/test/purchasing-ui.test.tsx
e2e/purchasing-core-ui.spec.ts
evidence/f2-a/resumption-audit-2026-10-08.md
packages/api-contract/test/purchasing-contract.test.ts
packages/database/migrations/000022_f4_purchasing_core.sql
packages/database/src/purchasing-types.ts
tools/bootstrap-uat-authority/src/purchasing.ts
```
