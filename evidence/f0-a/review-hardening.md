# F0-A Review and Hardening Evidence

**Review date:** 2026-09-13  
**Implementation baseline:** `8f5587b2f75fec76d6e875facdbd003f32d8105b`  
**Scope:** F0-A Secure Tenant Context Spine only

## Verdict

**F0-A CONTRACT COMPLIANCE — ACCEPTED / LOCKED.**

The implemented F0-A boundary is materially aligned with the locked DB/API/security contracts after the fixes below. No Product/SKU/UOM, pricing, public catalog, migration, Sales/POS, ledger, Transfer, Purchasing, Delivery, Return, Daily Cash, Reporting, or production deployment capability was added.

The two previously unresolved contract semantics were resolved by `DEC-F0A-OWNER-01` and `DEC-F0A-OWNER-02`, enforced in the application and added to the active Technical Contract Addendum. The five previously partial context/admin UI criteria have authorized and negative desktop/mobile browser evidence. The final GitHub Actions workflow passed the approved PostgreSQL `17.9` and Node.js `24.20.0` environment.

## Defects corrected

| Area | Defect | Contract/evidence impact | Correction and evidence |
|---|---|---|---|
| HTTP/OpenAPI parity | Several non-create command routes inherited framework HTTP 201 while OpenAPI declared 200. | API-AC-14; route parity | Explicit 200 status decorators and exact runtime-route/status reflection tests. |
| Authentication configuration | Security timing/rate values were hard-coded and refresh rate limiting could suppress required reuse detection. | AUTH-CFG; TECH-AC-AUTH-003 | Bounded environment configuration; reuse detection precedes limiter rejection; negative test saturates the limiter before reuse. |
| JWT validation | Header and required-claim validation was incomplete. | AUTH-API-DELTA-002; API-AC-13 | Strict RS256/JWT header, issuer/audience, required claim, numeric-date, skew, and size checks with malformed-token tests. |
| Session creation | Concurrent logins could exceed the maximum active-session limit. | Auth session contract | User-row serialization before active-session count. |
| MFA | TOTP replay, expired enrollment replay, pending-factor cleanup, factor-state validation, and post-deactivation session assurance were incomplete. | TECH-AC-AUTH-005; AUTH-11 | Monotonic TOTP counter use, bounded enrollment replay, worker revocation of expired pending factors, factor locking/status validation, and user-wide active-session MFA assurance reset/security-epoch increment. |
| RBAC delegation | An administrator could delegate permissions beyond its own effective permissions; a broad scope could contain one of the actor's DENY descendants. | AC-ADM-01-02/04/05; DENY-wins | Permission subset checks plus scope containment checks reject hidden/broader grants; negative tests assert zero assignment/idempotency effects. |
| Role continuity | Removing the final active system administrator was not protected across every authority-removal path. | AC-ADM-01-04; DEC-F0A-OWNER-01 | Tenant advisory serialization and post-mutation usable-`SYSTEM_ADMIN` checks cover deactivation, role revocation, required company-scope removal/DENY, and concurrent attempts; generic permission replacement of the protected system role is rejected. |
| Remote security changes | Role, permission, scope, account, and MFA changes only advanced authorization state and could allow refresh with the old session/CSRF binding. | AC-ADM-01-03; TECH-AC-AUTH-007; DEC-F0A-OWNER-02 | A shared transactional revoker now revokes affected sessions, refresh families, token lineage, retry ciphertext, and emits audit/outbox records. Old access, refresh, and CSRF state fail closed; reauthentication creates a fresh session/CSRF state. |
| MFA confirmation UI | The page tried to refresh the session after factor confirmation even though the approved behavior revokes it. | DEC-F0A-OWNER-02; TECH-AC-AUTH-005/007 | The page preserves the one-time recovery-code disclosure, hides further security actions, and requires a fresh sign-in without persisting recovery codes. |
| Context/admin browser evidence | Five UI criteria were supported by service/component evidence but not complete authorized/negative browser paths. | AC-CTX-01-01/06; AC-ADM-01-01/02/06 | Desktop and 360x640 browser tests now exercise server-filtered contexts, keyboard/mobile behavior, semantic ALLOW/DENY administration, audit/impact content, conflict recovery, hidden unauthorized actions, direct API denial, and accessibility scans. |
| Authorization denial evidence | Denied sensitive API attempts were not independently audited. | AC-GEN-015 | Redacted `security.authorization.denied` audit event; no business mutation/outbox event. |
| Idempotency expiry | An expired key remained unusable until maintenance purge. | AC-GEN-009/010 | Locked reclaim/delete of expired records with reuse test. |
| Audit chain and pagination | Same-timestamp appends could fork ordering; timestamp-only pagination could skip rows; hash input omitted locked fields. | AC-GEN-015/019 | Per-company advisory serialization, monotonic timestamps, composite opaque cursor, and complete hash input with collision/page tests. |
| Host verification | Staging bypassed ownership verification. | TECH-AC-HOST-002/003; AC-GEN-027 | Only development/test bypass; staging and production fail closed when a real verifier is unavailable. |
| Database constraints | Session hierarchy, refresh expiry/lineage, challenge/session linkage, consumption coherence, and concurrent role interval overlap were not fully enforced at the DB boundary. | Locked DB; TECH-AC-AUTH-002/003; AC-ADM-01-04 | Forward-only migration `000007_f0a_hardening_constraints.sql`; tenant-keyed advisory serialization for overlapping roles; PGlite and native-CI cases. |
| Outbox | Retry evidence did not prove stable event identity for consumer deduplication. | AC-GEN-014; API-AC-10 | Failure/retry test proves the same event ID and payload are redelivered. |
| Bootstrap | Permission selection was open-ended and replay validation did not fully prove the requested bootstrap identity. | Approved seed classification; production demo prohibition | Explicit F0 permission allowlist, company advisory lock, exact replay validation, atomic audit/outbox, and production refusal tests. |
| Browser idempotency | A network retry generated a new key and could duplicate a committed command whose response was lost. | AC-GEN-009; API-AC-06 | In-memory, payload-fingerprinted pending command keys survive ambiguous failure and are released only after success; transport test added. |
| E2E readiness | The public-web readiness probe expected success at a root intentionally locked to safe 404. | TECH-AC-HOST-002 | Probe now uses a Next readiness-safe endpoint while the tested public root remains 404. |

