# F4 Purchasing Core Addendum v1.0

**Status:** LOCKED — OWNER APPROVED\
**Approval date:** 2026-10-07\
**Authority:** Product Owner's explicit F4 Purchasing Core Contract + Implementation decision\
**Baseline:** `5e776d4fef4eafe5401e70205a19b5d59396ac31`

## 1. Authority, scope and limited overrides

This additive contract records the owner-approved `F4-DEC-001..015`. It authorizes the Purchasing Core implementation, but not its final automated verification campaign, active runtime UAT, commit or push. Existing stash and historical acceptance/failure evidence must remain untouched.

Authoritative sources remain the Purchasing Workflow, Business Rules `BR-08`, Lock Database, Lock API `PUR-*`/`CMD-08/09`, Purchasing Wireframe, `AC-PUR-01/02`, `AC-CMD-08`, PRD Purchasing requirements and active F0/F1/F2 addenda. This file supplies missing F4 details and overrides older statements only on the topics expressly resolved below. Historical source documents are not rewritten.

Limited overrides are:

- Complete the PO command gaps explicitly reserved by Technical Contract `DEC-004` and `DEC-009`, while preserving their persisted states.
- Extend F0-B's zero-subject-effect RETURN rule only with the optional, non-activation lifecycle projection in F4-DEC-004. Existing subjects without this port retain their behavior.
- Supply append-only sent evidence, explicit cancellation, receipt correction and fail-closed numbering contracts absent from the older endpoint/schema catalog.
- Preserve posted GR history through linked compensating evidence; never interpret a workflow reversal label as permission to rewrite original quantities or commercial snapshots.
- Bound supplier invoice/payable and purchase return implementation by real Finance readiness; no successful financial posting may be simulated.

F0-A identity/session/RBAC/DENY/tenant isolation, F0-B maker-checker/final APPROVE, F1-A effective UOM rules, F2-A ledger/balance/custody/freeze/negative-stock rules, decimal precision, OCC, idempotency, audit and transactional outbox remain authoritative. SYSTEM_ADMIN receives no automatic Purchasing business authority.

## 2. F4-DEC-001 — canonical PO states

Persist exactly `DRAFT, REQUESTED, RETURNED, APPROVED, PARTIAL_RECEIVED, RECEIVED, CLOSED, CANCELLED`.

| Workflow label | Canonical interpretation |
|---|---|
| PENDING_APPROVAL | PO REQUESTED plus canonical approval request state |
| SENT | Supplier communication evidence; PO remains APPROVED |
| PARTIALLY_RECEIVED | PARTIAL_RECEIVED |
| FULLY_RECEIVED | RECEIVED |

RETURNED is editable through PUR-06. Never silently convert it to DRAFT. REJECTED is an approval outcome, not a new PO status. Generic PATCH never changes status.

## 3. F4-DEC-002 — submit and resubmit

`POST /api/v1/purchase-orders/{purchaseOrderId}/submit`, permission `purchase.order.submit`, requires Idempotency-Key and current version/OCC. Allowed transitions are DRAFT → REQUESTED and RETURNED → REQUESTED.

The server revalidates active supplier, branch, destination warehouse, SKU, purchase-enabled SKU/UOM, conversion snapshot, positive quantity, locked commercial fields, current permission and effective scope; DENY wins. Submission has no stock, ledger, payable or financial effect.

When approval is required, submission creates the F0-B request, immutable business proposal, PO linkage/state/version, audit/outbox and idempotency result atomically. Missing required effective policy fails closed. Absence of policy is never interpreted as approval exemption. Auto-approval is allowed only if already supported by locked generic effective-policy behavior; F4 adds no bypass.

RETURNED revision uses PUR-06. Resubmission creates a new request linked through `supersedes_approval_request_id`; the old RETURNED request remains terminal and immutable.

## 4. F4-DEC-003 — PO approval subject

- Module: `purchasing`.
- Subject type: `purchase.order`.
- Action code: `purchase.order.approve`.
- Maker command permission: `purchase.order.submit`.
- Approval execution: generic F0-B; no separate Purchasing approval engine.

Snapshot company, branch, destination warehouse, supplier, PO version, line identities, SKU, order UOM, conversion, quantities, unit prices, discount/tax/commercial values, totals, expected date, payment term and relevant existing source/reference fields. Use canonical schema fields only. Subject/content/version revalidation occurs before activation.

