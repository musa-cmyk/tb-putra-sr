# Lock API v0.1

## TB Putra SR Unified Retail and Distribution System

**Status:** API LOCKED v0.1  
**Basis:** Lock Database v0.1, Business Rules v0.1, and approved module workflows  
**Protocol:** REST over HTTPS, JSON UTF-8  
**Base path:** `/api/v1`  
**Next stage:** Wireframe  

This document is the canonical application API contract. It locks resource names, endpoint patterns, commands, authorization, scope, idempotency, concurrency, errors, events, and the acceptance gate. It does not introduce a second source of truth outside the tables and ledgers locked in Lock Database v0.1.

## 1 Executive Lock Decisions

| Decision | Locked Result | Status |
|---|---|---|
| Architecture | REST resources plus explicit business command endpoints | LOCKED |
| Versioning | Path major version `/api/v1`; additive changes remain in v1 | LOCKED |
| Representation | JSON UTF-8; snake_case fields; ISO 8601 timestamps with timezone | LOCKED |
| Identity | Bearer access token; rotating refresh token; MFA supported | LOCKED |
| Tenant boundary | Company from verified token and active context; body cannot override | LOCKED |
| Scope | Permission plus company/branch/warehouse/counter scope on every resource | LOCKED |
| Transactions | Command endpoint maps to one database transaction and one atomic posting boundary | LOCKED |
| Idempotency | Required for creates, commands, payment, posting, and external callbacks | LOCKED |
| Concurrency | ETag/If-Match or expected_version based on database version_no | LOCKED |
| Errors | Stable machine code, field errors, request_id, and retryable flag | LOCKED |
| Events | Transactional outbox; at-least-once delivery; consumer deduplication by event id | LOCKED |
| General ledger | Not exposed in v0.1; finance integration boundary only | OUT OF SCOPE |
| Thresholds | Operational limits remain effective-dated configuration | CONFIG |

## 2 API Conventions

- All business endpoints are under `/api/v1`; authentication endpoints are `/api/v1/auth/*`.
- Resource paths use plural kebab-case; JSON fields use snake_case; UUIDs are opaque.
- Server calculates totals, balances, taxes, available stock, exposure, and state. Client totals are never authoritative.
- `GET` is safe; `PUT` is full replacement where stated; `PATCH` is partial update; commands use `POST`.
- Posted transactions, ledgers, approval actions, and audit records are immutable. Corrections use reverse, void, or compensating commands.
- Timestamps are stored and returned in UTC. `display_timezone` may be requested for reports but never changes stored timestamps.
- Money is a JSON string with 2 decimal places; quantity is a JSON string with up to 4 decimals; conversion has up to 8 decimals.
- Empty optional value is `null`; absent fields in PATCH mean no change. Empty string is not equivalent to null.

### Required Headers

| Header | Use | Rule |
|---|---|---|
| Authorization | All protected endpoints | `Bearer <access_token>` |
| X-Company-Id | All business requests | Must be present in effective token contexts |
| X-Branch-Id | Branch-scoped operation | Must be allowed by effective scopes |
| X-Warehouse-Id | Warehouse command when not explicit in resource | Must belong to branch/company |
| X-Counter-Id | POS and cash operation | Must belong to branch |
| X-Request-Id | Recommended on every request | UUID; server generates when absent |
| Idempotency-Key | POST create/command and external callback | Unique per company, scope, and operation |
| If-Match | PATCH/PUT and selected commands | ETag from latest resource |
| Accept-Language | Optional | `id-ID` default; `en-US` supported |

## 3 Response, Pagination, Filtering, and Expansion

### Success Envelope

```json
{"data":{"id":"uuid","status":"DRAFT","version_no":1},"meta":{"request_id":"uuid","server_time":"2026-09-11T10:00:00Z"},"links":{"self":"/api/v1/sales-orders/uuid"}}
```

### Collection Envelope

```json
{"data":[],"meta":{"request_id":"uuid","page_size":25,"next_cursor":"opaque-or-null"},"links":{"self":"...","next":"..."}}
```

- Cursor pagination is canonical. `page_size` default 25, maximum 100.
- Filters use explicit query fields, for example `status=POSTED&created_at_gte=...&branch_id=...`.
- Sort uses `sort=field` or `sort=-field`; unsupported sorts return `VALIDATION_FAILED`.
- Sparse fields use `fields=id,document_no,status`; bounded relationships use `include=items,customer`.
- Collection totals are omitted unless the endpoint explicitly supports `include_total=true`.
- Search is accent/case tolerant where applicable but exact SKU, barcode, and document filters remain exact.

## 4 Authentication, Authorization, and Context

Authorization result is the intersection of token identity, active assignment dates, role permissions, explicit DENY, selected company context, and resource scope. DENY wins. Resource-not-found and out-of-scope both return a non-enumerating response.

| Permission Suffix | Typical Operation | Meaning |
|---|---|---|
| read | GET collection/detail | Scope-filtered read |
| create | POST collection | Create DRAFT or master record |
| update | PATCH/PUT | Mutable states only; If-Match required |
| deactivate | POST /{id}/deactivate | Master only; does not delete referenced data |
| confirm/submit/request | POST command | Runs validation and may request approval |
| approve | POST command | Maker-checker and policy snapshot enforced |
| post | POST command | Creates immutable document/ledger effects |
| reverse/void | POST command | Creates compensating records |
| export | GET or report job | Sensitive fields redacted; asynchronous when large |

Sensitive commands require recent authentication or MFA according to policy. The API never trusts role, company, branch, warehouse, counter, price, cost, total, approval status, or ledger effect supplied by the client.

## 5 Master Data CRUD Contract

Every resource below inherits the locked pattern: `GET /resource`, `POST /resource`, `GET /resource/{id}`, `PATCH /resource/{id}`, and `POST /resource/{id}/deactivate`. Create requires `<permission>.create`, read requires `<permission>.read`, update requires `<permission>.update`, and deactivate requires `<permission>.deactivate`. Updates require `If-Match`; deactivation fails when the record is still required by an active policy or transaction.