## PostgreSQL-native verification

Local native execution remains unavailable: `docker`, `podman`, `psql`, `postgres`, and `initdb` are absent and no PostgreSQL/Docker service is installed. No local-native PASS is claimed.

The CI workflow is wired to:

1. start `postgres:17.9-bookworm` with a health check;
2. install the frozen lockfile under Node.js `24.20.0` and pnpm `11.19.0`;
3. run forward migrations and schema verification;
4. run `RUN_POSTGRES_INTEGRATION=true pnpm test:postgres`;
5. prove PostgreSQL `17.9`, concurrent idempotency, concurrent audit-chain serialization, hierarchy constraints, concurrent role-overlap rejection, and concurrent last-`SYSTEM_ADMIN` continuity;
6. run OpenAPI generation/diff, formatting, lint, type checks, coverage, dependency audit, builds, and E2E.

The Product Owner confirmed that the latest workflow completed fully green for commit `2ccecfcbd14c8997bbc8797d073633cb1e2d1f57`. The current suite expands to nine generated native cases, including the shared lock-domain assertion and concurrent role-removal, deactivation, and company-scope-removal cases. PostgreSQL-native status is **PASS-CI (9/9)**.

## Owner closeout decisions applied

1. **DEC-F0A-OWNER-01 — Protected Owner Identity.** `SYSTEM_ADMIN` is the canonical protected owner-equivalent. No `OWNER` role was introduced. At least one active, usable `SYSTEM_ADMIN` with effective required company ALLOW and no effective company DENY must remain after every relevant mutation.
2. **DEC-F0A-OWNER-02 — Remote security-change invalidation.** Applicable role, permission-effective, scope, MFA, and account-security changes revoke all affected sessions and refresh-token families/lineage. No replacement-CSRF protocol exists. Old state remains invalid and only a new authentication creates a valid session and CSRF state.