Authorization covers COMPANY, BRANCH and destination WAREHOUSE through F0-A hierarchy. Maker/checker policies require `allow_self_approval = false`; SYSTEM_ADMIN is not implicitly eligible. Approval locks commercial snapshots and changes no physical inventory or payable.

## 5. F4-DEC-004 — optional RETURN lifecycle projection

An optional code-registered domain outcome projection port may be invoked for terminal RETURN only where a locked subject contract expressly requires it. For purchase.order, approval PENDING/IN_REVIEW → RETURNED and PO REQUESTED → RETURNED commit atomically in the same approval-action transaction.

The projection is not final-APPROVE activation. It applies no proposed commercial payload, stock, inventory posting or payable, and reopens no approval request. It retains normal authorization, scope, maker-checker, version, expiry, locking, audit, outbox and idempotency enforcement. Failure rolls back both transitions and all accompanying writes. The port cannot accept arbitrary client-selected callbacks, modules or SQL.

Existing APPROVE activation remains unchanged. Existing subjects without an explicitly registered projection retain zero subject effect for RETURN. F1-A/F2-A outcome behavior is not changed by this decision.

## 6. F4-DEC-005 — rejection

Terminal REJECT changes the approval request to REJECTED and does not activate the proposal, cancel/delete the PO or mutate stock. Any later PO cancellation uses the explicit domain command and its own guards. No automatic PO cancellation is introduced.

## 7. F4-DEC-006 — append-only mark-sent

`POST /api/v1/purchase-orders/{purchaseOrderId}/mark-sent`, permission `purchase.order.send`, accepts APPROVED only. PO remains APPROVED. Idempotency-Key and current-version conventions apply.

Store append-only evidence with stable ID, company, branch, PO ID, server-generated sent_at, actor/sent_by, optional reference/note and canonical audit/outbox linkage. Legitimate resend commands create distinct evidence; identical retries create none. No mandatory communication channel is invented. Domain event: `purchase.order.sent`.

Read models may derive first_sent_at, last_sent_at and sent_count. None replaces the canonical PO status.

## 8. F4-DEC-007 — cancellation

`POST /api/v1/purchase-orders/{purchaseOrderId}/cancel`, permission `purchase.order.cancel`, requires nonblank reason, OCC, idempotency and effective scope.

Eligible pre-receipt states are DRAFT, REQUESTED, RETURNED and APPROVED, subject to downstream evidence checks. Posted GR effects, supplier invoice/downstream obligations, or other evidence requiring close/reversal block destructive cancellation. CLOSED/CANCELLED cannot be cancelled again except identical idempotent replay.

An active linked approval must be cancelled atomically with the PO using canonical F0-B cancellation semantics. Preserve all approval history. Successful PO CANCELLED retains its ID/number, changes no stock, and writes audit/outbox.

## 9. F4-DEC-008 — close

Preserve `POST /api/v1/purchase-orders/{purchaseOrderId}/close`, permission `purchase.order.close`. It formally closes remaining commitment on an eligible partially received PO, or a fully received/reconciled PO. Abandoned remainder requires reason; existing stricter reason requirements remain applicable.

Preserve ordered/received/remainder history. Do not fabricate receipts, change stock, edit historical GR or delete evidence. Write audit/outbox atomically with state/version/idempotency. Future real Finance obligations may add close gates; F4 does not simulate them.

## 10. F4-DEC-009 — Goods Receipt and inspection

Draft GR has zero stock effect. Only GR POSTED creates canonical Purchasing stock-in. Preserve PO-line identity, supplier document reference, receiver/time, destination, batch/expiry where required, accepted/rejected quantities and discrepancy evidence. In canonical base quantities, accepted + rejected = received.

- Wrong SKU cannot substitute a PO line silently.
- Rejected-at-dock quantity creates no normal stock-in.
- Accepted damaged stock uses the existing canonical non-sellable/quarantine model where applicable; transfer in-transit is not an ordinary Purchasing location.
- Partial/short receipt keeps remaining PO quantity open until actual receipt or formal close.
- Concurrent posting serializes PO remaining-quantity validation; required rows/locations are locked deterministically.
- Over-receipt fails closed unless effective configuration and required approval explicitly authorize it.
- Supplier document duplicate protection, immutable evidence and idempotent response-loss replay are server-enforced.

Reuse locked fields; add fields/tables only to represent already-authorized inspection/evidence. GR, PO progress, canonical Inventory posting/ledger/balance, audit, outbox and idempotency commit or roll back together. Never duplicate Inventory balance/ledger logic.

### F4-DEC-009A — explicit SKU batch/expiry policy (owner approved 2026-10-08)

