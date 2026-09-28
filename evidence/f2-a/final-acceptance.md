# F2-A Final Acceptance Evidence

**Acceptance date:** 2026-09-28  
**Status:** ACCEPTED / LOCKED  
**CI-verified baseline commit:** `ecf37ff00cfd90e9a31cf7e8e29035ad89c020b1`  
**Workflow:** `.github/workflows/ci.yml`

## CI evidence reviewed

The Product Owner confirmed the latest GitHub Actions workflow is fully green for the baseline above. No run ID or URL was supplied, so none is invented. The checked-in workflow pins Node.js `24.20.0`, pnpm `11.19.0`, and PostgreSQL `17.9`; applies and verifies all forward migrations; executes the PostgreSQL-native suite; validates/regenerates OpenAPI and checks generated-client freshness; and runs format, lint, typecheck, coverage/tests, production dependency audit, build, and Chromium E2E.

The current PostgreSQL-native inventory is 42 cases. Ten are transfer-native cases covering concurrent dispatch, concurrent receipt, competing reservations, opposite-direction transfer locking, paired dispatch/receipt conservation, zero in-transit completion, dispatch/receipt deduplication, exactly-once discrepancy resolution, and failure rollback. The owner-confirmed green workflow records **PASS-CI (42/42)** on PostgreSQL `17.9`.

Local substitute results are not represented as PostgreSQL-native evidence.

## Former blocker closure

| F2-A.8a blocker | Closure evidence | Status |
|---|---|---|
| Transfer exact-decimal arithmetic | Commit `c6e4ae1`; bigint/string quantity helpers and unsafe-magnitude regression coverage | CLOSED |
| Transfer discrepancy DB immutability | Commit `728a20b`; forward migration `000020` and lifecycle/append-only database tests | CLOSED |
| Scope-aware workflow pagination | Commit `1eaaa04`; authorization predicates execute before cursor/page truncation for transfer, adjustment, and opname | CLOSED |
| Complete Transfer OpenAPI/client contract | Commit `f88f3d3`; closed response schemas, exact decimal strings, generated client, and contract tests | CLOSED |
| PostgreSQL-native Transfer evidence | Commit `ecf37ff`; ten real PostgreSQL cases included by `pnpm test:postgres` and green in CI | CLOSED |

## Remaining findings

No remaining finding blocks F2-A acceptance. Two items are retained as non-blocking hardening:

- `stock_transfer_items.received_qty_base` and `accounted_qty_base` do not yet have additive database upper-bound constraints against the requested quantity. Canonical service commands enforce the bounds; direct writes remain outside the supported application boundary.
- Dedicated transfer negatives are not exhaustive for every wrong-company/wrong-scope and injected audit/outbox/idempotency failure combination. Cross-cutting F0-A authorization, DENY-wins tests, workflow pagination isolation, transfer command tests, and PostgreSQL-native rollback evidence remain green.

## Final verdict

**F2-A INVENTORY & WAREHOUSE TRANSFER SPINE — ACCEPTED / LOCKED.**

Purchasing and every other later slice remain unauthorized by this record.