| API Resource | Permission Prefix | Canonical Table | Locked Pattern |
|---|---|---|---|
| companies | admin.company | companies | GET/POST /companies; GET/PATCH /companies/{id}; POST /companies/{id}/deactivate |
| branches | admin.branch | branches | GET/POST /branches; GET/PATCH /branches/{id}; POST /branches/{id}/deactivate |
| warehouses | admin.warehouse | warehouses | GET/POST /warehouses; GET/PATCH /warehouses/{id}; POST /warehouses/{id}/deactivate |
| stock-locations | admin.stock_location | stock_locations | GET/POST /stock-locations; GET/PATCH /stock-locations/{id}; POST /stock-locations/{id}/deactivate |
| counters | admin.counter | counters | GET/POST /counters; GET/PATCH /counters/{id}; POST /counters/{id}/deactivate |
| employees | admin.employee | employees | GET/POST /employees; GET/PATCH /employees/{id}; POST /employees/{id}/deactivate |
| users | admin.user | users | GET/POST /users; GET/PATCH /users/{id}; POST /users/{id}/deactivate |
| roles | admin.role | roles | GET/POST /roles; GET/PATCH /roles/{id}; POST /roles/{id}/deactivate |
| reason-codes | admin.reason_code | reason_codes | GET/POST /reason-codes; GET/PATCH /reason-codes/{id}; POST /reason-codes/{id}/deactivate |
| document-sequences | admin.document_sequence | document_sequences | GET/POST /document-sequences; GET/PATCH /document-sequences/{id}; POST /document-sequences/{id}/deactivate |
| approval-policies | admin.approval_policy | approval_policies | GET/POST /approval-policies; GET/PATCH /approval-policies/{id}; POST /approval-policies/{id}/deactivate |
| categories | master.category | categories | GET/POST /categories; GET/PATCH /categories/{id}; POST /categories/{id}/deactivate |
| brands | master.brand | brands | GET/POST /brands; GET/PATCH /brands/{id}; POST /brands/{id}/deactivate |
| units | master.unit | units | GET/POST /units; GET/PATCH /units/{id}; POST /units/{id}/deactivate |
| products | master.product | products | GET/POST /products; GET/PATCH /products/{id}; POST /products/{id}/deactivate |
| skus | master.sku | product_skus | GET/POST /skus; GET/PATCH /skus/{id}; POST /skus/{id}/deactivate |
| sku-units | master.sku_unit | sku_units | GET/POST /sku-units; GET/PATCH /sku-units/{id}; POST /sku-units/{id}/deactivate |
| tax-codes | master.tax_code | tax_codes | GET/POST /tax-codes; GET/PATCH /tax-codes/{id}; POST /tax-codes/{id}/deactivate |
| payment-methods | master.payment_method | payment_methods | GET/POST /payment-methods; GET/PATCH /payment-methods/{id}; POST /payment-methods/{id}/deactivate |
| banks | master.bank | banks | GET/POST /banks; GET/PATCH /banks/{id}; POST /banks/{id}/deactivate |
| price-lists | master.price_list | price_lists | GET/POST /price-lists; GET/PATCH /price-lists/{id}; POST /price-lists/{id}/deactivate |
| customer-types | master.customer_type | customer_types | GET/POST /customer-types; GET/PATCH /customer-types/{id}; POST /customer-types/{id}/deactivate |
| customers | master.customer | customers | GET/POST /customers; GET/PATCH /customers/{id}; POST /customers/{id}/deactivate |
| customer-addresses | master.customer_address | customer_addresses | GET/POST /customer-addresses; GET/PATCH /customer-addresses/{id}; POST /customer-addresses/{id}/deactivate |
| customer-contacts | master.customer_contact | customer_contacts | GET/POST /customer-contacts; GET/PATCH /customer-contacts/{id}; POST /customer-contacts/{id}/deactivate |
| customer-credit-profiles | finance.customer_credit | customer_credit_profiles | GET/POST /customer-credit-profiles; GET/PATCH /customer-credit-profiles/{id}; POST /customer-credit-profiles/{id}/deactivate |
| suppliers | master.supplier | suppliers | GET/POST /suppliers; GET/PATCH /suppliers/{id}; POST /suppliers/{id}/deactivate |
| supplier-contacts | master.supplier_contact | supplier_contacts | GET/POST /supplier-contacts; GET/PATCH /supplier-contacts/{id}; POST /supplier-contacts/{id}/deactivate |

Special nested routes: `/products/{productId}/skus`, `/skus/{skuId}/units`, `/price-lists/{priceListId}/items`, `/customers/{customerId}/addresses`, `/customers/{customerId}/contacts`, `/suppliers/{supplierId}/contacts`, and `/approval-policies/{policyId}/steps`. Bulk import/export uses asynchronous report/import jobs and does not bypass field validation, permission, duplicate detection, or audit.

## 6 Endpoint Catalog

### Authentication and Context

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| AUTH-01 | POST | `/api/v1/auth/login` | public | Authenticate local or configured identity provider; return access and refresh tokens | REQUIRED |
| AUTH-02 | POST | `/api/v1/auth/refresh` | authenticated | Rotate refresh token and issue access token | REQUIRED |
| AUTH-03 | POST | `/api/v1/auth/logout` | authenticated | Revoke current refresh token family | RECOMMENDED |
| AUTH-04 | GET | `/api/v1/me` | authenticated | Return user, employee, roles, permissions, and effective scopes | - |
| AUTH-05 | GET | `/api/v1/me/contexts` | authenticated | Return allowed company, branch, warehouse, and counter contexts | - |
| AUTH-06 | POST | `/api/v1/me/context` | authenticated | Validate and select operational context without changing authorization | REQUIRED |

### Access Administration

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| IAM-01 | GET | `/api/v1/permissions` | admin.permission.read | Read canonical permission catalog | - |
| IAM-02 | GET | `/api/v1/users/{userId}/roles` | admin.user_role.read | List effective and scheduled role assignments | - |
| IAM-03 | POST | `/api/v1/users/{userId}/roles` | admin.user_role.assign | Assign role with effective interval | REQUIRED |
| IAM-04 | DELETE | `/api/v1/users/{userId}/roles/{roleId}` | admin.user_role.revoke | End active assignment; never erase history | REQUIRED |
| IAM-05 | GET | `/api/v1/users/{userId}/scopes` | admin.user_scope.read | List direct and inherited scopes | - |
| IAM-06 | POST | `/api/v1/users/{userId}/scopes` | admin.user_scope.assign | Assign ALLOW or DENY scope | REQUIRED |
| IAM-07 | DELETE | `/api/v1/users/{userId}/scopes/{scopeKey}` | admin.user_scope.revoke | End scope assignment | REQUIRED |
| IAM-08 | PUT | `/api/v1/roles/{roleId}/permissions` | admin.role_permission.manage | Replace permission set using If-Match | REQUIRED |

