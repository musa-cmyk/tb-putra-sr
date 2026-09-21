# F2-A Stock Adjustment Addendum v1.0

**Status:** ACTIVE / LOCKED  
**Effective date:** 2026-09-21  
**Scope:** F2-A.3 stock-adjustment governance reconciliation only

## 1. Limited override

This addendum records `DEC-F2A3-01..03`. It overrides older Lock Database, Lock API, Inventory Workflow, `INV-03` wireframe interpretation, `AC-INV-03-03..05`, and `AC-CMD-05` only where explicitly stated here. F0-A, F0-B, F1-A, the inventory ledger, authorization, audit, idempotency, concurrency, and outbox contracts remain unchanged.

## 2. DEC-F2A3-01 — Stock Adjustment and Approval State Separation

Canonical persisted `stock_adjustments.status` values are exactly:

- `DRAFT`
- `PENDING_APPROVAL`
- `APPROVED`
- `POSTED`
- `CANCELLED`

`REJECTED` is not a stock-adjustment state. `REJECTED`, `RETURNED`, `CANCELLED`, and `EXPIRED` remain terminal F0-B `approval_requests.status` outcomes. Reject, return, approval cancellation, and expiry do not mutate the stock-adjustment subject: they create no ledger movement, balance update, inventory posting, inventory-domain event, or adjustment version increment.

Wireframe wording such as Rejected, Returned, or Expired is a derived workflow label from `stock_adjustments.status = PENDING_APPROVAL` plus the linked approval status. API/read models must expose the adjustment status and linked approval status separately.

## 3. DEC-F2A3-02 — Canonical Submit and Resubmission Command

`POST /api/v1/stock-adjustments/{adjustmentId}/submit` with operation ID `submitStockAdjustmentForApproval` and permission `inventory.adjustment.create` is the canonical command. It requires `Idempotency-Key` and the locked `expected_version`/`If-Match` convention.

Initial submission transitions `DRAFT -> PENDING_APPROVAL`. After a linked approval becomes `REJECTED` or `RETURNED`, the maker may revise the same adjustment; every revision increments its version. Resubmission creates a new approval request, sets its `supersedes_approval_request_id` to the predecessor, links the new request to the adjustment, and increments the adjustment version atomically.

After linked approval `CANCELLED` or `EXPIRED`, same-document resubmission is forbidden. The maker may execute the stock-adjustment domain cancel command, which transitions the adjustment to persisted `CANCELLED` and increments its version. After `REJECTED` or `RETURNED`, the maker may also choose domain cancellation. A future correction after domain cancellation requires a new adjustment document.

Submit/resubmit atomically validates content, creates the F0-B request and immutable proposal, links predecessor/current approval IDs, updates workflow/version, and completes audit, outbox, and idempotency. Stock remains unchanged until the separate `APPROVED -> POSTED` command commits canonical inventory posting.

## 4. DEC-F2A3-03 — Stock Adjustment Approval Event Ownership

Proposal creation uses existing F0-B event `approval.requested` with:

- `subject_type = inventory.stock_adjustment`
- `action_code = inventory.adjustment.post`

Final approval emits exactly one inventory-domain event `inventory.adjustment.approved` in the F0-B final-activation transaction. It means the adjustment became `APPROVED`; it never implies a stock effect. Canonical posting emits `inventory.adjustment.posted` only after ledger and balance posting commit. Reject, return, approval cancellation, and expiry emit no inventory-domain event.

## 5. Schema and read-model reconciliation

A forward-only migration removes `REJECTED` from the adjustment status constraint and safely maps any development/test row persisted with that legacy value to `PENDING_APPROVAL`, preserving its linked approval request as the authoritative outcome. Prior migrations remain immutable.

Read responses expose:

- `status`: canonical adjustment status;
- `approval_status`: current linked F0-B approval status, or null;
- `effective_workflow_label`: adjustment status, except a pending adjustment with linked `REJECTED`, `RETURNED`, `CANCELLED`, or `EXPIRED` displays that derived outcome.

## 6. Acceptance and compatibility

This addendum is the narrow authority for the stock-adjustment portions of `AC-INV-03-03..05` and `AC-CMD-05`. It does not authorize F2-A.4, new workflow states, new permissions, new F0-B behavior, direct stock edits, or any stock effect before posting.

Required evidence covers state separation, zero-effect terminal approval outcomes, revision/resubmission and predecessor linkage, domain cancellation, submit idempotency/concurrency, distinct approval/post events, and PostgreSQL constraints.

---

_End of F2-A Stock Adjustment Addendum v1.0._
