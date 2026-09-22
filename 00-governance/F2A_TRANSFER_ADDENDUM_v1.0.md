# F2-A Transfer Addendum v1.0

**Status:** ACTIVE / LOCKED  
**Effective date:** 2026-09-22  
**Scope:** F2-A.5 warehouse-transfer governance reconciliation only

## 1. Authority and limited override

This addendum records owner-approved `DEC-F2A5-01..05`. It is an **ADDITIVE CONTRACT DELTA** and **LIMITED OVERRIDE** of older transfer statements only where explicitly identified below.

It reconciles:

- Technical Contract Addendum `DEC-003`;
- Lock Database transfer state and structure contracts;
- Lock API `TRF-05..10`, `CMD-06`, `CMD-07`, the transition matrix, event registry, and permission registry;
- Business Rules `BR-07.03`, `BR-07.06`, `BR-07.07`, and `BR-07.08`;
- transfer workflow, wireframe actions, and status labels;
- `AC-TRF-01-03..05` and `AC-CMD-06/07`;
- the F2-A.2 inventory-posting boundary only through the additive transfer-specific compatibility contract in Section 6.

F0-A authorization and tenant isolation, generic F0-B approval behavior, F1-A SKU/UOM rules, F2-A.1 inventory invariants, F2-A.2 non-transfer behavior, F2-A.3 adjustment behavior, and F2-A.4 opname behavior remain unchanged. Physical transfer return/reversal remains outside F2-A.5.

## 2. Canonical transfer state model

The persisted `stock_transfers.status` vocabulary remains:

- `DRAFT`
- `REQUESTED`
- `APPROVED`
- `PICKING`
- `SHIPPED`
- `IN_TRANSIT`
- `PARTIAL_RECEIVED`
- `RECEIVED`
- `COMPLETED`
- `CANCELLED`

`RETURNED` is not persisted by a generic F0-B `RETURN` action. For F2-A.5 it is an approval-derived effective workflow label produced by persisted transfer `REQUESTED` plus linked approval status `RETURNED`. This is a narrow reinterpretation of Technical Contract Addendum `DEC-003`; it does not add a generic F0-B subject-mutation hook.

Read models expose separately:

- canonical transfer `status`;
- linked `approval_status`;
- derived `effective_workflow_label`.

## 3. DEC-F2A5-01 — canonical partial dispatch

Legal dispatch transitions are:

| From | Command result | To |
|---|---|---|
| `APPROVED` or `PICKING` | partial first dispatch | `SHIPPED` |
| `SHIPPED` | additional partial dispatch | `SHIPPED` |
| `SHIPPED` | final dispatch | `IN_TRANSIT` |
| `APPROVED` or `PICKING` | full first dispatch | `IN_TRANSIT` |

`SHIPPED` means at least one positive quantity has physically departed while a dispatch obligation remains open. Receiving is forbidden in this state. `IN_TRANSIT` means every required dispatch quantity has departed and receiving may begin.

Each `stock_transfer_items` row retains `requested_qty_base` and cumulative `shipped_qty_base`. `remaining_to_ship_qty_base` is derived exactly as `requested_qty_base - shipped_qty_base`; it is not an independently editable quantity.

Every dispatch creates immutable event evidence:

- `transfer_dispatches`: dispatch identity, company, parent transfer, dispatch time, actor, correlation, posting reference, and immutable event metadata;
- `transfer_dispatch_items`: dispatch identity, parent transfer line, event quantity in base UOM, source operational stock location, and immutable event-line identity.

The dispatch event and event-line IDs are canonical posting lineage for partial retries and source deduplication. Cumulative quantities on transfer lines are projections of committed immutable dispatch events.

Once cumulative dispatched quantity is greater than zero, ordinary transfer cancellation is forbidden. Cancellation may never delete, reverse, or obscure dispatch evidence.

## 4. DEC-F2A5-02 — request, approval, and reservation timing

The domain request command transitions an eligible `DRAFT` transfer to `REQUESTED` and creates the F0-B request atomically. Request creation produces no reservation, on-hand movement, inventory posting, or inventory ledger row.

Canonical approval identity is:

- `subject_type = inventory.stock_transfer`
- `action_code = inventory.transfer.approve`
- maker permission = `transfer.request`
- checker execution = F0-B `CTL-03` with `approval.action.create`

Final CTL-03 approval invokes the registered transfer subject adapter in the existing F0-B final-activation transaction. It atomically:

1. approves the F0-B request;
2. transitions the transfer subject from `REQUESTED` to `APPROVED`;
3. creates active source reservations for approved quantities and locations;
4. writes subject and approval audit evidence;
5. emits generic approval events plus `transfer.approved`;
6. completes approval-command idempotency evidence.

Reservation is an allocation/availability effect. It changes neither on-hand nor the inventory ledger. Failure to create every reservation rolls back the approval request, transfer transition, audit, outbox, and idempotency writes.

Dispatch consumes reservation equal to the committed dispatch quantity. Final dispatch consumes the remaining transfer reservation. Eligible pre-dispatch domain cancellation releases all active transfer reservations atomically.