### Sales Orders and Invoices

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| SAL-01 | GET | `/api/v1/sales-orders` | sales.order.read | Search orders within effective scope | - |
| SAL-02 | POST | `/api/v1/sales-orders` | sales.order.create | Create DRAFT order with price and cost snapshots | REQUIRED |
| SAL-03 | GET | `/api/v1/sales-orders/{orderId}` | sales.order.read | Read order with items, adjustments, payment, delivery summary | - |
| SAL-04 | PATCH | `/api/v1/sales-orders/{orderId}` | sales.order.update | Update DRAFT or RETURNED order using If-Match | REQUIRED |
| SAL-05 | POST | `/api/v1/sales-orders/{orderId}/confirm` | sales.order.confirm | Validate pricing, credit, availability, and reserve stock | REQUIRED |
| SAL-06 | POST | `/api/v1/sales-orders/{orderId}/approve` | sales.order.approve | Apply approved decision when direct approval is permitted | REQUIRED |
| SAL-07 | POST | `/api/v1/sales-orders/{orderId}/post` | sales.order.post | Post pickup sale or finalize financial document atomically | REQUIRED |
| SAL-08 | POST | `/api/v1/sales-orders/{orderId}/cancel` | sales.order.cancel | Cancel allowed state with reason; release reservation | REQUIRED |
| SAL-09 | POST | `/api/v1/sales-orders/{orderId}/void` | sales.order.void | Void posted document through compensating entries | REQUIRED |
| SAL-10 | GET | `/api/v1/sales-invoices` | sales.invoice.read | Search posted customer invoices | - |
| SAL-11 | GET | `/api/v1/sales-invoices/{invoiceId}` | sales.invoice.read | Read immutable invoice and receivable trace | - |
| SAL-12 | POST | `/api/v1/sales-invoices/{invoiceId}/reverse` | sales.invoice.reverse | Create reversal and compensating receivable posting | REQUIRED |

### Payments and Receivables

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| PAY-01 | GET | `/api/v1/payment-receipts` | payment.receipt.read | Search receipts by date, customer, method, status | - |
| PAY-02 | POST | `/api/v1/payment-receipts` | payment.receipt.create | Create receipt with mixed payment lines | REQUIRED |
| PAY-03 | GET | `/api/v1/payment-receipts/{receiptId}` | payment.receipt.read | Read receipt, allocations, and verification status | - |
| PAY-04 | POST | `/api/v1/payment-receipts/{receiptId}/verify` | payment.receipt.verify | Verify reference and evidence before posting | REQUIRED |
| PAY-05 | POST | `/api/v1/payment-receipts/{receiptId}/post` | payment.receipt.post | Post cash/deposit/receivable effects atomically | REQUIRED |
| PAY-06 | POST | `/api/v1/payment-receipts/{receiptId}/reverse` | payment.receipt.reverse | Reverse receipt and allocations without deleting history | REQUIRED |
| PAY-07 | GET | `/api/v1/receivables` | finance.receivable.read | List reconstructed receivable balances | - |
| PAY-08 | GET | `/api/v1/customers/{customerId}/receivable-ledger` | finance.receivable.read | Read immutable customer sub-ledger | - |
| PAY-09 | GET | `/api/v1/customers/{customerId}/deposits` | finance.deposit.read | Read customer deposit balance and ledger | - |
| PAY-10 | POST | `/api/v1/payment-receipts/{receiptId}/allocate` | payment.allocation.manage | Allocate unallocated payment to invoice or deposit | REQUIRED |

### Inventory and Stock Opname

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| INV-01 | GET | `/api/v1/stock-balances` | inventory.balance.read | Read rebuildable on-hand, reserved, available, and average cost | - |
| INV-02 | GET | `/api/v1/inventory-ledger` | inventory.ledger.read | Search immutable stock movements | - |
| INV-03 | GET | `/api/v1/stock-reservations` | inventory.reservation.read | Search active and historical reservations | - |
| INV-04 | POST | `/api/v1/stock-reservations/{reservationId}/release` | inventory.reservation.release | Release remaining reservation | REQUIRED |
| INV-05 | GET | `/api/v1/stock-opnames` | inventory.opname.read | Search stock count sessions | - |
| INV-06 | POST | `/api/v1/stock-opnames` | inventory.opname.create | Start count and optional movement freeze | REQUIRED |
| INV-07 | PUT | `/api/v1/stock-opnames/{opnameId}/counts` | inventory.opname.count | Upsert counts while COUNTING using If-Match | REQUIRED |
| INV-08 | POST | `/api/v1/stock-opnames/{opnameId}/review` | inventory.opname.review | Calculate variances and request approval if needed | REQUIRED |
| INV-09 | POST | `/api/v1/stock-opnames/{opnameId}/post` | inventory.opname.post | Create adjustment and inventory posting | REQUIRED |
| INV-10 | GET | `/api/v1/stock-adjustments` | inventory.adjustment.read | Search approved corrections | - |
| INV-11 | POST | `/api/v1/stock-adjustments` | inventory.adjustment.create | Create adjustment request with reason | REQUIRED |
| INV-12 | POST | `/api/v1/stock-adjustments/{adjustmentId}/post` | inventory.adjustment.post | Post approved stock correction | REQUIRED |
| INV-13 | POST | `/api/v1/inventory-postings/{postingId}/reverse` | inventory.posting.reverse | Create opposite inventory posting | REQUIRED |

### Stock Transfers

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| TRF-01 | GET | `/api/v1/stock-transfers` | transfer.read | Search transfers across allowed branches | - |
| TRF-02 | POST | `/api/v1/stock-transfers` | transfer.create | Create one end-to-end transfer ID | REQUIRED |
| TRF-03 | GET | `/api/v1/stock-transfers/{transferId}` | transfer.read | Read items, dispatch, receipts, and discrepancies | - |
| TRF-04 | PATCH | `/api/v1/stock-transfers/{transferId}` | transfer.update | Update DRAFT or RETURNED transfer | REQUIRED |
| TRF-05 | POST | `/api/v1/stock-transfers/{transferId}/request` | transfer.request | Submit transfer and reserve source stock | REQUIRED |
| TRF-06 | POST | `/api/v1/stock-transfers/{transferId}/approve` | transfer.approve | Approve transfer within policy | REQUIRED |
| TRF-07 | POST | `/api/v1/stock-transfers/{transferId}/dispatch` | transfer.dispatch | Move source stock to IN_TRANSIT | REQUIRED |
| TRF-08 | POST | `/api/v1/stock-transfers/{transferId}/receipts` | transfer.receive | Record partial or final receipt and discrepancy | REQUIRED |
| TRF-09 | POST | `/api/v1/stock-transfers/{transferId}/complete` | transfer.complete | Close only after quantities reconcile | REQUIRED |
| TRF-10 | POST | `/api/v1/stock-transfers/{transferId}/cancel` | transfer.cancel | Cancel eligible state and release reservation | REQUIRED |

