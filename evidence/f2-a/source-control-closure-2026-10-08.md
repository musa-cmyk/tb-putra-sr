# F2-A source-control closure provenance — 2026-10-08

## Classification completed before staging

Baseline HEAD: `5e776d4fef4eafe5401e70205a19b5d59396ac31`. Its [GitHub Actions run 37630090929](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/37630090929) completed SUCCESS. The preceding implementation, remediation, failed verification records and green checkpoints remain in history.

The pre-staging inventory is **14 modified tracked files and 41 untracked files**. Actual tracked hunks, every new source file, parsed OpenAPI changes and generated TypeScript declarations were inspected. A private local byte manifest preserves the 54 F4 files for the post-commit comparison. No secret file is part of that manifest.

| Class                                | Current disposition                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| A — F2-A source required             | Zero unstaged source deltas. Complete source is already committed in the baseline history.                                                        |
| B — F2-A test/runbook/evidence       | Recovery audit and this provenance document only; both are intended tracked Markdown evidence.                                                    |
| C — F4 partial WIP                   | All 54 files in the inventory below: 14 tracked edits and 40 untracked files. Preserve, exclude from index.                                       |
| D — generated/build/runtime artifact | Zero visible untracked artifacts. Ignored local tools, manifests, reports, runtime/browser/coverage/build output and credentials remain excluded. |
| E — mixed/uncertain                  | Zero after content/hunk/semantic inspection. No selective hunk staging or restoration is required.                                                |

The generated client is class C: it has real F4 additions and cannot be restored to HEAD. Existing F2 generated declarations are unchanged. There is no content-equivalent generated-file cleanup to perform.

| F2 evidence file                                     | Class | Purpose                                                                                                                              |
| ---------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `evidence/f2-a/resumption-audit-2026-10-08.md`       | B     | Previously completed 57-check read-only recovery, original active transaction/evidence reconciliation and preserved failure history. |
| `evidence/f2-a/source-control-closure-2026-10-08.md` | B     | This complete file/hunk provenance and narrowly scoped checkpoint verification.                                                      |

## Complete excluded F4 inventory and hunk provenance

| File                                                                 | Class | Actual change/origin                                                                                                                                        |
| -------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_CONTEXT.md`                                                      | C     | Only F4 locked-contract entry and addendum link.                                                                                                            |
| `INDEX.md`                                                           | C     | Only F4 contract introduction and authority-table row.                                                                                                      |
| `apps/api/src/app.module.ts`                                         | C     | Only PurchasingModule import and registration.                                                                                                              |
| `apps/api/src/local-uat/approval-setup.cli.ts`                       | C     | Purchasing configuration import and two Purchasing CLI switches/dispatch; existing inventory switch retained.                                               |
| `apps/api/src/local-uat/approval-setup.ts`                           | C     | Only F4 action catalog and F4 alternatives for slice/module/scope/key/event; existing F1/F2 alternatives retained.                                          |
| `apps/api/src/modules/approvals/approval-action.service.ts`          | C     | Optional RETURN projection for the new Purchasing adapter, with its lock/re-read and projection result.                                                     |
| `apps/api/src/modules/approvals/approval-request.service.ts`         | C     | Optional independent-checker policy guard and registered-adapter domain cancellation port required by Purchasing.                                           |
| `apps/api/src/modules/approvals/approval-subject-adapter.ts`         | C     | Optional independent-checker/cancellation/RETURN ports consumed by Purchasing adapters.                                                                     |
| `apps/operations-web/app/components/app-header.tsx`                  | C     | Only permission-gated Purchasing navigation link.                                                                                                           |
| `package.json`                                                       | C     | Only three Purchasing ceremony commands.                                                                                                                    |
| `packages/api-client/src/generated.ts`                               | C     | Canonical F4 paths, schemas and F4-01 through F4-25 operations plus generator formatting. AST/token comparison proves every existing declaration unchanged. |
| `packages/api-contract/openapi/v1/openapi.yaml`                      | C     | Only new Purchasing tag, paths and schemas plus serialization formatting. Parsed comparison proves all existing paths/schemas/tags unchanged.               |
| `packages/database/src/types.ts`                                     | C     | Only Purchasing schema import/re-export and DatabaseSchema extension.                                                                                       |
| `tools/bootstrap-uat-authority/src/bootstrap.ts`                     | C     | F4 closed profile, action/scope/replay keys and F4-specific drift checks; existing F2 local guard is extended to F4.                                        |
| `00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md`                  | C     | New owner-approved F4 contract, with F4-DEC-011A reversal decision.                                                                                         |
| `apps/api/src/local-uat/purchasing-config.ts`                        | C     | New Purchasing-only explicit local ceremony implementation.                                                                                                 |
| `apps/api/src/modules/purchasing/document-number.service.ts`         | C     | New document numbering service imported by Purchasing kernel; no existing F2 file changed.                                                                  |
| `apps/api/src/modules/purchasing/goods-receipt-approval.adapter.ts`  | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/goods-receipt.service.ts`           | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchase-order-approval.adapter.ts` | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchase-order.service.ts`          | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchasing-kernel.service.ts`       | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchasing-quantity.ts`             | C     | New exact quantity/reversal/PO progress utilities imported by Purchasing services/tests.                                                                    |
| `apps/api/src/modules/purchasing/purchasing-read.service.ts`         | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchasing.controller.ts`           | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchasing.module.ts`               | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/purchasing.schemas.ts`              | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/supplier-invoice.service.ts`        | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/src/modules/purchasing/supplier.service.ts`                | C     | New Purchasing module/service/adapter/controller/schema, connected to PurchasingModule.                                                                     |
| `apps/api/test/contract/purchasing-ceremonies.integration.test.ts`   | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `apps/api/test/contract/purchasing.http.integration.test.ts`         | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `apps/api/test/helpers/purchasing-native.fixture.ts`                 | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `apps/api/test/security/purchasing.postgres.integration.test.ts`     | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `apps/api/test/unit/purchasing-quantity.test.ts`                     | C     | New exact quantity/reversal/PO progress utilities imported by Purchasing services/tests.                                                                    |
| `apps/operations-web/app/purchasing/invoices/[id]/page.tsx`          | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/invoices/page.tsx`               | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/orders/[id]/page.tsx`            | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/orders/page.tsx`                 | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/page.tsx`                        | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/purchasing-api.ts`               | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/purchasing-editor.tsx`           | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/purchasing-workspaces.tsx`       | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/receipts/[id]/page.tsx`          | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/receipts/page.tsx`               | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/receiving/page.tsx`              | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/supplier-contacts.tsx`           | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/suppliers/[id]/page.tsx`         | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/app/purchasing/suppliers/page.tsx`              | C     | New Purchasing route/component/client, connected to the Purchasing workspace.                                                                               |
| `apps/operations-web/test/purchasing-ui.test.tsx`                    | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `e2e/purchasing-core-ui.spec.ts`                                     | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `packages/api-contract/test/purchasing-contract.test.ts`             | C     | New Purchasing regression/fixture source; implementation written, final F4 verification not run.                                                            |
| `packages/database/migrations/000022_f4_purchasing_core.sql`         | C     | New F4 migration 000022; absent from active database and excluded from checkpoint.                                                                          |
| `packages/database/src/purchasing-types.ts`                          | C     | New Purchasing table/schema types.                                                                                                                          |
| `tools/bootstrap-uat-authority/src/purchasing.ts`                    | C     | New Purchasing-only explicit local ceremony implementation.                                                                                                 |