The owner selected Option 1 to resolve CMD-08/F4-DEC-009. Requirements are explicit per SKU and company, with inclusive effective_from and exclusive effective_to. Each policy supplies batch_required and expiry_required as explicit booleans; both may be false. No production defaults or historical backfill are authorized.

Canonical GR posting resolves exactly one active, non-deleted applicable policy at database posting time, validates required metadata, and records immutable policy/version/flags/effective-period evidence in the same posting transaction. Missing, inactive, expired, ambiguous or non-applicable policies block posting with zero physical effect. Configuration writes serialize per company/SKU and reject overlapping active effective periods. Existing transactions remain unchanged.

Policy configuration is canonical company-scoped master CRUD with granular master.sku_receipt_policy read/create/update/deactivate permissions, current-session/RBAC/DENY checks, OCC, idempotency and atomic audit/outbox. An explicit local-UAT workflow may configure dedicated fixtures; startup never creates policies. Batch/expiry physical reversal remains fail closed while canonical allocation is unavailable. This decision does not change F1-A UOM or F2-A Inventory invariants.

Owner authorization, 2026-10-08 (active verification follow-up): where no local actor holds receipt-policy authority, an explicit development/local-PostgreSQL-only ceremony may provision a separate non-system `LOCAL_UAT_F4_RECEIPT_POLICY` role with exactly `master.sku_receipt_policy.read` and `master.sku_receipt_policy.create`, assigned to the explicitly selected local administrator. Existing SYSTEM_ADMIN, MASTER_DATA_ADMIN, PURCHASING_OPERATOR, INVENTORY_OPERATOR and checker profiles remain unchanged. Use the canonical bootstrap transaction, tenant/scope/DENY and conflict checks, affected-session revocation, audit/outbox and persistent idempotency. Identical replay does not repeat side effects. This authorization creates no production defaults, receipt policies, additional permissions or generic IAM delegation exception. Policy creation still uses the canonical authorized application workflow.

## 11. F4-DEC-010 — Purchasing approval namespace

Module is `purchasing`; canonical action codes are:

- `purchase.order.approve`;
- `purchase.receipt.non_po`;
- `purchase.receipt.over_receive`;
- `purchase.receipt.reverse`.

Use an action only when its business path is invoked. Subjects are explicit: purchase.order and purchase.goods_receipt as applicable. Required policies use independent checker, `allow_self_approval = false`, company/branch/destination or receipt warehouse scope, immutable proposals and current effective authority. Unknown/missing required policies and unsupported conditions fail closed with canonical policy/state conflict. Threshold and tolerance values remain CONFIG/PENDING.

Non-PO is an exception with supplier, reason, restricted authority, supported reference/evidence, effective allowance configuration and approval before stock posting. Missing effective allowance blocks it; no global enablement or production seed is authorized.

## 12. F4-DEC-011 / F4-DEC-011A — partial GR reversal

`POST /api/v1/goods-receipts/{receiptId}/reverse`, permission `purchase.receipt.reverse`, corrects an eligible POSTED GR through linked compensating/counter evidence. Require reason, OCC, idempotency, current scope, effective Purchasing approval, remaining-reversible-quantity checks, downstream purchase-return/correction checks and possible-inventory-state enforcement.

The original GR remains immutable. Opposite Inventory posting, corresponding PO receipt-progress correction, counter evidence, audit/outbox and idempotency must commit atomically. Use F2-A's canonical Inventory port, not direct ledger/balance writes.

**F4-DEC-011A — LOCKED, OWNER APPROVED 2026-10-07:** Option B resolves the previously reported granularity gate. A new linked reversal may contain one/multiple GR lines, part of an accepted line quantity, or all remaining eligible quantities. Whole-document reversal is a special case of the same command, not a requirement.

For each original line: remaining reversible base quantity = original accepted stock-in − cumulative committed reversals − linked canonical physical return/correction quantities already disposed. Each requested base quantity is positive and cannot exceed that remainder. Rejected-at-dock quantity cannot be inventory-reversed.

Freeze source GR/line, SKU, unit/base quantity, original posting, location/warehouse, batch, expiry and condition/quarantine lineage wherever present. Final APPROVE of purchase.receipt.reverse through generic F0-B activates exactly the approved opposite stock effect atomically; REJECT/RETURN create none. Independent checker and mandatory reason apply.

Serialize the original GR, PO and affected inventory quantities so concurrent reversals cannot over-consume the remainder. Revalidate current downstream returns/corrections and implemented financial evidence at activation; unavailable required cross-domain correction fails closed. Canonical negative-stock rules remain unchanged.