### Purchasing and Payables

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| PUR-01 | GET | `/api/v1/purchase-requests` | purchase.request.read | Search internal purchase requests | - |
| PUR-02 | POST | `/api/v1/purchase-requests` | purchase.request.create | Create request without stock or payable effect | REQUIRED |
| PUR-03 | POST | `/api/v1/purchase-requests/{requestId}/submit` | purchase.request.submit | Submit for approval | REQUIRED |
| PUR-04 | POST | `/api/v1/purchase-orders` | purchase.order.create | Create PO from request or direct entry | REQUIRED |
| PUR-05 | GET | `/api/v1/purchase-orders/{purchaseOrderId}` | purchase.order.read | Read PO and receipt/invoice progress | - |
| PUR-06 | PATCH | `/api/v1/purchase-orders/{purchaseOrderId}` | purchase.order.update | Update DRAFT or RETURNED PO | REQUIRED |
| PUR-07 | POST | `/api/v1/purchase-orders/{purchaseOrderId}/approve` | purchase.order.approve | Approve PO and lock commercial snapshot | REQUIRED |
| PUR-08 | POST | `/api/v1/purchase-orders/{purchaseOrderId}/close` | purchase.order.close | Close remaining quantity with reason | REQUIRED |
| PUR-09 | POST | `/api/v1/goods-receipts` | purchase.receipt.create | Create PO or approved non-PO receipt | REQUIRED |
| PUR-10 | POST | `/api/v1/goods-receipts/{receiptId}/post` | purchase.receipt.post | Increase stock at warehouse or quarantine | REQUIRED |
| PUR-11 | POST | `/api/v1/supplier-invoices` | payable.invoice.create | Create supplier invoice and 3-way match result | REQUIRED |
| PUR-12 | POST | `/api/v1/supplier-invoices/{invoiceId}/post` | payable.invoice.post | Post payable after match and approval | REQUIRED |
| PUR-13 | GET | `/api/v1/payables` | finance.payable.read | List reconstructed supplier payable balances | - |
| PUR-14 | POST | `/api/v1/supplier-payments` | payable.payment.create | Create supplier payment and allocations | REQUIRED |
| PUR-15 | POST | `/api/v1/supplier-payments/{paymentId}/post` | payable.payment.post | Post supplier payment atomically | REQUIRED |
| PUR-16 | POST | `/api/v1/purchase-returns` | purchase.return.create | Create return to supplier | REQUIRED |
| PUR-17 | POST | `/api/v1/purchase-returns/{returnId}/dispatch` | purchase.return.dispatch | Reduce stock and initiate settlement | REQUIRED |

### Delivery

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| DLV-01 | GET | `/api/v1/delivery-orders` | delivery.order.read | Search logistics orders | - |
| DLV-02 | POST | `/api/v1/delivery-orders` | delivery.order.create | Create one delivery split from a sales order | REQUIRED |
| DLV-03 | GET | `/api/v1/delivery-orders/{deliveryId}` | delivery.order.read | Read items, assignment, attempts, and POD | - |
| DLV-04 | PATCH | `/api/v1/delivery-orders/{deliveryId}` | delivery.order.update | Update WAITING or PREPARING delivery | REQUIRED |
| DLV-05 | POST | `/api/v1/delivery-orders/{deliveryId}/assign` | delivery.assign | Assign driver and optional vehicle | REQUIRED |
| DLV-06 | POST | `/api/v1/delivery-orders/{deliveryId}/ready` | delivery.prepare | Confirm picked quantities and reservation | REQUIRED |
| DLV-07 | POST | `/api/v1/delivery-orders/{deliveryId}/dispatch` | delivery.dispatch | Move stock to IN_TRANSIT and open attempt | REQUIRED |
| DLV-08 | POST | `/api/v1/delivery-orders/{deliveryId}/attempts` | delivery.attempt.create | Record arrival outcome or failure reason | REQUIRED |
| DLV-09 | POST | `/api/v1/delivery-orders/{deliveryId}/complete` | delivery.complete | Confirm delivered quantities, POD, COD handover | REQUIRED |
| DLV-10 | POST | `/api/v1/delivery-orders/{deliveryId}/return-to-warehouse` | delivery.return | Receive undelivered items to controlled location | REQUIRED |
| DLV-11 | POST | `/api/v1/delivery-orders/{deliveryId}/close` | delivery.close | Close reconciled delivery | REQUIRED |

### Sales Returns

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| RET-01 | GET | `/api/v1/sales-returns` | return.sales.read | Search customer return cases | - |
| RET-02 | POST | `/api/v1/sales-returns` | return.sales.create | Create request linked to invoice | REQUIRED |
| RET-03 | POST | `/api/v1/sales-returns/{returnId}/approve` | return.sales.approve | Approve commercial return conditions | REQUIRED |
| RET-04 | POST | `/api/v1/sales-returns/{returnId}/receive` | return.sales.receive | Record physical receipt to quarantine | REQUIRED |
| RET-05 | POST | `/api/v1/sales-returns/{returnId}/dispose` | return.sales.dispose | Move items by approved condition and disposition | REQUIRED |
| RET-06 | POST | `/api/v1/sales-returns/{returnId}/settlements` | return.sales.settle | Post refund, deposit, offset, or replacement | REQUIRED |
| RET-07 | POST | `/api/v1/sales-returns/{returnId}/close` | return.sales.close | Close after physical and financial reconciliation | REQUIRED |

### Daily Cash

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| CSH-01 | GET | `/api/v1/cash-sessions` | cash.session.read | Search cashier sessions | - |
| CSH-02 | POST | `/api/v1/cash-sessions` | cash.session.open | Open session for cashier and counter | REQUIRED |
| CSH-03 | GET | `/api/v1/cash-sessions/{sessionId}` | cash.session.read | Read movements, counts, variance, and handovers | - |
| CSH-04 | POST | `/api/v1/cash-sessions/{sessionId}/movements` | cash.movement.create | Record controlled manual cash in/out | REQUIRED |
| CSH-05 | POST | `/api/v1/cash-sessions/{sessionId}/counts` | cash.count.create | Record denomination or summarized count | REQUIRED |
| CSH-06 | POST | `/api/v1/cash-sessions/{sessionId}/close` | cash.session.close | Calculate variance and close or request approval | REQUIRED |
| CSH-07 | POST | `/api/v1/cash-sessions/{sessionId}/reopen` | cash.session.reopen | Approved reopen without changing source transactions | REQUIRED |
| CSH-08 | POST | `/api/v1/cash-handovers` | cash.handover.create | Create maker-receiver handover | REQUIRED |
| CSH-09 | POST | `/api/v1/cash-handovers/{handoverId}/receive` | cash.handover.receive | Acknowledge and post paired cash movements | REQUIRED |

### Approvals, Files, Audit, and Reports

