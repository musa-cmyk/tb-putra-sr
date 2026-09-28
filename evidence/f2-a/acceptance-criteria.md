# F2-A Acceptance Criteria Evidence

## Inventory screens and workflows

| Criteria | Status | F2-A evidence disposition |
|---|---|---|
| `AC-INV-01-01..06` | PASS_F2A_SCOPE | Current-stock and ledger APIs/UI cover canonical balance, reservation/availability, location/SKU/UOM, movement evidence, isolation, empty/error/forbidden states, exact decimals, pagination, desktop/mobile, and accessibility. Cost valuation and a standalone reservation drill-down are not claimed. |
| `AC-INV-02-01..06` | PASS_F2A_SCOPE | Opname list/detail, snapshot/count/variance, approval separation, drift detection, atomic posting, immutable posted state, negative paths, responsive UI, and accessibility are exercised. Offline draft synchronization is outside this slice and is not claimed. |
| `AC-INV-03-01..06` | PASS_F2A_SCOPE | Adjustment draft/edit/submit/cancel/post, approval projection, negative-stock protection, version/idempotency, atomic ledger/balance/audit/outbox, and responsive UI are exercised. A general reversal command is outside this slice and is not claimed. |
| `AC-TRF-01-01..06` | PASS_F2A_SCOPE | Transfer identity, reservation, partial dispatch/receipt, in-transit conservation, discrepancy resolution, completion, authorization, retry/concurrency, exact quantities, responsive UI, and accessibility are exercised. Physical return is explicitly excluded. |

## Posting commands

| Criteria | Status | Evidence |
|---|---|---|
| `AC-CMD-05-01..04` | PASS_F2A_SCOPE | Adjustment PostgreSQL-native concurrency and rollback plus service integration tests. |
| `AC-CMD-06-01..04` | PASS_F2A_SCOPE | Transfer dispatch integration and PostgreSQL-native concurrency, conservation, deduplication, reservation, and rollback assertions. |
| `AC-CMD-07-01..04` | PASS_F2A_SCOPE | Transfer receipt integration and PostgreSQL-native concurrency, conservation, deduplication, discrepancy, and terminal reconciliation assertions. |

## Cross-cutting disposition

Applicable `AC-GEN` authorization, validation, conflict, idempotency, audit/outbox, decimal, responsive, localization, keyboard, and accessibility clauses are **PASS_F2A_SCOPE**. Criteria tied solely to attachments/media, export scheduling, external providers, production rollout, or later business modules remain excluded.

Applicable `API-AC-01..10` and `API-AC-13..14` are **PASS_F2A_SCOPE** for inventory/transfer paths, closed OpenAPI schemas, canonical errors, exact decimal strings, authorization metadata, and generated-client freshness. No later-module endpoint is claimed.