The narrow additive overrides are recorded in the active Technical Contract Addendum. Regression results restore AC-ADM-01-03, AC-ADM-01-04, TECH-AC-AUTH-007, AC-CTX-01-01/06, and AC-ADM-01-01/02/06 to PASS.

## Remaining test and operational risks

- PostgreSQL-specific triggers and advisory-lock races passed in CI on PostgreSQL `17.9`.
- The local package runner reports Node.js `24.19.0`; the approved Node.js `24.20.0` runtime passed in CI.
- Controller-level line coverage remains lower than service/contract coverage, although the security-critical negative paths have service, HTTP-contract, and browser evidence.
- Multi-instance hostname-cache invalidation, distributed auth rate limiting, production DNS/TLS verification, production outbox sink/dead-letter policy, and retention/legal-hold destruction jobs remain CONFIG/TBD and fail closed or remain disabled for production.
- Outbox delivery is intentionally at-least-once; every consumer must deduplicate on `event_id`.
- Migrations are forward-only. Recovery is database snapshot restore plus a reviewed corrective migration, not an untested down migration.

## Interrupted-review continuation checklist

This checkpoint records the resumed worktree state so a later review can continue without repeating completed analysis.

| # | Review area | Status | Continuation evidence / remaining condition |
|---:|---|---|---|
| 1 | Contract fidelity | **COMPLETE** | Both owner semantics are recorded as narrow additive overrides and enforced without weakening older locked invariants. |
| 2 | Later-module scope leakage | **COMPLETE** | Source, routes, migrations, and tests contain only the Secure Tenant Context Spine; `/api/v1/products` remains 404 and no later-module table or endpoint was introduced. |
| 3 | Tenant isolation | **COMPLETE** | Token-derived company context, composite tenant FKs, hierarchy checks, cross-company negatives, and fail-closed public hostname resolution are covered locally. |
| 4 | DENY-wins | **COMPLETE** | Effective authorization and delegation reject a broad grant containing any denied descendant; regression tests prove no assignment or idempotency side effect. |
| 5 | Idempotency | **COMPLETE** | Server replay/conflict/expiry/concurrency paths and browser ambiguous-retry key reuse are covered; browser fingerprints are bound to method, path, company, session access token, and body. |
| 6 | Optimistic concurrency | **COMPLETE** | Mutable commands enforce version/If-Match and stale writes fail without partial effects. |
| 7 | Audit atomicity | **COMPLETE** | Resource, audit, idempotency, and outbox writes share transactions; denial audit is redacted and successful audit chaining is serialized per company. |
| 8 | Outbox atomicity | **COMPLETE** | Commit/rollback and stable-event retry evidence pass; delivery remains intentionally at-least-once with consumer deduplication by `event_id`. |
| 9 | Refresh-token rotation/reuse detection | **COMPLETE** | Single lineage, deterministic recovery-window retry, family compromise on reuse, rate-limit ordering, and atomic audit/outbox behavior are covered. |
| 10 | Hostname trust/fail-closed behavior | **COMPLETE** | Anonymous company overrides are rejected/ignored, exact verified-host lookup is isolated by environment, and staging/production verifier absence fails closed. |
| 11 | OpenAPI-to-route parity | **COMPLETE** | OpenAPI 3.1 validation, generated client, route inventory, operation IDs, and runtime status parity are tested. |
| 12 | Migration ordering/constraints | **COMPLETE** | Forward order through `000007_f0a_hardening_constraints.sql`, schema verification, PGlite constraints, and PostgreSQL-native trigger/advisory-lock behavior pass. |
| 13 | Bootstrap safety/idempotency | **COMPLETE** | Explicit F0 permission allowlist, atomic seed classification, exact replay validation, company serialization, and production refusal are tested; no demo business data exists. |
| 14 | Stale authorization/cache invalidation | **COMPLETE** | F0-A authorization changes revoke affected sessions/lineage and old security epochs fail closed; hostname mutation invalidates the process cache. Distributed production coordination remains CONFIG, not an F0-A acceptance blocker. |
| 15 | Session invalidation | **COMPLETE** | Relevant remote changes atomically revoke sessions, families, and token lineage; old access/refresh/CSRF state fails and new login creates fresh state. |
| 16 | Race conditions | **COMPLETE** | Login caps, role continuity, idempotency, audit chain, role overlap, and all three `SYSTEM_ADMIN` continuity mutation classes pass PostgreSQL-native concurrency proof. |
| 17 | Cross-tenant leakage | **COMPLETE** | Negative service/HTTP/hostname tests show no foreign resource names, bodies, or mutation side effects. |
| 18 | Test coverage gaps | **COMPLETE** | Required local security/service/HTTP/UI paths and locked-runtime/native-database execution pass; pilot-volume reruns remain a later environment gate. |
| 19 | Missing negative tests | **COMPLETE** | Last-admin concurrency, old token/CSRF reuse, cross-tenant/DENY paths, hidden unauthorized UI actions, direct API denial, and conflict recovery are covered. |
| 20 | PostgreSQL-native CI verification | **COMPLETE** | GitHub Actions passed PostgreSQL `17.9`, Node.js `24.20.0`, migrations, schema verification, and all nine generated native cases. |

