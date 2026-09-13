# Wireframe v0.1

## TB Putra SR Unified Retail and Distribution System

**Status:** WIREFRAME LOCKED v0.1  
**Basis:** Lock API v0.1, Lock Database v0.1, Business Rules v0.1, approved workflows  
**Fidelity:** Low-to-mid fidelity functional wireframe  
**Platforms:** Desktop web, POS desktop/tablet, driver mobile web  
**Next stage:** Acceptance Criteria  

This document locks information architecture, screen inventory, layout zones, role visibility, state behavior, responsive behavior, and screen-to-API mapping. Brand colors, final typography, illustration, micro-animation, and production UI styling remain outside this lock.

## 1 Wireframe Lock Decisions

| Decision | Locked Result | Status |
|---|---|---|
| Application shell | One authenticated shell with persistent context | LOCKED |
| Navigation | Role-filtered module navigation; direct URL still re-authorized | LOCKED |
| Transactional context | Company and branch always visible; warehouse/counter when relevant | LOCKED |
| Primary action | One dominant state transition per screen | LOCKED |
| State mutation | Only command actions from Lock API; never generic status edit | LOCKED |
| Totals and balances | Server-authoritative; client shows calculation preview only | LOCKED |
| Responsive | Desktop core, POS minimum 1024x768, driver minimum 360x640 | LOCKED |
| Accessibility | Keyboard, labels, focus, target size, status text, error announcement | LOCKED |
| Theme and brand styling | Light/dark and visual tokens finalized in UI design | CONFIG |
| Native mobile application | Responsive driver web in v0.1 | OUT OF SCOPE |

## 2 Responsive Device Matrix

| Mode | Viewport | Behavior |
|---|---|---|
| Wide desktop | >= 1440 px | Expanded sidebar, 12-column grid, split panes, sticky summary/action |
| Desktop | 1024-1439 px | Collapsible sidebar, 12-column grid, reduced secondary columns |
| Tablet | 768-1023 px | Drawer navigation, 8-column grid, stacked detail side panels |
| Mobile | 360-767 px | Bottom/overlay navigation, single column, cards replace wide tables |
| POS minimum | 1024 x 768 | Two-pane product/cart; keyboard and barcode optimized |
| Driver minimum | 360 x 640 | One-handed actions, camera/GPS affordance, offline draft indicator |

## 3 Information Architecture

| Navigation Group | Destinations | Visible To |
|---|---|---|
| Home | Dashboard, Notifications, My Profile | All users |
| Sales | POS, Sales Orders, Payments, Receivables | Cashier, Sales, Finance |
| Inventory | Stock, Reservations, Opname, Adjustments, Transfers | Warehouse, Supervisor |
| Purchasing | Requests, Purchase Orders, Goods Receipts, Supplier Returns | Purchasing, Warehouse |
| Delivery | Planning Board, Delivery Detail, Driver Tasks | Logistics, Driver |
| Returns | Sales Returns, Inspection, Settlement | Service, Warehouse, Finance |
| Daily Cash | Sessions, Counts, Variances, Handovers | Cashier, Supervisor, Finance |
| Approvals | Inbox, Request Detail, History | Approver roles |
| Master Data | Products, Customers, Suppliers, Pricing, Reference | Master Data, Owner |
| Reports | Catalog, Jobs, Downloads | Owner, Finance, Managers |
| Administration | Organization, Access, Policies, Audit, Integration | Admin, Owner, Auditor |

### Global App Shell

- Top bar: current context, global search where permitted, notifications, help, profile.
- Left navigation: role-filtered modules, collapsible, active route, unread task badge.
- Content header: breadcrumb, title, document number, canonical status, freshness, primary action.
- Sticky action area: reason, confirmation summary, secondary actions, one primary command.
- Footer metadata: request ID, last sync time, data freshness, version conflict indicator.

## 4 Role-based Home and Navigation

