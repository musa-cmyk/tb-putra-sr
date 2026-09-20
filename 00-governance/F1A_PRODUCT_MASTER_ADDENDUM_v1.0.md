# F1-A Product Master Addendum v1.0

**Status:** ACTIVE / LOCKED  
**Effective date:** 2026-09-20  
**Scope:** F1-A Canonical Product / SKU / UOM Master Spine only

## 1. Limited override

This addendum records the Product Owner-approved F1-A contract decisions and overrides older documents only where this file explicitly says so. F0-A security/tenant/audit/idempotency/outbox contracts and the F0-B approval execution contract remain unchanged.

F1-A includes company-scoped categories, brands, units, products, product SKUs, immutable effective-dated SKU-unit revisions, the permanent company barcode registry, the `/api/v1/master/...` contract, and the operations routes `/master/products`, `/master/products/{productId}`, and `/master/reference`.

Pricing, price exposure, public catalog/publication, inventory/stock/reservation, POS/Sales, Purchasing, import/staging, media/attachments, reporting, and base-unit replacement/rebase are excluded.

## 2. Locked owner decisions

### DEC-F1A-01 — SKU-unit revisions

- Alternate UOM conversions are immutable, effective-dated revisions.
- An effective factor, sales flag, or purchase flag is never edited in place. A change creates a revision that supersedes the current lineage revision.
- `effective_from` is inclusive and `effective_to` is exclusive. Selection is deterministic for company + SKU + unit + effective instant.
- A lineage uses monotonically increasing `revision_no`; later revisions reference exactly one `supersedes_sku_unit_id`, and one revision may be superseded only once.
- PostgreSQL GiST exclusion prevents overlapping effective ranges for the same company + SKU + unit.
- The mandatory base SKU-unit is created atomically with its SKU, has revision `1`, factor `1.00000000`, is open-ended, and bypasses maker-checker. `product_skus.base_unit_id` and the base revision are immutable in F1-A.
- Creation of an alternate conversion, supersede/factor or allow-flag change, and alternate deactivation/end-dating require maker-checker. Pending, returned, rejected, cancelled, or expired requests do not change effective selection. Final approval activates the approved revision atomically.

### DEC-F1A-02 — company barcode namespace

- Barcode is a string and normalization is outer trim only; leading zeroes and internal characters are preserved.
- A company has one namespace across SKU and SKU-unit targets. The PostgreSQL `barcode_registry` unique key `(company_id, barcode)` is authoritative under concurrency.
- Claims are append-only and permanent. F1-A has no aliases, replacement, unassignment, or reuse, including after target deactivation or historical transition.
- This explicitly overrides BR-02.09 only for F1-A barcode ownership: uniqueness is not limited to active SKU rows and no configurable multi-barcode alias exists in F1-A.

### DEC-F1A-03 — normalization

- Names: Unicode NFC, trim, and collapse whitespace.
- Codes and SKU: trim and canonical uppercase.
- Barcode: trim only.
- Database uniqueness operates on canonical stored values.

### DEC-F1A-04 — unit precision

- `units.decimal_scale` is limited to `0..4`.
- Canonical quantity precision remains `numeric(19,4)`; this addendum does not widen it.
- Conversion factors use the locked exact-decimal representation and must be greater than zero; binary floating point is not authoritative.

## 3. Approval boundary

The generic F0-B subject adapter remains domain-neutral. The F1-A SKU-unit adapter owns conversion proposal canonicalization/validation, safe rendering, subject-version checks, company/subject transaction locking, and the final domain mutation. Maker and checker separation, DENY-wins, scope isolation, idempotency, audit, outbox, and rollback behavior remain governed by F0-B.

Approved domain events are:

- `master.category.changed`
- `master.brand.changed`
- `master.unit.changed`
- `master.product.changed`
- `master.sku.changed`
- `master.sku_unit.changed`

## 4. Additive database/API/UI mapping

The executable additive database contract is migrations `000009` through `000013`. The machine-readable API contract is `packages/api-contract/openapi/v1/openapi.yaml`; its F1-A `/api/v1/master/...` paths and unique operation IDs are authoritative. Mutations require verified company context, server-side RBAC/scope evaluation with DENY-wins, `Idempotency-Key`, optimistic concurrency, and atomic canonical write + audit + outbox + idempotency completion.

The approved operations UI routes are:

- `/master/products`
- `/master/products/{productId}`
- `/master/reference` with Category, Brand, and Unit tabs

Product Master does not embed approval decisions; conversion proposals link to the existing approval UI.

## 5. Acceptance scope

AC-MST-01-01 through AC-MST-01-06 are evaluated as `PASS_F1A_SCOPE`. Media/image, pricing/link, pilot, or transaction-module clauses excluded above are not marked complete by F1-A evidence. The final evidence set is `evidence/f1-a/`.

---

_End of F1-A Product Master Addendum v1.0._