All modifications in the shared approval, setup, schema, header and authority files belong to the later F4 implementation. None is required to reproduce the completed F2 runtime result. Optional domain ports are Purchasing WIP even though their filenames are generic. No file is classified solely from its filename.

## Canonical F2 closure already in history

Migration 000021, reservation permission/read/index, inventory APIs and canonical client are committed. The approval/adjustment/opname, transfer custody and two-context scope corrections are in `b5ab4b7`; inventory reads, Operations UI/conflict handling and regression sources are in `36996b8`; explicit inventory authority/checker/policy/configuration ceremonies, runbook and orchestration are in `7701771`. Verification and retained failures are documented in `d2f269b` and the green CI confirmation in `5e776d4`. Earlier F2 foundation migrations and lifecycle implementation remain in their existing history.

Representative required tracked paths include `packages/database/migrations/000021_f2a_reservation_read.sql`, `apps/api/src/modules/inventory/`, `packages/api-contract/openapi/v1/openapi.yaml`, `packages/api-client/src/generated.ts`, `apps/operations-web/app/inventory/`, `tools/bootstrap-uat-authority/src/inventory.ts`, `tools/bootstrap-uat-checker/`, `apps/api/src/local-uat/approval-setup.ts`, `tools/bootstrap-operations/src/inventory-uat-config.ts`, `infra/docker/`, `09-runbooks/F2A_LOCAL_UAT.md` and `evidence/f2-a/`. Shared working-tree files contain later F4 edits; the existing committed F2 versions remain the checkpoint inputs.

## Narrow checkpoint verification

- Unchanged local orchestration: **10 PASS, 0 FAIL, 0 SKIP**.
- Committed F2 OpenAPI lint: PASS, using an ignored isolated copy of the baseline contract/configuration.
- Committed generated-client freshness: PASS, regenerated into an ignored temporary file and compared after canonical formatting. Existing client declarations and OpenAPI paths/schemas/tags remain unchanged by F4 additions.
- Active migration inspection: all **21 exact local byte checksums PASS**, contents equivalent to HEAD; migration 000022 is not applied. Windows caveat: the active historical migrations 000009–000020 were applied from CRLF files, whereas Git stores LF blobs. Comparing raw LF blobs initially diagnosed this difference; exact original local-byte checks and separate content-equivalence checks resolve it without changing files, migration metadata or production verification. The initial diagnostic is preserved locally.
- Prior read-only recovery: **57 PASS, 0 FAIL**. Previous active smoke: **77 PASS, 0 FAIL**. No new ceremony, stock command or active fixture is needed.
- No behavior-affecting F2 source changed after the successful campaign. API/Operations typecheck, source ESLint and affected domain campaigns therefore retain their existing green baseline evidence rather than running the unfinished F4 tree. New staged files are Markdown only: changed-file Prettier, diff, staged secret/artifact inspection and WIP preservation are the additional local gates. The new committed HEAD must subsequently pass the complete normal GitHub Actions workflow.