| Role | Default Navigation | Dashboard Priority |
|---|---|---|
| Cashier | POS, receipts, current cash session | Open POS, receive payment, close session |
| Sales | Dashboard, Sales, customers, receivables read | Create order, delivery setup, customer follow-up |
| Warehouse | Inventory, transfer, receipt, delivery preparation, return inspection | Count, pick, dispatch, receive |
| Purchasing | Requests, PO, supplier, receipt progress, supplier invoice | Create PO, resolve procurement exception |
| Logistics | Delivery board, assignments, attempts, POD | Assign, ready, dispatch, reconcile |
| Driver | Assigned mobile delivery tasks only | Start route, attempt, POD/COD, return |
| Finance | Payments, receivables, payables, daily cash, reporting | Verify/post, allocate, reconcile |
| Supervisor | Operational queues and approval actions within scope | Approve, override, resolve variance |
| Owner | Cross-module dashboard, approval, reports, configuration | Monitor and approve |
| Admin/Auditor | Organization, identity, policy, audit, reconciliation | Manage access or inspect controls |

## 5 Reusable Component Contract

| Component | Content | Usage Rule |
|---|---|---|
| App shell | Top bar, context switcher, notification, profile, collapsible navigation | All authenticated screens |
| Context chip | Company / branch / warehouse / counter | Always visible on transactional screens |
| Status badge | Canonical state only | Never infer color without text label |
| Action bar | Primary state transition plus secondary actions | Sticky on long detail/form screens |
| Data table | Filter, sort, columns, bulk select, pagination | No hidden horizontal action on mobile |
| Summary cards | Authoritative totals and freshness | Server-derived values only |
| Timeline | State, actor, time, reason, request ID | Transfers, delivery, return, approval |
| Line editor | SKU/unit/qty/price/stock validation | Sales, transfer, purchasing, returns |
| Approval banner | Policy, threshold, current step, SLA | Visible above action area |
| Evidence uploader | Purpose, progress, hash status, retry | Payment, delivery, return, adjustment |
| Conflict dialog | Version mismatch with reload/compare | All optimistic updates |
| Result receipt | Document number, posting ID, print/share | After successful posting |

## 6 Complete Screen Inventory

### Authentication and Home

| Screen ID | Screen | Route | Primary Roles |
|---|---|---|---|
| AUTH-01 | Login | /login | Public |
| AUTH-02 | MFA Challenge | /mfa | Authenticated challenge |
| CTX-01 | Context Selector | /select-context | Authenticated |
| HOME-01 | Role Dashboard | / | All users |
| HOME-02 | Notifications | /notifications | All users |
| HOME-03 | My Profile | /profile | All users |

### Sales and Payments

| Screen ID | Screen | Route | Primary Roles |
|---|---|---|---|
| POS-01 | POS Checkout | /pos | Cashier/Sales |
| POS-02 | Payment Modal | /pos#payment | Cashier |
| POS-03 | Delivery Setup | /pos#delivery | Cashier/Sales |
| SAL-01 | Sales Order List | /sales/orders | Sales |
| SAL-02 | Sales Order Detail | /sales/orders/{id} | Sales/Supervisor |
| PAY-01 | Payment Receipt | /payments/receipts/{id} | Cashier/Finance |
| PAY-02 | Receipt List | /payments/receipts | Finance |
| REC-01 | Receivable Aging | /finance/receivables | Finance/Owner |
| REC-02 | Customer Ledger | /finance/receivables/customers/{id} | Finance |

### Inventory and Transfer

| Screen ID | Screen | Route | Primary Roles |
|---|---|---|---|
| INV-01 | Stock Balance and Ledger | /inventory/stock | Warehouse/Sales |
| INV-02 | Stock Opname Count | /inventory/opnames/{id} | Warehouse |
| INV-03 | Stock Adjustment | /inventory/adjustments/{id} | Warehouse/Supervisor |
| INV-04 | Reservation Monitor | /inventory/reservations | Warehouse/Sales |
| TRF-01 | Transfer Detail | /inventory/transfers/{id} | Warehouse |
| TRF-02 | Transfer List | /inventory/transfers | Warehouse |
| TRF-03 | Transfer Receive | /inventory/transfers/{id}/receive | Destination Warehouse |

### Purchasing and Payables

| Screen ID | Screen | Route | Primary Roles |
|---|---|---|---|
| PREQ-01 | Purchase Request | /purchasing/requests/{id} | Requester/Purchasing |
| PUR-01 | Purchase Order Detail | /purchasing/orders/{id} | Purchasing/Owner |
| PUR-02 | Goods Receipt | /purchasing/goods-receipts/{id} | Warehouse/Purchasing |
| PUR-03 | Supplier Return | /purchasing/returns/{id} | Purchasing/Warehouse |
| PAYB-01 | Supplier Invoice | /finance/payables/{id} | Finance/Purchasing |
| PAYB-02 | Payable Aging | /finance/payables | Finance |
| PAYB-03 | Supplier Payment | /finance/supplier-payments/{id} | Finance |

