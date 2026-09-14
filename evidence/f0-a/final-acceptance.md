# F0-A Final Acceptance Evidence

**Acceptance date:** 2026-09-14

**Status:** ACCEPTED / LOCKED

**Verified commit:** `2ccecfcbd14c8997bbc8797d073633cb1e2d1f57`

**Workflow:** `.github/workflows/ci.yml`

**Evidence source:** Product Owner confirmation that the latest GitHub Actions workflow completed fully green. A run ID or URL was not supplied and is not invented in this record.

## CI verification reviewed

The successful workflow used Node.js `24.20.0`, pnpm `11.19.0`, and PostgreSQL `17.9`. It completed the approved F0-A sequence:

- frozen workspace installation;
- forward migrations and schema verification;
- PostgreSQL-native integration and concurrency tests;
- OpenAPI 3.1 validation, client generation, and generated-artifact diff;
- formatting, strict type-aware lint, and type checking;
- unit, database, security, contract, and coverage suites;
- production dependency audit;
- all workspace builds; and
- Chromium desktop/mobile E2E.

The current PostgreSQL-native suite expands to nine executable cases. The green workflow therefore closes native evidence for PostgreSQL version enforcement, idempotency serialization, audit-chain serialization, hierarchy and role-interval constraints, concurrent role-assignment exclusion, the canonical company continuity-lock domain, and concurrent `SYSTEM_ADMIN` role removal, user deactivation, and company-scope removal. Result: **PASS-CI (9/9)**.

## Acceptance Criteria disposition

`manifest.json` contains 65 F0-A criteria:

- 61 `PASS`;
- one `PASS_F0A_FOUNDATION_SCOPE` (`AC-GEN-006`, because approval-request execution belongs to later modules while the F0-A policy guard is implemented);
- three `PASS_LOCAL_BASELINE` performance criteria that require pilot-volume reruns at their later environment gate;
- zero failed; and
- zero pending.

The five formerly partial UI criteria are closed by `e2e/f0a-closeout.spec.ts` across desktop and 360x640 Chromium projects:

- `AC-CTX-01-01` — PASS;
- `AC-CTX-01-06` — PASS;
- `AC-ADM-01-01` — PASS;
- `AC-ADM-01-02` — PASS; and
- `AC-ADM-01-06` — PASS.

## Owner-decision enforcement

- `DEC-F0A-OWNER-01` — PASS. `SYSTEM_ADMIN` is the protected owner-equivalent; the database-backed company serialization guard leaves at least one usable administrator under concurrent role removal, deactivation, or required company-scope removal. No `OWNER` role was introduced.
- `DEC-F0A-OWNER-02` — PASS. Applicable remote security changes revoke affected sessions and refresh lineage atomically; old access, refresh, session, and CSRF state fails closed; reauthentication creates fresh valid state.

## Scope and blockers

The application inventory, migration inventory, OpenAPI inventory, and explicit unknown-route contract test contain no Product/SKU/UOM, pricing, public catalog, migration-import, Sales/POS, inventory-ledger, Transfer, Purchasing, Delivery, Return, Daily Cash, Reporting, or production deployment implementation. `/api/v1/products` remains a non-enumerating 404.

No F0-A blocker remains. Production integrations and effective CONFIG values remain governed by their later gates and do not reopen this acceptance.

## Final verdict

**F0-A SECURE TENANT CONTEXT SPINE — ACCEPTED / LOCKED.**

No later vertical slice is authorized by this acceptance record.