No review area is **PARTIAL**, **BLOCKED**, or **NOT STARTED**, no owner decision remains, and no F0-A acceptance blocker remains. Production integrations remain CONFIG/TBD and outside this closeout.

## Continuation verification result

Verified at `2026-09-13T20:56:32+07:00` from the preserved hardening worktree:

- `pnpm format:check`: PASS.
- `pnpm install --offline --frozen-lockfile`: PASS; workspace lockfile is internally consistent.
- `pnpm openapi:lint`: PASS; the OpenAPI 3.1 document is valid.
- `pnpm openapi:generate`: PASS; the generated-client SHA-256 was unchanged.
- `pnpm test:contract`: PASS, 4/4.
- `pnpm lint`: PASS, 14/14 workspace tasks.
- `pnpm typecheck`: PASS, 20/20 workspace tasks.
- `pnpm test:coverage`: PASS — 74 tests passed and 6 PostgreSQL-native tests skipped; coverage recorded in `manifest.json`.
- `pnpm build`: PASS, 14/14 workspace tasks.
- `pnpm test:db`: PASS, 9/9 migrations/constraint tests on PGlite.
- `pnpm audit --prod`: PASS, no known vulnerabilities.
- `pnpm test:security`: PASS, 39 tests; 6 PostgreSQL-native tests skipped.
- `pnpm test:postgres`: the then-current 6/6 native cases were SKIPPED locally by design; this historical local checkpoint is superseded by the final nine-case PASS-CI record below.
- `pnpm test:e2e`: PASS, 10/10 Chromium desktop/mobile tests, including all five previously partial UI criteria.
- `pnpm audit --prod`: PASS, no known vulnerabilities.

## Final acceptance update

On 2026-09-14 the Product Owner supplied the successful final GitHub Actions result for commit `2ccecfcbd14c8997bbc8797d073633cb1e2d1f57`. PostgreSQL-native verification is **PASS-CI (9/9)** and the full approved workflow is green. All 65 manifest criteria have a passing F0-A disposition, the five formerly partial UI criteria are closed, and no later-module scope leakage exists. Final verdict: **F0-A ACCEPTED / LOCKED**.