| ID | Method | Path | Permission | Behavior | Idempotency |
|---|---|---|---|---|---|
| CTL-01 | GET | `/api/v1/approval-requests` | approval.request.read | Search requests assigned to or visible by user | - |
| CTL-02 | GET | `/api/v1/approval-requests/{approvalId}` | approval.request.read | Read policy snapshot, steps, subject, and history | - |
| CTL-03 | POST | `/api/v1/approval-requests/{approvalId}/actions` | approval.action.create | Approve, reject, return, or cancel current step | REQUIRED |
| CTL-04 | POST | `/api/v1/attachments/presign` | attachment.create | Issue short-lived upload instruction | - |
| CTL-05 | POST | `/api/v1/attachments/complete` | attachment.create | Verify object metadata and create attachment record | REQUIRED |
| CTL-06 | GET | `/api/v1/attachments/{attachmentId}/download` | attachment.read | Authorize and issue short-lived download URL | - |
| CTL-07 | GET | `/api/v1/audit-logs` | audit.read | Search redacted tamper-evident audit log | - |
| CTL-08 | GET | `/api/v1/reports/catalog` | report.read | List permitted report definitions | - |
| CTL-09 | POST | `/api/v1/report-jobs` | report.generate | Queue reproducible report with as-of timestamp | REQUIRED |
| CTL-10 | GET | `/api/v1/report-jobs/{jobId}` | report.read | Read job status and authorized output link | - |
| CTL-11 | GET | `/api/v1/events` | integration.event.read | Read authorized outbox event feed by cursor | - |
| CTL-12 | POST | `/api/v1/reconciliation-runs` | reconciliation.run | Start scoped ledger/cache/settlement reconciliation | REQUIRED |
| CTL-13 | GET | `/api/v1/reconciliation-runs/{runId}` | reconciliation.read | Read immutable reconciliation result | - |

## 7 Command Contracts

### CMD-01 Create sales order

**Endpoint:** `POST /sales-orders`

| Field | Type | Required | Rule |
|---|---|---|---|
| branch_id | uuid | yes | Must equal active branch context |
| counter_id | uuid | no | Required for POS |
| customer_id | uuid | no | Null means walk-in customer |
| fulfillment_type | enum | yes | PICKUP or DELIVERY |
| items[] | array | yes | At least one line |
| items[].sku_id | uuid | yes | Active and sales-enabled |
| items[].unit_id | uuid | yes | Allowed sales unit |
| items[].qty | decimal | yes | > 0 |
| items[].price_override | money | no | Approval if below policy |
| adjustments[] | array | no | Discount, tax, or fee |
| client_reference | string | no | Caller trace only |

**Validations**

- Resolve price list at order_at; server calculates all totals
- Reject unknown client-calculated grand total
- Walk-in customer cannot receive credit
- All referenced records must share company_id

**Atomic writes**

- sales_orders; sales_order_items; sales_order_adjustments; audit_logs; outbox_events

**Response:** 201 with DRAFT order, totals, version_no, and approval_requirements  
**Outbox event:** `sales.order.created`

### CMD-02 Confirm sales order

**Endpoint:** `POST /sales-orders/{orderId}/confirm`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Must match version_no |
| reservation_policy | enum | no | Defaults from company setting |
| note | string | no | Required by exception policy |

**Validations**

- State DRAFT or RETURNED
- Recalculate price, tax, credit exposure, and available stock
- Create approval request when threshold is exceeded
- Lock stock rows in deterministic SKU and location order

**Atomic writes**

- sales_orders; stock_reservations; approval_requests when needed; audit_logs; outbox_events

**Response:** 200 with CONFIRMED, PENDING_APPROVAL, or conflict details  
**Outbox event:** `sales.order.confirmed or approval.requested`

### CMD-03 Post sales pickup

**Endpoint:** `POST /sales-orders/{orderId}/post`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| payment_receipt_id | uuid | no | Required when payment is collected separately |
| posting_at | timestamptz | no | Server time unless privileged backdate |
| reason_code_id | uuid | no | Required for approved backdate |

**Validations**

- Order CONFIRMED or APPROVED
- PICKUP fulfillment only
- Payment/credit policy satisfied
- Reserved quantity remains sufficient

**Atomic writes**

- sales_invoices and items; inventory_postings and inventory_ledger; receivable_ledger when credit; cash_movements when cash; stock_balances cache; audit_logs; outbox_events

**Response:** 200 with POSTED order, invoice_id, posting_id, and balances  
**Outbox event:** `sales.order.posted and sales.invoice.posted`

### CMD-04 Post payment receipt

**Endpoint:** `POST /payment-receipts/{receiptId}/post`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| allocations[] | array | no | Invoice or deposit target |
| verification_reference | string | no | Required by payment method |

**Validations**

- Receipt VERIFIED or method permits direct post
- Line amounts sum to total_amount
- Allocation total <= payment amount
- Cash method requires open cash session

**Atomic writes**

- payment_receipts and allocations; receivable_ledger; customer_deposit_ledger; cash_movements; audit_logs; outbox_events

**Response:** 200 with POSTED receipt and remaining unallocated amount  
**Outbox event:** `payment.receipt.posted`

### CMD-05 Post stock adjustment

**Endpoint:** `POST /stock-adjustments/{adjustmentId}/post`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| approval_request_id | uuid | no | Required above threshold |
| posting_at | timestamptz | no | Controlled backdate |

**Validations**

- Adjustment APPROVED
- Reason code required
- No resulting negative stock unless configured
- Each qty_delta_base != 0

**Atomic writes**

- inventory_postings; inventory_ledger; stock_balances cache; stock_adjustments; audit_logs; outbox_events

**Response:** 200 with POSTED adjustment and inventory_posting_id  
**Outbox event:** `inventory.adjustment.posted`

### CMD-06 Dispatch stock transfer

**Endpoint:** `POST /stock-transfers/{transferId}/dispatch`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| items[] | array | yes | Actual shipped quantities |
| driver_id | uuid | no | Employee scope validated |
| dispatched_at | timestamptz | no | Server time by default |

**Validations**

- Transfer APPROVED or PICKING
- Shipped <= approved/requested policy
- Source available stock sufficient
- Destination differs from source

**Atomic writes**

- stock_transfers and items; inventory_postings; inventory_ledger source -> in_transit; stock_reservations; stock_balances; audit_logs; outbox_events

**Response:** 200 with SHIPPED/IN_TRANSIT transfer and posting_id  
**Outbox event:** `transfer.dispatched`

### CMD-07 Receive stock transfer

**Endpoint:** `POST /stock-transfers/{transferId}/receipts`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current transfer version |
| received_at | timestamptz | yes | Receipt business time |
| items[] | array | yes | Accepted, rejected, damaged, shortage, overage |
| reason_code_id | uuid | no | Mandatory for discrepancy |

**Validations**

- Transfer IN_TRANSIT or PARTIAL_RECEIVED
- Accepted + rejected reconciles received quantity
- Discrepancy policy may require approval
- Receiver has destination warehouse scope

**Atomic writes**

- transfer_receipts and items; inventory_postings; inventory_ledger in_transit -> destination/quarantine; stock_transfer_items; stock_balances; audit_logs; outbox_events

