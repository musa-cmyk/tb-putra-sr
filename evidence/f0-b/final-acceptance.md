# F0-B Final Acceptance Evidence

**Acceptance date:** 2026-09-20  
**Status:** ACCEPTED / LOCKED  
**CI-verified baseline commit:** `eb068b342ee2463a92489910ffa95ffc9ca64a06`  
**Workflow:** `.github/workflows/ci.yml`

## CI evidence reviewed

The Product Owner confirmed that the latest GitHub Actions workflow for the baseline commit completed fully green. The repository is private and this environment has no authenticated GitHub CLI, so a run ID/URL is not available and is not invented here.

The workflow contract pins Node.js `24.20.0`, pnpm `11.19.0`, and PostgreSQL `17.9`; applies forward migrations and schema verification; executes the PostgreSQL-native suite; validates and regenerates OpenAPI; checks generated-client freshness; runs format, lint, typecheck, coverage, dependency audit, build, and Chromium E2E.

The real PostgreSQL suite contains 14 executable cases: 13 API/native database cases plus one expiry-worker concurrency case. Product Owner confirmation therefore records **PASS-CI (14/14)** on PostgreSQL `17.9`. Local execution intentionally skipped the same 14 cases because no local PostgreSQL/Docker runtime was available; local PGlite results are not represented as PostgreSQL-native evidence.

## Post-CI hardening delta

Final review added test evidence only; it did not change F0-B runtime, database, API, security, OpenAPI, or migration behavior:

- revoked checker sessions fail CTL-03 with `AUTHENTICATION_REQUIRED` and zero action/subject/audit-success/outbox/idempotency effect;
- browser desktop/mobile evidence now explicitly covers `VERSION_CONFLICT` reload and terminal `EXPIRED` redaction/non-actionability.

All affected and full local checks passed after these additions. PostgreSQL-native source and behavior were unchanged from the CI-green baseline.

## Scope conclusion

No Product/SKU/UOM, pricing, public catalog, migration import, inventory, POS, Sales, Purchasing, Delivery, Return, Daily Cash, Reporting, or production-deployment implementation exists in the F0-B migrations, routes, adapters, or UI. The only subject adapters in F0-B production code are the generic registry/interface; domain adapters remain future-slice work.

## Final verdict

**F0-B APPROVAL EXECUTION SPINE — ACCEPTED / LOCKED.**

No later vertical slice is authorized by this record.