Prior final checkpoint totals remain historical: 665 distinct Vitest cases, 42 Playwright scenarios, ten orchestration cases, 24 typecheck tasks and 17 build tasks passed. This closure does not count those as newly executed local tests or claim F4 is verified.

## Preservation and publication boundary

No application behavior, schema, permissions, policy, session, stock, audit or outbox changes are made. No files are restored or discarded. No environment content, credential, local absolute machine path, database dump, dependency directory or runtime output is included in the proposed two-file evidence commit. Previous failed evidence remains untouched.

Existing stash identity: `2074f7feed1232d9838ceccd1f513037e68db8f6`; it must remain unchanged. Historical tags are preserved; no new tag is required by this checkpoint. The closure commit is documentation-only, on main, and must be pushed normally without force. Its exact-HEAD CI outcome and final preservation checks are reported after the run completes; this document does not predict that outcome.

## Preserved checkpoint CI failure and additive security remediation

The documentation checkpoint `d3dc0850ddef3d029a8635855c9f299d59f10a60` was pushed normally. [Run 37700818758](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/37700818758) remains preserved with conclusion FAILURE. PostgreSQL regression **42 PASS**, coverage **616 PASS, 0 FAIL, 49 conditional SKIP**, migration release, generated freshness, format, lint and typecheck all passed. The failing gate was **production dependency audit**, not coverage. Build/E2E were not reached in that run.

The production Next.js 16.3.6 dependency became subject to six advisories published to the advisory database on 2026-10-07: [image optimization SSRF](https://github.com/advisories/GHSA-cjq9-62q9-8jv4), [Draft Mode cache fill](https://github.com/advisories/GHSA-3w37-wq28-93x7), [self-hosted SSG/ISR cache poisoning](https://github.com/advisories/GHSA-4jqv-mc3x-m676), [metadata route disclosure](https://github.com/advisories/GHSA-f87g-xv8r-7p7x), [cross-user SSG/ISR cache substitution](https://github.com/advisories/GHSA-mcj8-r9mp-w47p), and [development MCP endpoint disclosure](https://github.com/advisories/GHSA-39w2-rjm5-chcv). The maintainers' patched release is 16.3.8. The narrow remediation pins that version and regenerates its lockfile through the pinned pnpm version. Audit is not suppressed, downgraded or filtered.

Classification was completed before staging this follow-up:

| File/group                                        | Class | Provenance                                                                                                            |
| ------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm-workspace.yaml`                             | A     | One catalog pin: Next.js 16.3.6 to 16.3.8, for the existing Operations/Public apps.                                   |
| `pnpm-lock.yaml`                                  | A     | Next.js and its bundled env/SWC resolutions updated; importer ordering is generator output with no dependency change. |
| This additive evidence section                    | B     | Preserve the failed run, exact root cause, supported remediation and verification scope.                              |
| All 54 earlier F4 files                           | C     | Still byte-identical; none is included in the security follow-up.                                                     |
| Isolated snapshot/dependencies/build/test reports | D     | Ignored local verification output, excluded.                                                                          |
| Mixed/uncertain                                   | E     | Zero. Neither dependency file had pre-existing F4 edits.                                                              |

The initial inventory above predates creation of this classification document. The completed closure boundary now comprises two F2 evidence documents and two F2 dependency files; the 54 F4 files remain outside it. No original file was restored, no F4 hunk was separated or changed, and no historical commit/run was rewritten.

Validation uses an isolated archive of the committed F2 tree plus the two security manifests, with an independent frozen dependency install. The working-tree F4 module, migration and UI are absent from it. Production audit returns **zero vulnerabilities**; full build passes **17/17 tasks**. Business code, security guards, maker-checker, contracts, active schema and active fixtures are unchanged. No active ceremony or transactional smoke is repeated. Further affected verification and exact-HEAD CI outcome are reported after completion.

Affected isolated regression completed: **196 PASS, 0 FAIL, 2 conditional browser SKIP** across 18 Operations UI and real Nest inventory HTTP suites. API/Operations/dependent-package typecheck: **24/24 tasks PASS**. Together with the separately executed ten unchanged orchestration tests, this closure ran **206 local regression tests PASS, 0 FAIL**. The conditional browser checks retain previous successful evidence; the normal final-HEAD CI still runs full Playwright.

Changed-file Prettier for the dependency manifest and both evidence documents, whitespace/diff checks, staged secret/artifact inspection and preservation checks pass. The lockfile uses canonical pnpm generator output and remains excluded from Prettier by repository convention. No TypeScript/JavaScript source changes require a changed-file ESLint invocation; the normal CI lint gate remains unchanged. The initial CRLF-only manifest formatting diagnostic was corrected only on that changed manifest, with no semantic addition. All 54 F4 file bytes, the original tracked WIP diff and the existing stash remain identical. The security fix is a normal additional commit; the failed documentation checkpoint/run remain intact.