**Response:** 201 with receipt_id and transfer PARTIAL_RECEIVED or RECEIVED  
**Outbox event:** `transfer.received`

### CMD-08 Post goods receipt

**Endpoint:** `POST /goods-receipts/{receiptId}/post`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| received_at | timestamptz | yes | Business receipt time |
| approval_request_id | uuid | no | Required for non-PO or over-tolerance |

**Validations**

- PO approved or non-PO explicitly approved
- Accepted + rejected = received
- Over receipt obeys tolerance
- Batch/expiry required when SKU policy says so

**Atomic writes**

- goods_receipts and items; purchase_order_items receipt cache; inventory_postings; inventory_ledger; stock_balances; audit_logs; outbox_events

**Response:** 200 with POSTED receipt, posting_id, and PO progress  
**Outbox event:** `purchase.goods_receipt.posted`

### CMD-09 Post supplier invoice

**Endpoint:** `POST /supplier-invoices/{invoiceId}/post`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| approval_request_id | uuid | no | Required for match variance |
| posting_at | timestamptz | no | Server time by default |

**Validations**

- Supplier invoice unique per supplier
- 3-way match completed
- Variance within tolerance or approved
- Invoice does not modify stock

**Atomic writes**

- supplier_invoices and items; payable_ledger; audit_logs; outbox_events

**Response:** 200 with POSTED invoice and payable balance  
**Outbox event:** `supplier.invoice.posted`

### CMD-10 Complete delivery

**Endpoint:** `POST /delivery-orders/{deliveryId}/complete`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| attempt_id | uuid | yes | Open delivery attempt |
| items[] | array | yes | Delivered and returned quantities |
| pod | object | yes | Recipient and configured evidence |
| cod | object | no | Collected amount and handover reference |

**Validations**

- Delivery OUT_FOR_DELIVERY or PARTIAL_DELIVERED
- POD meets company policy
- Delivered cannot exceed dispatched
- COD amount reconciles expected collection

**Atomic writes**

- delivery_attempts; proof_of_delivery; delivery_order_items; inventory_postings in_transit -> external/return; sales invoice/receivable as applicable; cash handover link; audit_logs; outbox_events

**Response:** 200 with DELIVERED or PARTIAL_DELIVERED and POD id  
**Outbox event:** `delivery.completed`

### CMD-11 Receive sales return

**Endpoint:** `POST /sales-returns/{returnId}/receive`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| received_at | timestamptz | yes | Physical receipt time |
| items[] | array | yes | Received qty and condition |
| warehouse_id | uuid | yes | Destination receiving warehouse |

**Validations**

- Return APPROVED
- Received <= approved returnable quantity
- Physical stock enters quarantine first
- No refund is implied by receipt

**Atomic writes**

- sales_return_items; inventory_postings; inventory_ledger external -> quarantine; stock_balances; audit_logs; outbox_events

**Response:** 200 with RECEIVED/PARTIAL_RECEIVED and inventory posting id  
**Outbox event:** `sales.return.received`

### CMD-12 Settle sales return

**Endpoint:** `POST /sales-returns/{returnId}/settlements`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| settlement_type | enum | yes | REFUND, DEPOSIT, RECEIVABLE_OFFSET, REPLACEMENT |
| amount | money | yes | > 0 and <= approved return value |
| payment_method_id | uuid | no | Required for refund |

**Validations**

- Return received or disposition approved
- Settlement total cannot exceed approved value
- Cash refund requires open session and permission
- Replacement creates a new sales order

**Atomic writes**

- return_settlements; payment_receipts or customer_deposit_ledger or receivable_ledger; replacement sales_order when selected; cash_movements when cash; audit_logs; outbox_events

**Response:** 201 with settlement id and remaining settlement balance  
**Outbox event:** `sales.return.settled`

### CMD-13 Close cash session

**Endpoint:** `POST /cash-sessions/{sessionId}/close`

| Field | Type | Required | Rule |
|---|---|---|---|
| expected_version | integer | yes | Current version |
| count | object | yes | Denominations or total |
| reason_code_id | uuid | no | Required for variance |
| note | string | no | Required by reason policy |

**Validations**

- Session OPEN or CLOSING
- All cash movements posted
- Expected amount derived from immutable movements
- Variance above tolerance requests approval

**Atomic writes**

- cash_counts; cash_variances; cash_sessions; approval_requests when needed; audit_logs; outbox_events

**Response:** 200 with CLOSED or PENDING_APPROVAL, expected, actual, and variance  
**Outbox event:** `cash.session.closed or approval.requested`

### CMD-14 Act on approval

**Endpoint:** `POST /approval-requests/{approvalId}/actions`

| Field | Type | Required | Rule |
|---|---|---|---|
| action | enum | yes | APPROVE, REJECT, RETURN, CANCEL |
| comment | string | conditional | Required for reject/return |
| expected_version | integer | yes | Current approval version |

**Validations**

- Actor matches current approval step role and scope
- Maker cannot self-approve unless policy snapshot allows
- Completed or expired request is immutable
- Decision and subject transition are one transaction

**Atomic writes**

- approval_actions; approval_requests; subject document status; audit_logs; outbox_events

**Response:** 201 with action and updated approval/subject states  
**Outbox event:** `approval.action.recorded`

## 8 State Transition Action Matrix

| Resource | From | Action | To | Permission |
|---|---|---|---|---|
| sales_orders | DRAFT | confirm | CONFIRMED or PENDING_APPROVAL | sales.order.confirm |
| sales_orders | CONFIRMED/APPROVED | post | POSTED | sales.order.post |
| sales_orders | DRAFT/CONFIRMED/APPROVED | cancel | CANCELLED | sales.order.cancel |
| sales_orders | POSTED | void | VOID | sales.order.void |
| payment_receipts | DRAFT/PENDING_VERIFICATION | verify | VERIFIED | payment.receipt.verify |
| payment_receipts | VERIFIED | post | POSTED | payment.receipt.post |
| payment_receipts | POSTED | reverse | REVERSED | payment.receipt.reverse |
| stock_opnames | DRAFT | start/count | COUNTING | inventory.opname.count |
| stock_opnames | COUNTING | review | REVIEW/PENDING_APPROVAL | inventory.opname.review |
| stock_opnames | APPROVED | post | POSTED | inventory.opname.post |
| stock_transfers | DRAFT | request | REQUESTED | transfer.request |
| stock_transfers | REQUESTED | approve | APPROVED | transfer.approve |
| stock_transfers | APPROVED/PICKING | dispatch | IN_TRANSIT | transfer.dispatch |
| stock_transfers | IN_TRANSIT/PARTIAL_RECEIVED | receive | PARTIAL_RECEIVED/RECEIVED | transfer.receive |
| stock_transfers | RECEIVED | complete | COMPLETED | transfer.complete |
| goods_receipts | DRAFT/PENDING_APPROVAL | post | POSTED | purchase.receipt.post |
| delivery_orders | WAITING/PREPARING | ready | READY | delivery.prepare |
| delivery_orders | READY | dispatch | OUT_FOR_DELIVERY | delivery.dispatch |
| delivery_orders | OUT_FOR_DELIVERY/PARTIAL_DELIVERED | complete | PARTIAL_DELIVERED/DELIVERED | delivery.complete |
| sales_returns | DRAFT/REQUESTED | approve | APPROVED | return.sales.approve |
| sales_returns | APPROVED | receive | PARTIAL_RECEIVED/RECEIVED | return.sales.receive |
| sales_returns | RECEIVED | settle | SETTLED | return.sales.settle |
| cash_sessions | OPEN/CLOSING | close | PENDING_APPROVAL/CLOSED | cash.session.close |
| approval_requests | PENDING/IN_REVIEW | act | APPROVED/REJECTED/RETURNED/CANCELLED | approval.action.create |