Non-approved F0-B outcomes are:

| Approval outcome | Transfer subject | Reservation/stock effect | Allowed domain continuation |
|---|---|---|---|
| `REJECTED` | remains `REQUESTED` | none | domain cancellation |
| `RETURNED` | remains `REQUESTED`; derived label `RETURNED` | none | maker revision and superseding request, or domain cancellation |
| `CANCELLED` | remains `REQUESTED` | none | domain cancellation/new-document rules |
| `EXPIRED` | remains `REQUESTED` | none | domain cancellation/new-document rules |

Generic F0-B zero-subject-effect behavior for these outcomes remains unchanged. Revision while the effective label is `RETURNED` is an explicitly authorized domain edit; resubmission creates a new approval request with `supersedes_approval_request_id`.

Lock API `TRF-06` is retired as a direct approval execution path. Approval decisions execute only through `CTL-03`; no second domain approval endpoint or permission path may compete with F0-B.

## 5. DEC-F2A5-03 — received and completed

The canonical receiving sequence is:

`IN_TRANSIT -> PARTIAL_RECEIVED -> RECEIVED -> COMPLETED`

`RECEIVED` means all dispatched quantity is physically accounted for, while final reconciliation may remain. It is not equivalent to `COMPLETED`.

`TRF-09` remains an explicit, idempotent complete command. `RECEIVED -> COMPLETED` requires all of the following after locking and re-reading the transfer:

- no undispatched required quantity;
- no remaining transfer-attributed in-transit quantity;
- every line reconciled;
- no unresolved discrepancy;
- every required discrepancy approval and resolution posting committed;
- no active transfer reservation;
- current expected version;
- effective authorization covering both affected warehouse scopes or company-level authority, with DENY winning on either required scope.

Completion performs no stock movement. It increments the transfer version and atomically writes audit, `transfer.completed`, and idempotency evidence. `COMPLETED` is immutable and terminal. Receipt must never auto-complete the transfer.

## 6. DEC-F2A5-04 — paired transfer ledger and in-transit custody

Transfer custody uses the existing company-scoped virtual `stock_locations` row whose `location_type` is `IN_TRANSIT`.

The system-controlled in-transit location:

- is not a normal operational warehouse;
- is not selectable in ordinary UI;
- is not eligible for POS, ordinary purchasing, ordinary opname, or manual adjustment;
- may be mutated only by transfer-domain posting and approved transfer-discrepancy resolution;
- remains included in transfer reconciliation evidence.

For each base quantity, dispatch creates one immutable `TRANSFER_DISPATCH` posting containing an exact pair:

1. `TRANSFER_OUT` at the source operational location, negative quantity;
2. `TRANSFER_IN` at the company in-transit location, positive equal quantity.

Receipt creates a separate immutable `TRANSFER_RECEIPT` posting containing an exact pair:

1. `TRANSFER_OUT` at the same company in-transit location, negative accounted quantity;
2. `TRANSFER_IN` at the destination operational or quarantine location, positive equal quantity.

Every ordinary dispatch/receipt posting must sum to exactly zero base quantity. Dispatch and receipt event IDs and event-line IDs are their posting source lineage. Each event retains its parent transfer ID and transfer-line ID. Idempotency plus unique event-line lineage prevents duplicate movement without preventing legitimate later partial events.

Completion reconciliation proves:

- cumulative source out equals cumulative in-transit in;
- cumulative in-transit out equals cumulative destination/quarantine in for ordinary accounted quantities;
- transfer-attributed in-transit quantity is zero;
- all historical ledger rows remain append-only.

### 6.1 Additive F2-A.2 compatibility contract

F2-A.2 gains a transfer-specific paired-posting batch capability. It permits `TRANSFER_OUT` plus `TRANSFER_IN` in the same `TRANSFER_DISPATCH` or `TRANSFER_RECEIPT` transaction only when the transfer service validates the source/destination location roles and exact zero-sum base quantity.

The capability must use deterministic multi-location locking, immutable posting/ledger evidence, and event-line source deduplication. It must not alter adjustment, opname, opening-balance, purchasing, sales, return, or other existing posting behavior.

## 7. DEC-F2A5-05 — transfer discrepancy

Canonical discrepancy categories are exactly:

- `SHORT_RECEIPT`
- `OVER_RECEIPT`
- `DAMAGED`
- `REJECTED`
- `WRONG_ITEM`
- `OTHER`

Every discrepancy requires a reason and creates immutable `transfer_discrepancies` evidence linked to company, transfer, transfer line, receipt/event where applicable, category, observed base quantity, actor, time, correlation, and resolution lineage. Resolution is derived from null/non-null resolution evidence; no additional transfer status is introduced. Any unresolved discrepancy blocks `COMPLETED`.

Normal receipt may commit before discrepancy resolution:

- accepted quantity posts normally to the destination operational location;
- dispatched damaged/rejected quantity physically received posts from in-transit to destination quarantine;
- short quantity remains transfer-attributed in-transit;
- over-receipt/wrong-item custody is recorded but does not increase ordinary available, reservable, or sellable stock before approved resolution.

