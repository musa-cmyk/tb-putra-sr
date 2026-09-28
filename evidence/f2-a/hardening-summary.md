# F2-A Hardening Summary

## Acceptance audit closure

The F2-A.8a audit identified five blocking findings. F2-A.8b verified each as closed without changing the locked workflow semantics.

1. Exact transfer arithmetic now uses canonical decimal-string/bigint helpers; binary floating point is absent from transfer quantity calculations and comparisons.
2. Migration `000020` makes discrepancy identity/evidence immutable and permits only canonical approval and resolution lifecycle updates.
3. Transfer, adjustment, and opname authorization filtering now occurs in SQL before deterministic cursor/page truncation.
4. Transfer and discrepancy OpenAPI responses are closed and fully typed for fields actually returned by runtime; the generated client replaces manual UI response types.
5. The transfer PostgreSQL-native suite supplies ten real-database concurrency, conservation, deduplication, and rollback cases and is included in `pnpm test:postgres`.

## CI baseline

- Commit: `ecf37ff00cfd90e9a31cf7e8e29035ad89c020b1`
- Node.js: `24.20.0`
- pnpm: `11.19.0`
- PostgreSQL: `17.9`
- Native suite: `PASS-CI (42/42)`
- Migrations/schema, OpenAPI/client freshness, format, lint, typecheck, configured tests, dependency audit, build, Chromium E2E, and accessibility: `PASS-CI`

The CI conclusion and environment result are Product Owner supplied. No GitHub run ID or URL was supplied and none is invented.

## Deferred non-blocking hardening

- Additive database upper-bound checks for transfer cumulative receipt/accounting projections may be proposed in a future hardening slice after transition compatibility review.
- Dedicated transfer negative matrices may be expanded for every company/scope and injected audit/outbox/idempotency failure combination. Current F0-A security coverage, workflow DENY-wins coverage, command tests, and native rollback evidence remain authoritative.

Neither item is required to preserve the accepted canonical service boundary or the locked F2-A invariants.