### Delivery, Returns, and Cash

| Screen ID | Screen | Route | Primary Roles |
|---|---|---|---|
| DLV-01 | Delivery Planning Board | /delivery | Logistics/Warehouse |
| DLV-02 | Driver Delivery Task | /m/deliveries/{id} | Driver |
| DLV-03 | Delivery Detail | /delivery/{id} | Logistics |
| RET-01 | Sales Return Case | /returns/sales/{id} | Service/Warehouse/Finance |
| RET-02 | Return Inspection | /returns/sales/{id}/inspection | Warehouse |
| CSH-01 | Cash Session | /cash/sessions/{id} | Cashier/Supervisor |
| CSH-02 | Cash Handover | /cash/handovers/{id} | Cashier/Supervisor |

### Master, Administration, and Control

| Screen ID | Screen | Route | Primary Roles |
|---|---|---|---|
| APR-01 | Approval Inbox and Detail | /approvals | Approver |
| MST-01 | Product SKU Unit | /master/products/{id} | Master Data |
| MST-02 | Customer Profile | /master/customers/{id} | Sales/Finance/Master Data |
| MST-03 | Supplier Profile | /master/suppliers/{id} | Purchasing/Master Data |
| MST-04 | Pricing and Tax | /master/pricing | Owner/Finance |
| MST-05 | Reference Data | /master/reference | Master Data |
| ADM-01 | Users Roles Permissions Scopes | /admin/access | Admin/Owner |
| ADM-02 | Branches Warehouses Counters | /admin/organization | Admin/Owner |
| ADM-03 | Policies Sequences Reasons | /admin/policies | Admin/Owner |
| RPT-01 | Report Center | /reports | Owner/Managers |
| AUD-01 | Audit and Reconciliation | /admin/audit | Auditor/Owner/IT |

## 7 Detailed Wireframes and API Mapping

### AUTH-01 - Login

**Module:** Authentication  
**Route:** `/login`  
**Roles:** All users  
**Purpose:** Authenticate user and establish secure session  

```text
+--------------------------------------------------------------------+
| AUTH-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Form sections / line editor / validation / evidence |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /auth/login`

**Primary actions:** Login; Show/hide password; Forgot password adapter  
**Required states:** Idle; Submitting; Invalid credentials; MFA required; Locked account  
**Interaction note:** Company context is selected after authentication.

### CTX-01 - Operational Context Selector

**Module:** Context  
**Route:** `/select-context`  
**Roles:** Authenticated users  
**Purpose:** Select allowed company, branch, warehouse, and counter  

```text
+--------------------------------------------------------------------+
| CTX-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Form sections / line editor / validation / evidence |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /me/contexts`
- `POST /me/context`

**Primary actions:** Select context; Continue; Switch account  
**Required states:** Loading; Single context auto-select; No allowed context; Validation error  
**Interaction note:** Selection narrows scope and never grants access.

### HOME-01 - Role Dashboard

**Module:** Home  
**Route:** `/`  
**Roles:** All operational roles  
**Purpose:** Show role-specific KPIs, tasks, alerts, and shortcuts  

```text
+--------------------------------------------------------------------+
| HOME-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | KPI cards / charts / alerts / role task queue       |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /me`
- `GET /approval-requests`
- `GET /stock-balances`
- `GET /reports/catalog`

**Primary actions:** Open task; Use quick action; Switch context; Refresh  
**Required states:** Loading cards; Partial data; No tasks; Stale reporting data  
**Interaction note:** Widget visibility follows permission and context.

### POS-01 - POS Checkout

**Module:** Sales  
**Route:** `/pos`  
**Roles:** Cashier, Sales  
**Purpose:** Fast product selection, cart calculation, customer, fulfillment, and payment  