The server rejects any state mutation through generic PATCH. Status can change only through the command listed in this matrix or through an approval action that atomically transitions the subject.

## 9 Idempotency, Concurrency, and Retry

- Required commands store company_id, operation scope, key, request hash, response code, response body, resource identifier, and expiry in `idempotency_keys`.
- The same key and identical request returns the original response. The same key with a different hash returns `IDEMPOTENCY_CONFLICT`.
- A network timeout after command submission is retried with the same key. The client must not invent a new key until the original result is known.
- `ETag` is derived from resource id and version_no. `If-Match` or `expected_version` prevents lost updates.
- Database locks are acquired in deterministic company, location, SKU order for stock reservation, consumption, transfer, and cash close.
- Deadlock or serialization failure is retried by the service within a bounded policy, without changing the external idempotency result.
- GET, HEAD, and OPTIONS may be retried. POST is retried only with a stable idempotency key. PATCH/PUT is retried only after version reconciliation.

## 10 Error Contract

```json
{"error":{"code":"INSUFFICIENT_STOCK","message":"Available stock is insufficient","field_errors":[{"field":"items[0].qty","code":"EXCEEDS_AVAILABLE","message":"Requested 10, available 7"}],"rule_code":"INV-NEG-001","retryable":false,"context":{"sku_id":"uuid","stock_location_id":"uuid","available_qty":"7.0000"}},"meta":{"request_id":"uuid","server_time":"2026-09-11T10:00:00Z"}}
```

| Code | HTTP | Meaning | Caller Action |
|---|---|---|---|
| AUTHENTICATION_REQUIRED | 401 | Missing, expired, or invalid access token | Refresh or login |
| TOKEN_REUSE_DETECTED | 401 | Refresh token family compromised | Revoke family and login |
| FORBIDDEN | 403 | Permission is missing | Do not retry unchanged |
| SCOPE_FORBIDDEN | 403 | Resource is outside effective company/branch/warehouse scope | Select allowed context |
| RESOURCE_NOT_FOUND | 404 | Resource absent or hidden by scope | Verify identifier |
| STATE_CONFLICT | 409 | Action is not allowed from current state | Reload resource |
| VERSION_CONFLICT | 409 | If-Match or expected_version is stale | Reload and reconcile |
| IDEMPOTENCY_CONFLICT | 409 | Same key was used with a different request hash | Use a new key |
| DUPLICATE_BUSINESS_KEY | 409 | Unique business key already exists | Use returned conflict field |
| INSUFFICIENT_STOCK | 409 | Available stock cannot satisfy action | Reduce quantity or approved override |
| CREDIT_LIMIT_EXCEEDED | 409 | Exposure exceeds current credit policy | Request approval or change payment |
| APPROVAL_REQUIRED | 409 | Action generated or requires approval | Follow approval reference |
| VALIDATION_FAILED | 422 | One or more input rules failed | Correct field errors |
| BUSINESS_RULE_VIOLATION | 422 | Cross-record rule failed | Use rule_code and context |
| RATE_LIMITED | 429 | Caller exceeded configured limit | Honor Retry-After |
| DEPENDENCY_UNAVAILABLE | 503 | Bank, storage, or identity dependency unavailable | Retry safe request |
| INTERNAL_ERROR | 500 | Unexpected failure with request_id | Escalate with request_id |

Validation errors may reveal allowed values and field rules but never hidden records, costs, other-company identifiers, credentials, tokens, personal identity numbers, or internal stack traces.

## 11 Event and Integration Contract

Every event is written to `outbox_events` in the same database transaction as the source mutation. Delivery is at least once. Consumers deduplicate by event `id`, process by `aggregate_id` order, and tolerate new additive fields.

```json
{"id":"uuid","event_type":"sales.order.posted","event_version":1,"occurred_at":"2026-09-11T10:00:00Z","company_id":"uuid","aggregate_type":"sales_order","aggregate_id":"uuid","correlation_id":"uuid","causation_id":"uuid-or-null","payload":{"document_no":"SO-...","status":"POSTED"}}
```

| Event Type | Aggregate | Trigger |
|---|---|---|
| sales.order.created | sales_order | DRAFT created |
| sales.order.confirmed | sales_order | Commercial validation passed |
| sales.order.posted | sales_order | Order and invoice posted |
| sales.invoice.posted | sales_invoice | Receivable created or paid sale finalized |
| payment.receipt.verified | payment_receipt | External evidence verified |
| payment.receipt.posted | payment_receipt | Payment and allocations posted |
| payment.receipt.reversed | payment_receipt | Compensating entries posted |
| inventory.reservation.created | stock_reservation | Stock reserved |
| inventory.posting.created | inventory_posting | Immutable movement group posted |
| inventory.adjustment.posted | stock_adjustment | Approved correction posted |
| transfer.requested | stock_transfer | Transfer submitted |
| transfer.dispatched | stock_transfer | Stock moved to in-transit |
| transfer.received | stock_transfer | Destination receipt recorded |
| purchase.order.approved | purchase_order | Commercial snapshot locked |
| purchase.goods_receipt.posted | goods_receipt | Supplier stock received |
| supplier.invoice.posted | supplier_invoice | Payable created |
| supplier.payment.posted | supplier_payment | Payable payment posted |
| delivery.assigned | delivery_order | Driver assignment active |
| delivery.dispatched | delivery_order | Stock moved to in-transit |
| delivery.completed | delivery_order | POD and delivered quantity confirmed |
| sales.return.received | sales_return | Physical goods received to quarantine |
| sales.return.settled | sales_return | Financial settlement posted |
| cash.session.opened | cash_session | Cashier session opened |
| cash.session.closed | cash_session | Count and variance finalized |
| cash.handover.received | cash_handover | Paired movements posted |
| approval.requested | approval_request | Sensitive action awaits approval |
| approval.action.recorded | approval_request | Append-only decision recorded |
| report.completed | report_job | Authorized report output ready |
| reconciliation.completed | reconciliation_run | Immutable reconciliation result ready |

