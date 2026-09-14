# F0-A Owner Closeout Evidence

**Date:** 2026-09-13  
**Scope:** F0-A Secure Tenant Context Spine only  
**PostgreSQL-native status:** PASS-CI — 9/9 on PostgreSQL 17.9 and Node.js 24.20.0

**Final status:** ACCEPTED / LOCKED

## Approved canonical decisions

### DEC-F0A-OWNER-01 — Protected Owner Identity

- Canonical protected owner-equivalent role code: `SYSTEM_ADMIN`.
- No `OWNER` role is introduced.
- Every relevant administrative mutation is serialized per company and must leave at least one active, usable `SYSTEM_ADMIN` with an effective required company ALLOW and no effective company DENY.
- Protected paths include deactivation, role removal, required company-scope removal/DENY, and generic mutation of the protected role's authority.

### DEC-F0A-OWNER-02 — Security-sensitive remote changes

- Applicable role, permission-effective, scope, MFA, and account-security changes revoke all affected sessions and refresh-token families/lineage in the mutation transaction.
- Retry ciphertext is cleared, audit/outbox evidence is created atomically, and old access, refresh, session, and CSRF state cannot restore authority.
- No replacement-CSRF protocol is added. A new authentication creates a fresh session and CSRF state.
- TOTP confirmation retains its one-time in-memory recovery-code disclosure, then permits only a fresh sign-in.

## Regression evidence

| Requirement | Exercised evidence | Result |
|---|---|---|
| Last `SYSTEM_ADMIN` deactivation/removal/scope protection | `apps/api/test/security/admin.integration.test.ts` | PASS |
| Concurrent final-administrator removal | PGlite service race plus PostgreSQL-native advisory-lock cases for role removal, deactivation, and company-scope removal | PASS locally and PASS-CI (PostgreSQL 17.9) |
| Remote role/scope/permission/account changes revoke sessions | `apps/api/test/security/admin.integration.test.ts` | PASS |
| MFA/security changes revoke affected sessions | `apps/api/test/security/spine.integration.test.ts` | PASS |
| Old access and refresh rejected | `apps/api/test/security/spine.integration.test.ts` | PASS |
| Old CSRF/session state cannot be reused | `apps/api/test/security/spine.integration.test.ts` | PASS |
| Reauthentication creates fresh valid session/CSRF state | `apps/api/test/security/spine.integration.test.ts` | PASS |

## UI Acceptance Criteria closeout

`e2e/f0a-closeout.spec.ts` ran in Chromium desktop and 360x640 mobile projects.

| Acceptance Criterion | Positive/negative browser evidence | Result |
|---|---|---|
| AC-CTX-01-01 | Authorized server-filtered context load; denied context names absent | PASS |
| AC-CTX-01-06 | Keyboard context selection, conflict/error recovery, responsive layout, axe scan | PASS |
| AC-ADM-01-01 | Authorized identity/role/ALLOW-DENY/permission/audit administration views | PASS |
| AC-ADM-01-02 | Unauthorized actions absent, no unauthorized reads/writes, direct API denial | PASS |
| AC-ADM-01-06 | Semantic controls, schedule labels, impact text, conflict recovery, responsive keyboard/axe behavior | PASS |

## Local verification snapshot

- Formatting: PASS.
- Frozen offline install/lockfile consistency: PASS.
- Lint: PASS, 14/14 workspace tasks.
- Type checking: PASS, 20/20 workspace tasks.
- Coverage suite: PASS, 74 tests; 6 PostgreSQL-native tests skipped by design.
- Database/PGlite migration suite: PASS, 9/9.
- API contract suite: PASS, 4/4.
- Security suite: PASS, 39 tests; 6 PostgreSQL-native tests skipped.
- Browser E2E: PASS, 10/10.
- Build: PASS, 14/14 workspace tasks.
- OpenAPI 3.1 lint/generation: PASS and deterministic generated-client hash.
- Production dependency audit: PASS, no known vulnerabilities.

No F0-A blocker remains. The successful PostgreSQL `17.9` and Node.js `24.20.0` CI result has been reviewed; F0-A is **ACCEPTED / LOCKED**.

## Resume integrity check

At `2026-09-14T06:12:09+07:00`, the preserved worktree passed `pnpm test:security` (39 passed; the then-current six PostgreSQL-native cases skipped locally) and `pnpm format:check`. The evidence manifest parsed successfully; native CI was still awaited at that historical checkpoint.

## Final CI closeout

The latest GitHub Actions workflow for commit `2ccecfcbd14c8997bbc8797d073633cb1e2d1f57` completed fully green in the owner-confirmed approved environment. The current native suite expands to nine generated cases and is recorded as **PASS-CI (9/9)**. This closes the historical local-only evidence gap without claiming native execution on the local host.