```text
+--------------------------------------------------------------------+
| POS-01  Company / Branch / Counter     Search     User         |
+----------+---------------------------------------+-----------------+
| Category | Scan / search product                 | Cart            |
|          | [SKU] [SKU] [SKU] [SKU]              | Customer        |
|          | [SKU] [SKU] [SKU] [SKU]              | Items / qty     |
|          |                                       | Discount / tax  |
|          |                                       | Total           |
+----------+---------------------------------------+-----------------+
| Status / validation                  [Hold] [Pay / Post]            |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /skus`
- `GET /customers`
- `POST /sales-orders`
- `POST /sales-orders/{id}/confirm`
- `POST /payment-receipts`
- `POST /sales-orders/{id}/post`

**Primary actions:** Scan/search; Add item; Edit quantity; Select customer; Choose pickup/delivery; Hold; Pay; Print  
**Required states:** Empty cart; Draft; Price approval required; Insufficient stock; Payment pending; Posted  
**Interaction note:** Keyboard and barcode-first workflow; server totals are authoritative.

### SAL-01 - Sales Order List

**Module:** Sales  
**Route:** `/sales/orders`  
**Roles:** Sales, Cashier, Supervisor  
**Purpose:** Search and manage orders within effective scope  

```text
+--------------------------------------------------------------------+
| SAL-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /sales-orders`
- `POST /sales-orders`

**Primary actions:** Create; Filter; Open; Export via report; Resume draft  
**Required states:** Loading; Empty; Filtered empty; Offline read unavailable; Error  
**Interaction note:** Saved filters are user preference only.

### SAL-02 - Sales Order Detail

**Module:** Sales  
**Route:** `/sales/orders/{orderId}`  
**Roles:** Sales, Cashier, Supervisor  
**Purpose:** Review commercial snapshot, items, payment, delivery, approval, and history  

```text
+--------------------------------------------------------------------+
| SAL-02  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /sales-orders/{id}`
- `PATCH /sales-orders/{id}`
- `POST /sales-orders/{id}/confirm`
- `POST /sales-orders/{id}/post`
- `POST /sales-orders/{id}/cancel`
- `POST /sales-orders/{id}/void`

**Primary actions:** Edit draft; Confirm; Submit approval; Post; Cancel; Void; Print  
**Required states:** Draft; Pending approval; Confirmed; Posted; Cancelled; Void; Version conflict  
**Interaction note:** Action bar is state and permission aware.

### PAY-01 - Payment Receipt

**Module:** Payments  
**Route:** `/payments/receipts/{receiptId}`  
**Roles:** Cashier, Finance  
**Purpose:** Capture mixed tender, evidence, allocation, verification, and posting  

```text
+--------------------------------------------------------------------+
| PAY-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /payment-receipts`
- `GET /payment-receipts/{id}`
- `POST /payment-receipts/{id}/verify`
- `POST /payment-receipts/{id}/allocate`
- `POST /payment-receipts/{id}/post`
- `POST /payment-receipts/{id}/reverse`

**Primary actions:** Add tender; Upload evidence; Allocate; Verify; Post; Reverse  
**Required states:** Draft; Pending verification; Verified; Posted; Failed; Reversed  
**Interaction note:** Cash tender requires open cash session.

### REC-01 - Receivable Aging

**Module:** Finance  
**Route:** `/finance/receivables`  
**Roles:** Finance, Owner  
**Purpose:** Monitor customer balances, aging, limits, and payment allocation  

```text
+--------------------------------------------------------------------+
| REC-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /receivables`
- `GET /customers/{id}/receivable-ledger`
- `GET /customers/{id}/deposits`

**Primary actions:** Filter aging; Open customer; Receive payment; Export  
**Required states:** Current; Overdue; Credit hold; No receivable; Stale report  
**Interaction note:** Balance comes from receivable ledger, not invoice cache.

### INV-01 - Stock Balance and Ledger

**Module:** Inventory  
**Route:** `/inventory/stock`  
**Roles:** Warehouse, Sales, Owner  
**Purpose:** View on-hand, reserved, available, in-transit, and movement trace  

```text
+--------------------------------------------------------------------+
| INV-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /stock-balances`
- `GET /inventory-ledger`
- `GET /stock-reservations`

**Primary actions:** Filter location; Open SKU; View ledger; Create adjustment; Start opname  
**Required states:** Loading; Low stock; Zero stock; Negative exception; Reconciliation mismatch  
**Interaction note:** Available stock is on-hand minus active reservations.

### INV-02 - Stock Opname Count

**Module:** Inventory  
**Route:** `/inventory/opnames/{opnameId}`  
**Roles:** Warehouse, Supervisor  
**Purpose:** Run count, variance review, approval, and posting  

