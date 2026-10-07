# F2-A local inventory ceremony and verification

Status: The owner-approved minimal configuration and active transaction remediation passed on 2026-10-07: adjustment, opname, transfer/receipt, independently approved shortage, stock/ledger reconciliation and local outbox publication. See the additive [remediation record](../evidence/f2-a/closure-runtime-remediation.md). The earlier [blocked campaign](../evidence/f2-a/closure-verification.md) is preserved. This is readiness for final closure review, not an amendment of historical acceptance/governance or authorization for the next slice.

## Authority and boundaries

Use the locked F0-B approval engine, F2-A adjustment/transfer addenda, and zero-cost local pre-UAT policy. No cloud provisioning, startup default authority, opening-stock seed, direct balance SQL, self-approval, or generic inventory authority on SYSTEM_ADMIN is authorized.

`INVENTORY_OPERATOR` is a dedicated active non-system role on the existing local maker identity. Its closed catalog contains exactly 20 permissions: balance/ledger/reservation read; adjustment read/create/post; opname read/create/count/review/post; transfer read/create/update/request/dispatch/receive/discrepancy.resolve/complete/cancel. Existing F1-A authority is preserved. The role relies on the existing maker COMPANY ALLOW; existing DENY is authoritative, and conflicting authority stops the ceremony.

Reuse the independent `CONVERSION_CHECKER` identity: non-system, distinct from the maker, exactly `approval.request.read` and `approval.action.create`, exactly one COMPANY ALLOW, no competing assignment/scope. Its name does not broaden its permissions or grant inventory commands. Generic F0-B subject authorization and role snapshot remain authoritative.

## Intended supported order after owner approval

1. Use the existing [local pre-UAT runbook](LOCAL_PRE_UAT_STAGING_SIMULATION.md) to validate the Docker/PostgreSQL target and readiness. Use Node 24.20.0 and pnpm 11.19.0. Confirm the database belongs to the intended local company before writes. Apply migration `000021_f2a_reservation_read.sql` through the canonical database release/migration workflow, never ad-hoc SQL. Do not migrate an unexpected schema or rebuild/drop the database to make a ceremony pass.
2. Retain the already-approved tenant, operations, F1-A authority, independent checker, and SKU-unit configuration. Run `pnpm bootstrap:uat-checker` only when needed or to verify an identical replay. Existing `.env` supplies credentials locally; never print or copy them. Do not change checker credentials as part of inventory setup.
3. Run `pnpm bootstrap:uat-inventory`. It accepts the existing local company/admin configuration, requires explicit development/local PostgreSQL, and reconciles only its closed non-system role. Role/permission/assignment changes use the canonical affected-user session revocation helper inside the same transaction as audit/outbox evidence. Reauthenticate the maker after a changed result. Identical replay emits no duplicate evidence or unnecessary fresh-session revocation.
4. Run `pnpm uat:inventory:approval:setup`. This opt-in script builds the API and invokes the existing authenticated configuration CLI with `--inventory`. It authenticates the administrator using existing local environment, verifies live session/configuration authority, runs canonical admin policy commands in one transaction, and closes only its ceremony login afterward.
5. Verify four effective COMPANY policies, `module=inventory`, one for each action below. Each has `condition_json={}`, one active step, step 1, checker role, minimum 1, self-approval false, no expiry/TTL/SLA, no overlap. Any incompatible existing policy, condition, scope, effective date, step, or identity is a conflict; the ceremony does not overwrite owner configuration.
6. The same explicit setup creates or adopts exactly one active company virtual `IN_TRANSIT` and one `QUARANTINE` location. Both are non-sellable with no branch/warehouse and no opening stock. Existing inactive/deleted/overlapping or sellable custody stops setup. Creation audit/outbox and policy evidence are atomic. This is explicit local business configuration, not migration or startup seeding.
7. Replay authority and approval setup once. Compare identity/role/scope/assignment/policy/step/custody counts and audit/outbox/idempotency evidence; no duplication. Configuration replay does not revoke other sessions. The CLI's own fresh login/logout evidence is normal session evidence, distinct from duplicate business configuration evidence.

| Action                                   | Subject                                | Activation boundary                                      |
| ---------------------------------------- | -------------------------------------- | -------------------------------------------------------- |
| `inventory.adjustment.post`              | `inventory.stock_adjustment`           | Checker approves document; maker separately posts        |
| `inventory.opname.post`                  | `inventory.stock_opname`               | Checker approves document; maker separately posts        |
| `inventory.transfer.approve`             | `inventory.stock_transfer`             | Final approval reserves source stock                     |
| `inventory.transfer.discrepancy.resolve` | `inventory.stock_transfer_discrepancy` | Final approval activates canonical resolution atomically |

COMPANY policies resolve scoped warehouse subjects through the existing generic scope hierarchy. They do not bypass warehouse DENY or permit arbitrary source/destination locations.

## Warehouse and stock fixtures

Use approved existing company/branch/warehouse/normal stock locations. Transfers need two distinct valid warehouses; configure additional approved organization data through supported tooling/workflows rather than inventing a default second warehouse. Virtual custody is not a normal selectable warehouse. Active entity, company, source/destination scope, base unit, reason, quantity, and OCC checks remain server-side.

Use a checker-approved stock adjustment followed by explicit post for isolated workflow stock fixtures. Never insert/update stock balances or ledger manually. Opening balance migration remains governed by migration/cutover approval and is not authorized by this runbook. The approved explicit minimal configuration boundary below supplies structural organization fixtures; all business stock effects still use real HTTP commands. Honor existing unit precision: scale-zero PCS input quantities use integer strings.