PO progress is net accepted purchasing receipt quantity after reversals. Recompute using existing PO states: received 10 of ordered 10 minus approved reversal 2 yields net 8, remainder 2 and PARTIAL_RECEIVED. Never rewrite historical GR. Derived NONE/PARTIALLY_REVERSED/FULLY_REVERSED labels do not add persisted GR states. Every reversal retains independent actor/reason/approval/time/idempotency/audit/outbox/posting evidence; identical replay subtracts nothing again.

Required deterministic race: remainder 5, two concurrent requests for 4; committed total cannot exceed 5, and the losing activation receives a canonical conflict/business rejection. Rollback preserves all related records.

## 13. F4-DEC-012 — canonical numbering

Use document_sequences for PO, GR and other documents actually implemented. Allocation is transactional, concurrency-safe, company/configured-scope correct, non-reusing and auditable. Missing effective sequence configuration fails closed; no random or hardcoded production display-number fallback is permitted.

Only an explicit local-UAT-only ceremony may provide dedicated local numbering configuration. Production startup never seeds Purchasing formats. Template/prefix values remain business configuration.

## 14. F4-DEC-013 — supplier invoice / payable boundary

Purchasing may implement supplier invoice drafts, supplier/PO/GR linkage, duplicate prevention, 3-way match facts/results, mismatch/variance evidence and immutable commercial snapshots. No invoice action changes physical stock.

Historical invoice/payable API remains valid, but financial POST requires the real Finance/payable ledger boundary. If unavailable, retain the future contract and expose a clean dependency boundary; never report successful payable posting, fake balances or cash/bank movement. This dependency does not itself block PO + GR Core.

## 15. F4-DEC-014 — purchase return boundary

Purchase Return is a linked compensating document. Physical issue uses canonical Inventory stock-out; historical GR/invoice quantities are not destructively edited. Preserve future settlement linkage. Without real Finance settlement, implement only the authorized physical/domain boundary where feasible; no refund/payable settlement is invented. Settlement dependency does not itself block PO + GR Core.

## 16. F4-DEC-015 — configuration remains undecided

Keep effective-dated CONFIG/PENDING: PO approval bands, price variance, over-receipt and matching tolerance, non-PO branch/value allowance, tax inclusive/exclusive/calculation, costing method, commercial numbering formats, payment and supplier settlement rules. Provide hooks and fail-closed enforcement where necessary; no convenient business defaults are authorized.

## 17. Execution, security and verification boundary

Forward-only PostgreSQL 17 migrations follow 000021 and preserve existing data. New schema/constraints must enforce tenant relations, uniqueness, immutable evidence, canonical states and concurrency invariants. Do not rewrite earlier migrations.

Use granular locked master.supplier/master.supplier_contact, purchase.order and purchase.receipt permissions, including submit/send/cancel/read/reverse additions above. Company/branch/warehouse scope and DENY apply server-side; no generic business authority is granted to SYSTEM_ADMIN. Local business roles are non-system and least-privilege.

If needed, explicit opt-in local ceremonies must reject non-local/development targets, resolve canonical existing identities/context, reject conflicts, preserve history, produce atomic audit/outbox, and replay without duplicate evidence. Authority changes use canonical affected-session revocation; identical replay does not revoke fresh/unrelated sessions. Never expose credentials or execute production default seeds.

Operations UI is Indonesian-first, uses canonical states plus separate sent/approval metadata, and distinguishes VERSION_CONFLICT from STATE_CONFLICT. Required screens cover supplier, PO lifecycle, receiving/partial/discrepancy/history and implemented reversal. Preserve bound API session refresh and existing F0-A security.

Update canonical OpenAPI, regenerate the client through the repository workflow and avoid CRLF-only noise. Write unit/native/HTTP/contract/security/approval/idempotency/concurrency/rollback/audit/outbox/UI/session/Playwright tests mapped to AC-PUR-01/02, AC-CMD-08, AC-GEN and explicit F4 decision IDs. Tests must prove no PO stock effect, exact-once GR effects, atomic RETURN without activation, immutable origin, scope/DENY and independent checker.

Final coverage/PostgreSQL/Playwright/active-UAT/CI campaigns require separate owner approval. Code generation may run only the minimal necessary generation/validation command and must be reported separately. No commit, push, rebase/reset/history rewrite, stash mutation, Sales/POS, Delivery or full Finance work is authorized by this task.
