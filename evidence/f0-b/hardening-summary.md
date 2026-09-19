# F0-B Hardening Summary

## Contract fidelity verdict

The implementation conforms to `F0B_APPROVAL_EXECUTION_ADDENDUM_v1.0.md`, the F0-A locked foundation, Lock Database/API, and the F0-B-scoped Acceptance Criteria.

| Review area | Result | Evidence |
|---|---|---|
| Request proposal/policy identity immutability | PASS | PostgreSQL triggers plus PGlite/native mutation rejection tests |
| Approval actions append-only | PASS | PostgreSQL trigger and update/delete rejection tests |
| Maker/checker and self-approval | PASS | CTL-03 negative tests; no action or subject mutation |
| Permission, current role, scope, DENY-wins | PASS | Request/read/action integration negatives and scoped not-found behavior |
| Company isolation | PASS | Same-company FKs/triggers plus CTL-01/02/03 cross-tenant tests |
| Policy and ordered-step snapshot | PASS | Request creation snapshot/drift tests |
| Proposal redaction | PASS | CTL-01/02 and browser assertions never expose raw proposal JSON |
| `min_approvals` and multi-step progression | PASS | CTL-03 integration tests |
| Subject-adapter boundary | PASS | Registered fail-closed registry, schema/version/read/lock/activation hooks |
| Atomic final activation | PASS | Injected adapter/outbox failures roll action, request, subject, audit, outbox, and idempotency back |
| Idempotency and optimistic concurrency | PASS | replay/conflicting-body, stale version, native concurrent terminal-decision tests |
| Audit/outbox atomicity | PASS | request/action/expiry fault injection and row-count assertions |
| SLA versus expiry | PASS | overdue remains open; null expiry never expires; terminal expiry never activates subject |
| Checker-versus-expiry and multi-worker race | PASS-CI | PostgreSQL-native worker/action serialization on PostgreSQL 17.9 |
| Session invalidation | PASS | final hardening regression rejects a revoked checker session with zero partial effect |
| UI authorization/redaction | PASS | component and browser authorized/forbidden/expired/conflict paths |
| Accessibility/responsiveness | PASS | Chromium desktop/360px plus axe; no critical horizontal overflow |
| Later-slice leakage | PASS | migration/route/source inventory contains no Product/SKU/UOM or transaction modules |

## Hardening findings and changes

No runtime contract defect was found. Two evidence gaps were closed:

1. The locked revoked-session negative path existed in service enforcement but lacked a direct CTL-03 regression. A test now revokes the current session/security epoch and asserts fail-closed zero-effect behavior.
2. Conflict and expired UI behavior existed in component tests but lacked explicit desktop/mobile browser evidence. Browser tests now exercise both states and axe checks.

The first parallel local coverage attempt exhausted Windows/PGlite WebAssembly memory before fixtures initialized. The identical suite was rerun with `--no-file-parallelism` and passed completely. This is recorded as a local resource limitation, not a product failure.

## Verification summary

- Format: PASS.
- Lint: PASS, 21/21 Turbo tasks.
- Typecheck: PASS, 21/21 Turbo tasks.
- OpenAPI 3.1: PASS; generated client fresh.
- Build: PASS, 14/14 workspace packages.
- Full serial Vitest coverage: PASS, 21 files passed / 2 PostgreSQL-native files skipped locally; 140 tests passed / 14 skipped.
- Coverage: statements 73.43%, branches 67.55%, functions 74.83%, lines 75.52%.
- Full Playwright: PASS, 18/18 desktop/mobile scenarios, including axe.
- Production dependency audit: PASS, no known vulnerabilities.
- PostgreSQL-native: PASS-CI, 14/14 on PostgreSQL 17.9; local status remains skipped by design.