```text
+--------------------------------------------------------------------+
| INV-02  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Form sections / line editor / validation / evidence |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /stock-opnames`
- `PUT /stock-opnames/{id}/counts`
- `POST /stock-opnames/{id}/review`
- `POST /stock-opnames/{id}/post`

**Primary actions:** Start; Scan SKU; Save count; Review variance; Submit approval; Post  
**Required states:** Draft; Counting; Review; Pending approval; Approved; Posted  
**Interaction note:** Movement freeze indicator remains visible at all times.

### INV-03 - Stock Adjustment

**Module:** Inventory  
**Route:** `/inventory/adjustments/{adjustmentId}`  
**Roles:** Warehouse, Supervisor  
**Purpose:** Create controlled correction with reason and approval  

```text
+--------------------------------------------------------------------+
| INV-03  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /stock-adjustments`
- `POST /stock-adjustments/{id}/post`

**Primary actions:** Add item; Select reason; Attach evidence; Submit; Post  
**Required states:** Draft; Pending approval; Approved; Posted; Rejected  
**Interaction note:** Quantity delta cannot be zero; negative result follows policy.

### TRF-01 - Stock Transfer Detail

**Module:** Transfer  
**Route:** `/inventory/transfers/{transferId}`  
**Roles:** Warehouse, Supervisor, Driver  
**Purpose:** Manage one end-to-end transfer from request through receipt  

```text
+--------------------------------------------------------------------+
| TRF-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /stock-transfers/{id}`
- `PATCH /stock-transfers/{id}`
- `POST /stock-transfers/{id}/request`
- `POST /stock-transfers/{id}/approve`
- `POST /stock-transfers/{id}/dispatch`
- `POST /stock-transfers/{id}/receipts`
- `POST /stock-transfers/{id}/complete`

**Primary actions:** Edit; Request; Approve; Pick; Dispatch; Receive; Resolve discrepancy; Complete  
**Required states:** Draft; Requested; Approved; Picking; In transit; Partial received; Received; Completed  
**Interaction note:** Timeline and quantity reconciliation are primary.

### PUR-01 - Purchase Order Detail

**Module:** Purchasing  
**Route:** `/purchasing/orders/{purchaseOrderId}`  
**Roles:** Purchasing, Owner  
**Purpose:** Create and approve supplier order with receipt and invoice progress  

```text
+--------------------------------------------------------------------+
| PUR-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /purchase-orders`
- `GET /purchase-orders/{id}`
- `PATCH /purchase-orders/{id}`
- `POST /purchase-orders/{id}/approve`
- `POST /purchase-orders/{id}/close`

**Primary actions:** Edit; Submit approval; Approve; Create receipt; Create invoice; Close remainder  
**Required states:** Draft; Pending approval; Approved; Partial received; Received; Closed; Cancelled  
**Interaction note:** Commercial snapshot is locked after approval.

### PUR-02 - Goods Receipt

**Module:** Purchasing  
**Route:** `/purchasing/goods-receipts/{receiptId}`  
**Roles:** Warehouse, Purchasing  
**Purpose:** Receive PO or approved non-PO items into warehouse/quarantine  

```text
+--------------------------------------------------------------------+
| PUR-02  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Form sections / line editor / validation / evidence |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /goods-receipts`
- `POST /goods-receipts/{id}/post`

**Primary actions:** Scan item; Record accepted/rejected; Capture batch/expiry; Submit; Post  
**Required states:** Draft; Pending approval; Posted; Reversed  
**Interaction note:** Over-receipt and non-PO indicators require explicit approval.

### PAYB-01 - Supplier Invoice and Payables

**Module:** Payables  
**Route:** `/finance/payables/{invoiceId}`  
**Roles:** Finance, Purchasing  
**Purpose:** Review supplier invoice, 3-way match, payable, and payment  

```text
+--------------------------------------------------------------------+
| PAYB-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /supplier-invoices`
- `POST /supplier-invoices/{id}/post`
- `GET /payables`
- `POST /supplier-payments`
- `POST /supplier-payments/{id}/post`

**Primary actions:** Match; Resolve variance; Post invoice; Create payment; Allocate; Post payment  
**Required states:** Draft; Match exception; Pending approval; Posted; Partially paid; Paid  
**Interaction note:** Invoice posting does not change stock.

