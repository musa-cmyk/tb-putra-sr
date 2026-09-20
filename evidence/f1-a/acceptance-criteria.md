# F1-A Acceptance Criteria Evidence

## MST-01 disposition

| ID | Status | Evidence |
|---|---|---|
| AC-MST-01-01 | PASS_F1A_SCOPE | Product/SKU hierarchy, base/alternate units, flags, barcode, revision history, and safe approval links are exercised by API, component, and desktop/mobile browser tests. Media/images and pricing links are explicitly excluded and therefore not claimed. |
| AC-MST-01-02 | PASS_F1A_SCOPE | Permission, explicit DENY, company/scope isolation, cross-company probing, read-only UI, and direct mutation rejection are covered in reference, Product/SKU, conversion, barcode, UI, and browser negative tests. |
| AC-MST-01-03 | PASS_F1A_SCOPE | Create/update/lifecycle, normalization, uniqueness, conversion approval/effective dates, version checks, audit, outbox, and idempotency are covered end-to-end within F1-A scope. |
| AC-MST-01-04 | PASS_F1A_SCOPE | Duplicate SKU/barcode, missing/inactive/cross-company reference, non-positive/base alternate factor, stale lineage, immutable base unit, and partial-effect rollback are rejected. The alternate model maps only unit-to-base, so circular alternate mappings are structurally unavailable. |
| AC-MST-01-05 | PASS_F1A_SCOPE | Stale writes, idempotent replay/conflict, immutable historical revisions, lifecycle deactivation rather than deletion, concurrent conversion activation, and concurrent barcode claims are covered. |
| AC-MST-01-06 | PASS_F1A_SCOPE | Product hierarchy and reference screens pass desktop and 360px browser flows, keyboard/semantic labeling, non-color states, long-content layout, focus feedback, Indonesian default, English keys, and axe. Image-upload clauses remain excluded. |

## Cross-cutting criteria

`AC-GEN-001..011`, `AC-GEN-014..016`, `AC-GEN-018..019`, and `AC-GEN-031..036` are **PASS_F1A_SCOPE** where applicable to master data. Ledger/reversal, attachment/media, export/report/job, transactional posting receipt, and external dependency criteria are excluded because their modules are outside F1-A.

`API-AC-01..10` and `API-AC-13..14` are **PASS_F1A_SCOPE** for the consolidated F1-A route inventory and atomic master mutations. `API-AC-11..12` and `API-AC-16` are excluded. `AC-GEN-025`, `AC-GEN-026`, `AC-GEN-028`, and `API-AC-15` remain non-blocking pilot evidence/configuration items.

No compound MST-01 criterion is represented as complete for excluded media, pricing, public publication, pilot-volume, or later transaction-module clauses.
