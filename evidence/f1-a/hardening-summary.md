# F1-A Hardening Summary

## Contract and security

- DEC-F1A-01..04 are implemented and recorded in the active F1-A addendum.
- All master routes require an authenticated active session, verified company context, effective permission/scope, and server-side DENY-wins enforcement inherited from F0-A.
- Cross-company reads and mutations are non-enumerating; company identity is never accepted from a mutation payload.
- Mutations use optimistic version checks, required idempotency keys, stable error envelopes, and one transaction for canonical write, audit, outbox, and idempotency completion.
- No raw approval proposal JSON or raw PostgreSQL error is exposed.

## Database integrity

- Categories, brands, units, products, and SKUs use canonical company-scoped keys, normalization, same-company foreign keys, version sequencing, and no hard delete.
- Product category/brand and SKU product/base-unit references must be active and company-consistent at canonical creation/reactivation.
- SKU creation and its immutable factor-1 base SKU-unit are enforced in the same transaction by a deferred constraint trigger.
- Alternate SKU-unit histories enforce positive exact factors, revision/lineage continuity, immutable history, valid half-open time ranges, and non-overlap through GiST exclusion.
- `barcode_registry` is append-only, company-wide across SKU and SKU-unit targets, unique under concurrency, permanent after historical/deactivated transition, and preserves leading zeroes.

## Approval integration

- Base SKU-unit creation bypasses approval only as the deterministic atomic `1.00000000` base conversion.
- Alternate create, supersede/factor or sales/purchase flag change, and alternate deactivation use the generic F0-B request/action transaction through the F1-A adapter.
- Pending, returned, rejected, cancelled, and expired requests leave effective selection unchanged.
- Final approval acquires the company + SKU subject transaction lock, revalidates the current subject and lineage, and commits revision activation, approval state/action, audit, outbox, idempotency, and subject version together.
- Maker self-approval, stale versions, wrong company/scope/role, and explicit DENY fail closed. Native concurrency coverage proves one competing activation winner without overlap or deadlock.

## API and UI

- The only F1-A transport surface is the consolidated `/api/v1/master/...` OpenAPI 3.1 contract with stable unique operation IDs and a byte-current generated TypeScript client.
- `/master/products`, `/master/products/{productId}`, and `/master/reference` cover the approved Product/SKU/Conversion/Barcode and Category/Brand/Unit workflows.
- The UI distinguishes effective, historical, and pending revisions; keeps the base unit immutable; links conversion decisions to `/approvals`; and does not embed direct approval actions.
- Indonesian is the default and English translation keys exist. Product Master authorized and denied paths pass desktop/mobile browser evidence and axe checks; focus/labels/status text do not rely on color alone.

## Scope leakage review

No F1-A migration, route, service, OpenAPI path, or operations screen implements pricing, stock, reservation, public catalog/publication, import, POS/Sales, Purchasing, Delivery, Return, Daily Cash, Reporting, media/attachments, or production deployment.

## Defects closed

1. **Test harness startup timeout:** the F1-A.4 PGlite fixture could exceed Vitest's default ten-second hook limit during the full parallel workspace suite, causing all six tests to appear skipped and masking cleanup with an uninitialized callback. The fixture now has a bounded 30-second setup allowance and safe no-op cleanup initialization. Full workspace tests pass; no business expectation changed.
2. **Governance drift:** `AI_CONTEXT.md` still declared F1-A unauthorized and DEC-F1A-01..04 had no durable active repository artifact. A narrow additive F1-A addendum plus reading-order/context updates records only the already owner-approved behavior.