### DLV-01 - Delivery Planning Board

**Module:** Delivery  
**Route:** `/delivery`  
**Roles:** Logistics, Warehouse  
**Purpose:** Plan, assign, prepare, and dispatch deliveries  

```text
+--------------------------------------------------------------------+
| DLV-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /delivery-orders`
- `POST /delivery-orders`
- `POST /delivery-orders/{id}/assign`
- `POST /delivery-orders/{id}/ready`
- `POST /delivery-orders/{id}/dispatch`

**Primary actions:** Create split; Assign driver; Set schedule; Mark ready; Dispatch; Open detail  
**Required states:** Waiting; Preparing; Ready; Out for delivery; Delayed; Failed  
**Interaction note:** Board columns reflect locked states; drag action requires confirmation.

### DLV-02 - Driver Delivery Task

**Module:** Delivery  
**Route:** `/m/deliveries/{deliveryId}`  
**Roles:** Driver  
**Purpose:** Complete assigned delivery with attempt, POD, COD, or return  

```text
+------------------------------+
| DLV-02  Context / Sync       |
+------------------------------+
| Back   Delivery Task   Status |
|------------------------------|
| Customer / address / call    |
| Items and quantity cards     |
| Route / map / arrival        |
| POD: photo/signature/GPS     |
| COD / notes / failure reason |
|------------------------------|
| [Fail Attempt] [Complete]    |
+------------------------------+
```

**API mapping**

- `GET /delivery-orders/{id}`
- `POST /delivery-orders/{id}/attempts`
- `POST /delivery-orders/{id}/complete`
- `POST /delivery-orders/{id}/return-to-warehouse`

**Primary actions:** Start route; Call customer; Open map; Record arrival; Capture POD; Record COD; Complete; Fail attempt  
**Required states:** Assigned; Out for delivery; Partial; Delivered; Failed; Returning  
**Interaction note:** Offline draft may cache locally, but posting requires server acknowledgement.

### RET-01 - Sales Return Case

**Module:** Returns  
**Route:** `/returns/sales/{returnId}`  
**Roles:** Customer Service, Warehouse, Finance  
**Purpose:** Separate request, approval, physical receipt, disposition, and settlement  

```text
+--------------------------------------------------------------------+
| RET-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /sales-returns`
- `POST /sales-returns/{id}/approve`
- `POST /sales-returns/{id}/receive`
- `POST /sales-returns/{id}/dispose`
- `POST /sales-returns/{id}/settlements`
- `POST /sales-returns/{id}/close`

**Primary actions:** Request; Approve; Receive; Inspect; Dispose; Settle; Close  
**Required states:** Draft; Requested; Approved; Partial received; Received; Settled; Closed; Rejected  
**Interaction note:** Physical receipt never implies automatic refund.

### CSH-01 - Cash Session

**Module:** Daily Cash  
**Route:** `/cash/sessions/{sessionId}`  
**Roles:** Cashier, Supervisor, Finance  
**Purpose:** Open shift, trace movements, count, variance, handover, and close  