Discrepancy approval uses:

- `subject_type = inventory.stock_transfer_discrepancy`
- `action_code = inventory.transfer.discrepancy.resolve`
- maker permission = `transfer.discrepancy.resolve`
- checker execution = F0-B `CTL-03` with `approval.action.create`

The immutable proposal snapshots the discrepancy evidence, intended resolution, exact quantities/locations, reason, subject version, and expected posting role. Final approval revalidates it and applies the resolution atomically.

Approved resolution uses additive posting type `TRANSFER_DISCREPANCY` with existing directional movement roles:

- confirmed shortage: `TRANSFER_OUT` from the transfer-attributed in-transit custody;
- approved overage/wrong item: `TRANSFER_IN` to destination quarantine;
- damaged/rejected already posted to quarantine: no duplicate movement; record resolution/disposition responsibility only.

`TRANSFER_DISCREPANCY` is not subject to the ordinary zero-sum rule because it is explicit approved exception evidence. It requires the linked discrepancy, reason, approved F0-B request, audit, outbox, and reconciliation lineage. It cannot rewrite normal dispatch or receipt ledger rows. Later disposal, physical return, or other disposition remains separately governed and outside F2-A.5.

## 8. API and state-transition reconciliation

The canonical paths remain `/api/v1/stock-transfers...` and permissions remain the existing locked `transfer.*` namespace.

| Contract | Reconciled behavior |
|---|---|
| `TRF-04` update | Edits persisted `DRAFT`, or persisted `REQUESTED` only when its linked approval is `RETURNED` and the effective workflow label is therefore `RETURNED` |
| `TRF-05` request | Creates F0-B request and `REQUESTED`; creates no reservation |
| `TRF-06` approve | Retired as direct execution; CTL-03 is authoritative |
| `TRF-07` dispatch | Accepts `APPROVED`, `PICKING`, or `SHIPPED`; returns `SHIPPED` for partial or `IN_TRANSIT` for final |
| `TRF-08` receipts | Accepts `IN_TRANSIT` or `PARTIAL_RECEIVED`; returns `PARTIAL_RECEIVED` or `RECEIVED`; may create discrepancy evidence/request |
| `TRF-09` complete | Explicit `RECEIVED -> COMPLETED` after locked reconciliation guards |
| `TRF-10` cancel | Only before any dispatched quantity; releases active reservations |

All mutation commands require locked idempotency and optimistic-concurrency conventions. Status is never accepted through generic PATCH.

## 9. Events

Reuse:

- `transfer.requested`
- `transfer.dispatched`
- `transfer.received`

Add:

- `transfer.approved`
- `transfer.discrepancy.raised`
- `transfer.discrepancy.resolved`
- `transfer.completed`
- `transfer.cancelled`

No separate partial-dispatch or partial-receipt event name is added. `transfer.dispatched` includes dispatch ID, event and cumulative quantities, `is_final`, and resulting `SHIPPED`/`IN_TRANSIT` state. `transfer.received` includes receipt ID, event and cumulative quantities, `is_final`, and resulting receiving state. Generic approval events remain separate.

## 10. Permissions and scope

The existing locked permission namespace is authoritative:

- `transfer.read`
- `transfer.create`
- `transfer.update`
- `transfer.request`
- `transfer.dispatch`
- `transfer.receive`
- `transfer.discrepancy.resolve`
- `transfer.complete`
- `transfer.cancel`

No competing `inventory.transfer.*` permissions are introduced. Direct `transfer.approve` execution is superseded by `approval.action.create` through CTL-03.

Scope enforcement is:

- create/update/request/pre-dispatch cancel: source warehouse;
- dispatch: source warehouse;
- receive: destination warehouse;
- discrepancy resolution and completion: both affected warehouse scopes or company-level authority.

Active identity/session, company isolation, current assignment, RBAC, hierarchical scope, explicit DENY precedence, and non-enumerating hidden-resource behavior remain server-authoritative.

## 11. Acceptance reconciliation

This addendum is authoritative for the transfer portions of `AC-TRF-01-03..05` and `AC-CMD-06/07`. Required evidence includes:

- deterministic partial and final dispatch transitions;
- cumulative shipment/receipt quantities and immutable event lineage;
- approval-time reservation creation with rollback on failure;
- zero stock movement for request and non-approved approval outcomes;
- exact paired source/transit/destination postings and conservation;
- no cancellation after physical dispatch;
- discrepancy creation, approval, resolution, and completion blocking;
- explicit reconciliation-only completion;
- scope/DENY, optimistic concurrency, idempotency, rollback, and concurrent-worker/command safety;
- PostgreSQL-native evidence for dispatch/receipt races, opposite directions, deduplication, conservation, and failure atomicity.

Physical transfer return is not accepted as F2-A.5 evidence and remains out of scope.

## 12. Implementation authorization boundary

This addendum resolves governance only. It does not create executable migrations, runtime code, OpenAPI artifacts, generated clients, UI, tests, or deployment configuration. F2-A.5 implementation requires separate explicit authorization.

---

_End of F2-A Transfer Addendum v1.0._