## Owner-approved minimal active configuration

The owner approved a separate local configuration boundary on 2026-10-07. Locked warehouse-transfer rules require distinct source and destination warehouses; two locations within the source warehouse cannot satisfy that contract. The reason-code schema has a module, code, active state and note/attachment requirements, without a category/type field. One `INVENTORY` reason is sufficient; `SHORT_RECEIPT` and `CONFIRM_SHORTAGE` remain separate domain values.

After readiness, the existing operations bootstrap, inventory authority and approval/custody setup, explicitly run `pnpm bootstrap:uat-inventory-config`, then replay it once. The dedicated Compose job is opt-in:

```powershell
docker compose --env-file .env -f infra/docker/compose.yaml --profile uat-setup build bootstrap-uat-inventory-config
docker compose --env-file .env -f infra/docker/compose.yaml --profile uat-setup run --rm --no-deps bootstrap-uat-inventory-config
```

The command requires explicit development and local PostgreSQL, the active company, a protected bootstrap administrator and the original operations-bootstrap hierarchy. It creates/adopts only `UAT-F2A-DEST` (same approved branch, active, no sales issue), `UAT-F2A-DEST-STOCK` (normal active sellable warehouse location owned by that destination), and `UAT-F2A` (active `module=INVENTORY`, no mandatory note/attachment). Existing source and virtual custody locations are reused. UUIDs are resolved/generated; no production UUID or commercial, costing, negative-stock or tolerance default is introduced.

All three objects, one configuration audit/outbox pair and a permanent replay marker commit atomically. Conflicting, inactive, deleted, incorrectly owned, case-colliding or semantically drifted fixtures stop the command. Identical replay preserves IDs/history and adds no evidence or stock movement. Neither invocation changes authority/policies or revokes sessions. Nothing invokes this command during application startup.

If cold registry downloads prevent building the opt-in image, an existing locally validated bootstrap-operations image with the same locked Node/pnpm/dependencies may run the same command using read-only mounts of the validated `tools/bootstrap-operations/src` directory and root `package.json`. Keep environment supplied by Compose; never mount/copy `.env` into the image, install substitute dependencies or bypass target checks. This is a local execution fallback, not a different configuration implementation.

Run destructive drift/fault/race tests only against a separate disposable database. Active smoke uses a new dedicated SKU and normal HTTPS commands: approved adjustment, opname, transfer dispatch/receipt and independently approved shortage. Preserve those audit/ledger fixtures afterward. Historical failed/blocked verification records remain unchanged; remediation is recorded separately.

## Automated campaign

Owner approved and the campaign below was executed; totals and conditional-test disposition are in the verification record. For future reruns, obtain authorization for active ceremonies as appropriate. Do not set `UAT_POSTGRES_URL` to the active/canonical TBPSR database: integration fixtures create isolated companies and deliberate configuration drift/fault injection. Provision a separate migrated disposable native PostgreSQL database for that variable. Without it, portable integration fixtures use the existing PGlite helper; native race coverage is explicitly skipped.

- Run the new authority tests and existing authority/checker/ceremony tests to cover F1-A compatibility, authority/session revocation, exact permissions, DENY and identical replay.
- Run `uat-inventory.http.integration.test.ts` and `uat-inventory-setup.integration.test.ts` against the disposable native database with file parallelism disabled. Cover real Nest guards/authentication, independent maker/checker, absent policy, four policies/two custody locations, adjustment post, reject/return non-activation, opname snapshot/freeze, partial dispatch, receipt, shortage approval, reservation evidence, cross-transfer custody isolation, receipt-versus-resolution serialization, idempotency, rollback, and drift stop conditions.
- Retain and run existing native inventory posting/adjustment/opname/transfer suites, migration/database invariant suites, generic F0-B approval/security/expiration tests, and API contract/client regeneration checks. These retain concurrency, conservation, immutable evidence, version, insufficient stock and outbox atomicity coverage.
- Run Operations UI suites (including session-renewal), new inventory closure API/workspace tests, transfer UI additions, and Playwright stock/ledger/adjustment/opname/transfer/closure scenarios. Browser mocks verify presentation and transport; real HTTP/native tests verify security and stock effects.
- Then run API/Operations typecheck, changed-file ESLint/Prettier, `git diff --check`, full coverage, approved build/E2E and local orchestration tests. Record exact PASS/FAIL/SKIP totals; do not infer success from source inspection.

## Operational expectations and stop conditions

Proposal/request makes no stock movement. Adjustment/opname posting requires final approval. Transfer reservation happens on final approval; dispatch posts equal source/transit pairs, receipts post equal transit/destination or quarantine pairs. Partial dispatch is SHIPPED, receipt waits for final IN_TRANSIT. Completion is explicit and requires reconciled items/reservations/discrepancies plus zero transfer-attributed transit per SKU. Shortage approval cannot spend another transfer's custody for the same SKU. Terminal evidence stays immutable.

Missing environment, wrong target, conflicting identity/scope/policy, destructive action, unexpected schema, or required security weakening must stop. Tolerances/thresholds, negative override authority, costing, physical return/reversal, and future Purchasing/Sales modules remain governed CONFIG/PENDING or excluded. No secret, token, password hash, private key, or raw sensitive SQL belongs in evidence reports.