```text
+--------------------------------------------------------------------+
| CSH-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `POST /cash-sessions`
- `GET /cash-sessions/{id}`
- `POST /cash-sessions/{id}/movements`
- `POST /cash-sessions/{id}/counts`
- `POST /cash-sessions/{id}/close`
- `POST /cash-sessions/{id}/reopen`
- `POST /cash-handovers`

**Primary actions:** Open; Cash in/out; Count; Close; Submit variance; Handover; Reopen  
**Required states:** Open; Closing; Pending approval; Closed; Reopened  
**Interaction note:** Expected amount is derived from immutable movements.

### APR-01 - Approval Inbox and Detail

**Module:** Approvals  
**Route:** `/approvals`  
**Roles:** Approver roles  
**Purpose:** Review assigned requests with policy, subject, evidence, and history  

```text
+--------------------------------------------------------------------+
| APR-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /approval-requests`
- `GET /approval-requests/{id}`
- `POST /approval-requests/{id}/actions`

**Primary actions:** Approve; Reject; Return; Open subject; Filter SLA  
**Required states:** Pending; In review; Approved; Rejected; Returned; Expired  
**Interaction note:** Maker identity and self-approval prohibition are explicit.

### MST-01 - Product, SKU, and Unit

**Module:** Master Data  
**Route:** `/master/products/{productId}`  
**Roles:** Master Data, Owner  
**Purpose:** Manage product family, stocked SKU, barcode, units, images, and price links  

```text
+--------------------------------------------------------------------+
| MST-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET/POST /products`
- `GET/PATCH /products/{id}`
- `GET/POST /skus`
- `GET/POST /sku-units`
- `GET/POST /price-lists`

**Primary actions:** Create product; Add SKU; Add unit; Upload image; Deactivate; View history  
**Required states:** Active; Inactive; Duplicate warning; Referenced and protected; Version conflict  
**Interaction note:** Parent product and sellable SKU remain separate.

### MST-02 - Customer Profile

**Module:** Master Data  
**Route:** `/master/customers/{customerId}`  
**Roles:** Sales, Finance, Master Data  
**Purpose:** Manage identity, contacts, addresses, credit policy, deposits, and receivables  

```text
+--------------------------------------------------------------------+
| MST-02  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Summary / tabs / items / timeline / related documen |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET/POST /customers`
- `GET/PATCH /customers/{id}`
- `GET/POST /customer-addresses`
- `GET/POST /customer-contacts`
- `GET /customers/{id}/receivable-ledger`
- `GET /customers/{id}/deposits`

**Primary actions:** Edit profile; Add address; Add contact; Review credit; Receive payment; Merge duplicate request  
**Required states:** Active; Credit hold; Duplicate warning; Inactive; Sensitive data masked  
**Interaction note:** Sensitive identity is masked unless specifically permitted.

### ADM-01 - Users, Roles, Permissions, and Scopes

**Module:** Administration  
**Route:** `/admin/access`  
**Roles:** System Admin, Owner  
**Purpose:** Manage identity lifecycle and effective RBAC scope  

```text
+--------------------------------------------------------------------+
| ADM-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /permissions`
- `GET/POST /users`
- `GET/POST /roles`
- `GET/POST /users/{id}/roles`
- `GET/POST /users/{id}/scopes`
- `PUT /roles/{id}/permissions`

**Primary actions:** Create user; Assign role; Set scope; Deny scope; Deactivate; Reset MFA adapter  
**Required states:** Active; Invited; Locked; Inactive; Scheduled assignment; Conflict  
**Interaction note:** Effective access preview is mandatory before save.

### RPT-01 - Report Center

**Module:** Reporting  
**Route:** `/reports`  
**Roles:** Owner, Finance, Managers  
**Purpose:** Run operational reports with explicit scope and freshness  

```text
+--------------------------------------------------------------------+
| RPT-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Report filters / freshness / preview / job status   |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /reports/catalog`
- `POST /report-jobs`
- `GET /report-jobs/{id}`

**Primary actions:** Choose report; Set filters; Run; Download; Schedule outside v0.1  
**Required states:** Ready; Queued; Running; Completed; Failed; Stale data  
**Interaction note:** Every output displays data_as_of and active scope.

### AUD-01 - Audit and Reconciliation

**Module:** Control  
**Route:** `/admin/audit`  
**Roles:** Auditor, Owner, IT  
**Purpose:** Trace sensitive changes and reconciliation exceptions  

```text
+--------------------------------------------------------------------+
| AUD-01  Context / Search / Notifications / User               |
+------------+-------------------------------------------------------+
| Navigation | Page title / status / primary action                  |
|            | Filters or summary cards                              |
|            | Table / board / split content with status and row a |
|            |                                                       |
|            | Empty / loading / error / approval / conflict state    |
+------------+-------------------------------------------------------+
| Request ID / sync / freshness                Secondary | Primary    |
+--------------------------------------------------------------------+
```

**API mapping**

- `GET /audit-logs`
- `POST /reconciliation-runs`
- `GET /reconciliation-runs/{id}`
- `GET /events`

**Primary actions:** Filter; Open diff; Start reconciliation; Export redacted; Copy request ID  
**Required states:** No findings; Mismatch; Running; Completed; Restricted field  
**Interaction note:** Audit is append-only; before/after values are redacted.

## 8 Cross-screen Workflow Map

| Flow | Screen Sequence |
|---|---|
| POS pickup | POS cart -> customer/payment -> confirm -> post -> invoice/receipt -> print |
| Sales delivery | Order -> confirm/reserve -> delivery split -> prepare -> dispatch -> POD/COD -> complete |
| Transfer | Draft -> request -> approval -> picking -> dispatch -> partial/final receipt -> discrepancy -> complete |
| Purchase | Request -> PO -> approval -> goods receipt -> supplier invoice -> 3-way match -> payment |
| Sales return | Request -> approval -> physical receipt -> inspection/disposition -> settlement -> close |
| Daily cash | Open -> movements -> count -> variance -> approval if needed -> handover -> close |

## 9 Universal State and Error Behavior

| UI State | Locked Behavior |
|---|---|
| Loading | Skeleton matching final layout; disable state-changing action |
| Empty | Explain why empty and show one permitted next action |
| Filtered empty | Preserve filters; offer clear filters |
| Permission denied | No data leakage; explain missing action permission or context |
| Validation failed | Inline field message plus summary; focus first invalid field |
| Business conflict | Show stable error code, human guidance, and contextual values |
| Version conflict | Offer reload and compare; never silently overwrite |
| Approval required | Show request ID, policy, step, and expected next actor |
| Partial success | Only for non-atomic batch; list row-level results |
| Offline | Read cache labeled stale; queue draft only; posting requires server result |
| Posted success | Show document number, posting ID, print/share, and next action |
| Fatal error | Show request ID, retry if safe, and support path |

## 10 Confirmation and Destructive Action Pattern

- Confirm/post/dispatch/receive/settle/close shows a server-refreshed summary before submission.
- Cancel/void/reverse/reopen requires permission, reason code, note/evidence when configured, and impact summary.
- The confirm dialog displays document number, current state, target state, affected stock/payment/cash, and idempotency-safe submission.
- After success, replace the dialog with a result receipt containing target state, resource ID, posting ID when any, and print/share actions.
- On timeout, keep the same idempotency key and provide Check Result; never invite duplicate submission.

## 11 Accessibility and Localization

- Minimum touch target 44x44 CSS pixels; visible keyboard focus; logical tab sequence.
- Every input has a persistent label; placeholder is example text, not the label.
- Status never relies on color alone; icon and text are both present.
- Error summary is announced and links to the invalid field; focus moves only after submission.
- Tables provide headers, keyboard navigation, and a card/list alternative on mobile.
- Indonesian is default; English labels use the same layout capacity. Dates and money follow locale while API values remain canonical.
- Screen reader labels describe document state, approval requirement, and irreversible actions.

## 12 Wireframe Acceptance Gate

| ID | Locked Criterion | Evidence |
|---|---|---|
| WF-AC-01 | Every screen has ID, route, role, purpose, and canonical states | Screen inventory review |
| WF-AC-02 | Every primary action maps to one locked API endpoint | Screen-action trace matrix |
| WF-AC-03 | No UI changes status through generic edit | State transition review |
| WF-AC-04 | Company/branch/warehouse/counter context is visible before transaction | Context usability test |
| WF-AC-05 | Permission-hidden and permission-disabled behavior is defined | Role walkthrough |
| WF-AC-06 | Loading, empty, error, approval, conflict, and success states exist | State inventory |
| WF-AC-07 | POS supports barcode and keyboard flow at 1024 x 768 | Cashier prototype test |
| WF-AC-08 | Driver task is usable at 360 x 640 and supports evidence capture | Mobile prototype test |
| WF-AC-09 | Tables have mobile alternatives and do not hide critical actions | Responsive review |
| WF-AC-10 | Posting and destructive actions require summary and confirmation | Interaction audit |
| WF-AC-11 | Totals, balances, and state are server-authoritative | API/UI contract review |
| WF-AC-12 | Version conflict never silently overwrites | Conflict scenario test |
| WF-AC-13 | Sensitive fields are masked according to permission | Privacy walkthrough |
| WF-AC-14 | Keyboard focus, labels, contrast, target size, and error announcements are specified | Accessibility review |
| WF-AC-15 | All detailed module wireframes are approved for Acceptance Criteria | Owner and module sign-off |

## 13 Handoff to Acceptance Criteria

Wireframe v0.1 is locked when navigation, screen inventory, layout zones, role visibility, API mapping, primary actions, responsive behavior, and universal states are approved. The next stage converts every screen and command into detailed Given/When/Then acceptance criteria, including happy path, validation, permission, concurrency, idempotency, approval, failure, and responsive scenarios.
