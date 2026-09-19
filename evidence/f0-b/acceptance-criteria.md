# F0-B Acceptance Criteria Evidence

## Module and command criteria

| Criteria | Result | Evidence summary |
|---|---|---|
| `AC-APR-01-01` | PASS | Authorized inbox/detail expose only visible requests and safe adapter projections |
| `AC-APR-01-02` | PASS | Missing permission, explicit DENY, wrong company/scope, and hidden subject fail closed in API/UI |
| `AC-APR-01-03` | PASS | Approve/reject/return/cancel flows, subject activation, audit/event, and inbox refresh exercised |
| `AC-APR-01-04` | PASS | Wrong role/scope, self-approval, comments, terminal/expired/hidden subject, and revoked session negatives exercised |
| `AC-APR-01-05` | PASS | Replay/conflict, concurrent terminal decision, browser reload, and no duplicate action evidence pass |
| `AC-APR-01-06` | PASS | Desktop/360px keyboard, focus, semantic history/status, non-color SLA, and axe checks pass |
| `AC-CMD-14-01` | PASS | Action/request/subject/audit/outbox/idempotency commit atomically |
| `AC-CMD-14-02` | PASS | Business rejection and injected failure leave zero partial success effect |
| `AC-CMD-14-03` | PASS | Stale/concurrent version returns canonical conflict; browser reloads current version |
| `AC-CMD-14-04` | PASS | Identical replay returns original result; changed body conflicts without duplicates |

## Applicable generic criteria

`AC-GEN-001..011`, `AC-GEN-014..016`, `AC-GEN-018..019`, and `AC-GEN-031..036` are **PASS_F0B_SCOPE**. Their F0-B clauses are covered by contract snapshots, cross-tenant/permission/scope negatives, command-only state transitions, concurrency/idempotency/fault injection, redacted audit/outbox evidence, database-time expiry, stable cursor pagination, UI state coverage, localization keys, keyboard/focus, non-color labels, 360px responsiveness, and request/correlation IDs.

- `AC-GEN-025`: `DEFERRED_PILOT` — representative pilot-volume list P95 evidence remains an environment gate.
- `AC-GEN-026`: `DEFERRED_PILOT` — representative ordinary-command P95/failure-rate evidence remains an environment gate.
- `AC-GEN-028`: `DEFERRED_CONFIG` — production ingress/application rate thresholds remain CONFIG; F0-A authentication limiting is unchanged.

These P1 environment/config evidence items do not weaken F0-B authorization, atomicity, or tenant isolation and do not block locking the implemented slice.

## Applicable Lock API criteria

`API-AC-01`, `API-AC-03..04`, `API-AC-06..10`, and `API-AC-13..14` are **PASS_F0B_SCOPE**. `API-AC-02` is **PASS_F0B_SCOPE** for the exact CTL-01/02/03 route inventory; it does not claim completion of unrelated endpoints. `API-AC-15` is `DEFERRED_PILOT` pending representative-volume performance approval.

No compound criterion is marked passed for Product/SKU/UOM or any excluded later-domain behavior.