External callbacks from banks or payment gateways use a provider-specific adapter, signature verification, replay protection, provider event identifier, and idempotency key. Provider payloads are retained only according to classification and retention policy; secrets never enter `company_settings`.

## 12 Attachments and Exports

1. Client requests `POST /attachments/presign` with purpose, MIME type, size, and parent resource intent.
2. Server authorizes scope and returns a short-lived object-storage upload instruction.
3. Client uploads directly to object storage.
4. Client calls `POST /attachments/complete`; server verifies size, MIME, hash, malware status, and object key before inserting `attachments`.
5. Downloads require `attachment.read` plus access to the owning resource and return a short-lived signed URL.
6. Report/export files are generated by `report_jobs`, stored as attachments, redacted by role, and reproducible using parameters_json and as_of_at.

## 13 Security, Privacy, and Audit

- TLS is mandatory. Access tokens are short-lived; refresh tokens rotate and are revoked as a family on reuse.
- Passwords use an approved adaptive hash. Gateway secrets and signing keys use a secret manager.
- Identity number fields are encrypted and omitted from generic list, log, audit diff, and export responses.
- Audit captures actor, actor type, action, entity, request_id, time, branch, reason, and redacted before/after values.
- Sensitive reads and all writes are auditable. Audit insertion failure rolls back sensitive writes.
- File authorization follows the parent record. Object keys are never treated as proof of access.
- CORS, IP restrictions, device binding, and step-up authentication are environment policies, not client-provided flags.
- API logs use request_id and structured metadata; bodies are sampled only after redaction and never for secrets or identity numbers.

## 14 Performance and Availability Contract

- P95 target: master/list read <= 500 ms, detail read <= 400 ms, ordinary command <= 1.5 s excluding external dependencies.
- Long-running reports, reconciliation, imports, and exports return `202 Accepted` with a job resource.
- Health endpoints expose liveness and readiness without business data. Readiness fails when required database access is unavailable.
- Strong consistency is required for command responses, stock availability after post, payment allocation, approval decision, and cash close.
- Reporting views may be eventually refreshed; response includes `data_as_of` and `freshness_status`.
- Limits are configurable but response always returns standard `429` and `Retry-After`.

## 15 API Configuration Values to Confirm

| ID | Parameter | Baseline | Owner |
|---|---|---|---|
| API-CFG-01 | Access token lifetime | 15 minutes default | Identity and IT |
| API-CFG-02 | Refresh token lifetime | 30 days default; rotating family | Identity and IT |
| API-CFG-03 | Interactive rate limit | 300 requests/user/minute default | IT |
| API-CFG-04 | POS burst limit | 120 commands/counter/minute default | Operations and IT |
| API-CFG-05 | Idempotency retention | At least 7 days; aligned with business retry window | IT and Finance |
| API-CFG-06 | Maximum synchronous page size | 100; default 25 | Product and IT |
| API-CFG-07 | Maximum bulk master rows | 500 per request default | Master Data and IT |
| API-CFG-08 | Report synchronous threshold | Always async for file export | Reporting and IT |
| API-CFG-09 | Attachment size and MIME allowlist | Per classification and document type | IT and Legal |
| API-CFG-10 | Signed download lifetime | 5 minutes default | IT |
| API-CFG-11 | Webhook/event consumer retention | Aligned with outbox retention | Integration and IT |
| API-CFG-12 | Backdate privilege window | Per module and role | Owner and Finance |
| API-CFG-13 | Client timeout and retry | 10s read; 30s command; retry only safe/idempotent | IT |
| API-CFG-14 | Deprecation notice period | At least 90 days for non-security changes | Product and IT |

These values do not change resource names, permissions, transaction boundaries, or error semantics. They are effective-dated configuration and must be finalized before production rollout.

## 16 OpenAPI and Client Generation Rules

- OpenAPI 3.1 is generated from this lock; operationId uses the endpoint ID plus stable action name.
- Every schema sets required fields, formats, decimal strings, enum values, examples, permission notes, idempotency, and error references.
- Generated clients must preserve unknown response fields and must not generate client-side business totals as authoritative values.
- Breaking changes require `/api/v2`. Additive optional fields, enum additions marked extensible, and new endpoints may remain in v1.
- Deprecation uses response headers, changelog entry, replacement route, and configured notice period.

## 17 API Acceptance Gate

| ID | Locked Criterion | Evidence |
|---|---|---|
| API-AC-01 | All business routes enforce company boundary and effective scope | Automated cross-tenant negative tests pass |
| API-AC-02 | All 116 locked explicit endpoints plus master CRUD pattern are present | OpenAPI route inventory matches this document |
| API-AC-03 | Every mutating command declares permission and idempotency | Contract lint has zero missing declarations |
| API-AC-04 | All state changes use command endpoints | Generic PATCH cannot modify status |
| API-AC-05 | Posting commands are atomic across document, ledger, cache, audit, and outbox | Injected failure rolls back every write |
| API-AC-06 | Duplicate idempotent request returns the original result | Replay tests pass with identical and conflicting payloads |
| API-AC-07 | Stale update is rejected | If-Match/version conflict tests pass |
| API-AC-08 | Maker-checker and approval scope are enforced | Self-approval and wrong-scope tests fail as expected |
| API-AC-09 | Error responses use stable code and request_id without leaks | Security and snapshot tests pass |
| API-AC-10 | Event creation is transactionally consistent | Outbox row exists exactly once per committed source event |
| API-AC-11 | Attachments require parent authorization and hash verification | Unauthorized and tampered uploads fail |
| API-AC-12 | Reports are scope-filtered and reproducible | Parameters and data_as_of are retained |
| API-AC-13 | Sensitive data is encrypted/redacted | Logs, audit payloads, list views, and exports pass privacy tests |
| API-AC-14 | OpenAPI 3.1 validates and generated client smoke tests pass | No unresolved schema or operationId errors |
| API-AC-15 | Performance targets are measured on pilot data volume | P95 and failure-rate evidence approved |
| API-AC-16 | Reversal preserves original document and ledger history | Financial and inventory reconciliation remains balanced |

## 18 Lock API Gate and Handoff

API v0.1 is locked when resource names, methods, paths, permissions, scope rules, command request contracts, state transitions, atomic write sets, idempotency, concurrency, errors, events, security, and acceptance criteria are approved. Later changes require impact analysis for database, API clients, migration, reports, reconciliation, security, and rollback.

The next roadmap stage is Wireframe. Each screen action must map to one locked endpoint, show allowed states and errors, carry the selected operational context, and never simulate a business transition that the API does not support.
