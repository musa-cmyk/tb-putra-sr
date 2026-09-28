# F2-A Scope Manifest

## Accepted canonical foundation

- Immutable `inventory_postings` and `inventory_ledger` evidence.
- Rebuildable `stock_balances` projection with exact `numeric(19,4)` quantities.
- Company, branch, warehouse, and location isolation with server-side RBAC and DENY-wins.
- Atomic document, ledger, balance, reservation, audit, outbox, and idempotency transactions.

## Accepted workflows

### Stock adjustment

`DRAFT -> PENDING_APPROVAL -> APPROVED -> POSTED`

- Domain cancellation remains guarded.
- Non-approved F0-B outcomes remain separate approval state.
- Stock changes only on the explicit approved post command.

### Stock opname

`DRAFT -> COUNTING -> REVIEW -> PENDING_APPROVAL -> APPROVED -> POSTED`

- Count snapshots and variances are persisted.
- Snapshot drift fails closed.
- Posting is all-or-nothing and immutable.

### Warehouse transfer

`DRAFT -> REQUESTED -> APPROVED/PICKING -> SHIPPED -> IN_TRANSIT -> PARTIAL_RECEIVED -> RECEIVED -> COMPLETED`

- Final approval creates source reservation; request alone has no stock effect.
- Dispatch consumes reservation and posts exact source `TRANSFER_OUT` plus `IN_TRANSIT` `TRANSFER_IN`.
- Receipt posts exact `IN_TRANSIT` `TRANSFER_OUT` plus destination/quarantine `TRANSFER_IN`.
- Partial dispatch/receipt, immutable event evidence, discrepancy approval/resolution, and explicit reconciliation-only completion are accepted.
- Cancellation is allowed only before physical dispatch.

### Read and reconciliation foundation

- Current stock, reserved/available quantities, multi-warehouse summary, and anomaly visibility.
- Deterministic stock-ledger history and source/correlation evidence.
- Adjustment, opname, and transfer reconciliation views derived from canonical ledger/balance evidence.

## Forward migrations

| Migration | Accepted scope |
|---:|---|
| `000014` | Inventory posting, ledger, balance, location, and foundation constraints |
| `000015` | Stock-adjustment workflow |
| `000016` | Stock-adjustment governance reconciliation |
| `000017` | Stock-opname workflow |
| `000018` | Warehouse-transfer workflow, reservation, dispatch, receipt, discrepancy, and paired-posting guards |
| `000019` | Inventory read/reporting indexes and foundation |
| `000020` | Transfer discrepancy immutable evidence/lifecycle guard |

## Accepted API surface

- Read/reporting: `INV-01`, `INV-02`, `inventorySummary`, `inventoryReconciliation`.
- Opname: `INV-05..09`, detail, and cancel.
- Adjustment: `INV-10..12`, detail/update, submit, and cancel.
- Transfer: `TRF-01..05`, `TRF-07..10`, discrepancy list/create/detail, and discrepancy resolution request.
- Approval execution remains exclusively within locked F0-B CTL-01..03.

## Accepted Operations UI

- `/inventory/stock`
- `/inventory/ledger`
- `/inventory/adjustments` and `/inventory/adjustments/{adjustmentId}`
- `/inventory/opname` and `/inventory/opname/{opnameId}`
- `/inventory/transfers` and `/inventory/transfers/{transferId}`

The UI preserves decimal strings, delegates authorization to the server, supports Indonesian default text, keyboard interaction, non-color-only state communication, and 360px responsive layouts.

## Explicit out of scope

- Purchasing, supplier orders/receipts/payables, and procurement UI.
- POS/Sales, pricing, customer fulfillment, delivery, and returns.
- Public catalog/publication and legacy import/cutover execution.
- Physical warehouse-transfer return/reversal workflow.
- Inventory valuation/accounting expansion beyond accepted posting evidence.
- Production deployment, provider selection, and go-live.
