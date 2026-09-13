# Acceptance Criteria v0.1

## TB Putra SR Unified Retail and Distribution System

**Status:** ACCEPTANCE CRITERIA LOCKED v0.1  
**Basis:** Wireframe v0.1, Lock API v0.1, Lock Database v0.1, Business Rules, dan Workflow per Modul  
**Coverage:** 242 executable criteria; 25 detailed screens; 47 total inventoried screens; 14 locked commands  
**Next stage:** PRD Final

Dokumen ini adalah kontrak kelulusan produk. Kata *harus* bersifat wajib. Nilai ambang yang berstatus CONFIG tidak diputuskan ulang di sini: pengujian menggunakan snapshot konfigurasi efektif dan menyimpan nilainya sebagai evidence.

## 1 Acceptance Lock Decisions

| Area | Locked Result | Status |
|---|---|---|
| Format | Executable Given / When / Then with stable ID | LOCKED |
| Traceability | Criterion -> screen -> API/command -> data/evidence | LOCKED |
| Authority | Server totals, state, balances, permissions, and scope | LOCKED |
| Mutation | Only locked command endpoints may change canonical state | LOCKED |
| Transaction | Document, ledger, cache, audit, and outbox commit or roll back together | LOCKED |
| Negative path | Permission, scope, validation, state, version, and idempotency are mandatory | LOCKED |
| Platforms | Desktop web, POS 1024x768, driver mobile 360x640 | LOCKED |
| Accessibility | Keyboard, labels, focus, target size, announcements, non-color state | LOCKED |
| Business thresholds | Tested from effective configuration; values remain owned by business | CONFIG |
| Visual brand | Final colors, typography, iconography, illustration, animation | OUT OF SCOPE |

## 2 Test Contract

Setiap kriteria memakai Given/When/Then, satu hasil yang dapat diamati, dan bukti yang dapat ditelusuri. Pass berarti seluruh klausa Then benar pada build dan snapshot data yang disebutkan. N/A hanya diperbolehkan bila disetujui owner dengan alasan dan dampak tertulis; kriteria P0 tidak boleh N/A bila alurnya berada dalam scope pilot.

### Test Levels

| Level | Focus | Minimum Evidence |
|---|---|---|
| Contract | Schema, headers, permissions, error codes, version, idempotency | Automated API tests |
| Service | Business rules, state transition, transaction boundary | Integration tests |
| Data | Ledger, cache, audit, outbox, uniqueness, reconciliation | Database assertions |
| UI | Role visibility, form behavior, state, responsive, accessibility | Component and E2E tests |
| UAT | End-to-end operational outcome using pilot-like data | Signed scenario evidence |
| Operational | Performance, retry, backup, monitoring, support trace | Load and recovery evidence |

### Priority

| Priority | Meaning | Examples |
|---|---|---|
| P0 | Release blocker | Core transaction, security boundary, ledger integrity, state mutation |
| P1 | Required for pilot | Operational exception, approval, reporting, responsive and accessibility |
| P2 | Post-pilot hardening | Non-blocking convenience or optimization with approved workaround |

### Entry and Exit

| Gate | Requirement |
|---|---|
| Entry | Lock Database, Lock API, and Wireframe are versioned and accessible |
| Entry | Test environment has isolated company, branch, warehouse, counter, and role scopes |
| Entry | Effective CONFIG values and test data snapshot are recorded |
| Entry | Build exposes request_id, version_no/ETag, posting IDs, and audit correlation |
| Exit | All P0 pass; no unresolved critical/high security or financial-integrity defect |
| Exit | P1 pass or has owner-approved exception, expiry, and rollback/workaround |
| Exit | Ledger/cache reconciliation is zero-difference for all posting scenarios |
| Exit | Owner and module representatives sign the evidence index |

### Evidence Naming

`<criterion-id>__<build>__<environment>__<timestamp>__<result>`; evidence harus memuat actor/role, company/context, request_id, resource/document ID, version, posting/event ID bila ada, data snapshot, dan expected-vs-actual.

## 3 Cross-cutting Acceptance Criteria

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-GEN-001 | P0 | Canonical response | A permitted caller sends a valid request | The API completes | The standard envelope includes data and meta.request_id; canonical totals and state come from the server | Contract snapshot |
| AC-GEN-002 | P0 | Stable error | A request violates validation or a business rule | The API rejects it | The response uses the locked HTTP status and error.code, includes field_errors/rule_code when relevant, and leaks no hidden data | Negative API test |
| AC-GEN-003 | P0 | Company isolation | A valid token from company A references company B data | Any read or mutation is attempted | The request returns SCOPE_FORBIDDEN or RESOURCE_NOT_FOUND and no company B identifier or value is disclosed | Cross-tenant test |
| AC-GEN-004 | P0 | Effective operational scope | The actor lacks the required branch, warehouse, counter, or assignment scope | The actor opens a route or submits an action | UI hides/disables the action and the API independently rejects direct calls | UI plus API test |
| AC-GEN-005 | P0 | Permission enforcement | The actor has resource visibility but not the action permission | The action is invoked | The server returns FORBIDDEN; no business write, ledger, audit mutation event, or side effect is committed | Permission matrix test |
| AC-GEN-006 | P0 | Maker-checker | A request requires approval and policy prohibits self-approval | The maker attempts to approve it | The action is rejected, the request remains pending, and the attempt is audited | Approval negative test |
| AC-GEN-007 | P0 | State command only | A resource has a canonical status | A generic PATCH attempts to change status | The server rejects the change; only the locked command endpoint may transition state | Contract test |
| AC-GEN-008 | P0 | Optimistic concurrency | Two clients hold the same version | Client A commits and client B submits the stale version | Client B receives VERSION_CONFLICT and must reload/compare; client A data is not overwritten | Concurrent update test |
| AC-GEN-009 | P0 | Identical idempotent replay | A mutating request completed but the client timed out | The client retries with the same key and identical body | The original status, response body, resource ID, and posting IDs are returned without duplicate writes | Replay and row-count assertion |
| AC-GEN-010 | P0 | Idempotency conflict | An idempotency key is already bound to request hash A | The same key is sent with payload B | The API returns IDEMPOTENCY_CONFLICT and performs no new writes | Conflict test |
| AC-GEN-011 | P0 | Atomic rollback | A posting command reaches a simulated failure after an intermediate write | The transaction aborts | Source document, ledger, balance cache, audit success record, and outbox event all remain uncommitted | Fault-injection test |
| AC-GEN-012 | P0 | Ledger/cache consistency | A posting command commits | Balances are read immediately | Ledger sums equal the server balance/cache and reference the source plus posting group | Reconciliation query |
| AC-GEN-013 | P0 | Compensating reversal | A posted document is eligible for reversal | An authorized reversal is executed | The original remains immutable and a linked opposite posting restores net balance without reusing document numbers | Ledger trace |
| AC-GEN-014 | P0 | Outbox exactly once per commit | A source mutation commits | The transaction is inspected | The expected event exists in outbox with aggregate, correlation, and causation; a replay does not create a duplicate source event | Database assertion |
| AC-GEN-015 | P0 | Audit completeness | A sensitive read or any write occurs | The action completes or is denied where required | Audit records actor, action, resource, scope, reason, request_id, time, and redacted before/after values | Audit inspection |
| AC-GEN-016 | P0 | Sensitive data masking | A role without sensitive-data privilege uses list, detail, export, logs, or audit | Data is returned or recorded | Identity numbers, secrets, tokens, and protected values are omitted or masked consistently | Privacy test |
| AC-GEN-017 | P0 | Money and quantity precision | A transaction contains fractional units, tax, discount, and mixed tender | The server calculates and posts | Decimal precision and rounding follow configuration; no binary-float drift exists between document and ledger | Boundary calculation test |
| AC-GEN-018 | P0 | Time and backdate | A request supplies business time or a backdate | The command is submitted | Time is normalized, unauthorized backdate is rejected, and an authorized backdate retains reason and actor | Timezone/backdate test |
| AC-GEN-019 | P1 | Pagination stability | A collection spans multiple pages and concurrent new rows appear | The caller follows the returned cursor | No row is duplicated or skipped within the documented ordering; scope and filters persist | Pagination test |
| AC-GEN-020 | P1 | Filter/export parity | A permitted user applies filters to a list | The user exports the same view | Export parameters, scope, ordering, and data_as_of are retained and the result contains no broader data | List/export comparison |
| AC-GEN-021 | P0 | Attachment ownership | A file is uploaded for an authorized parent resource | Presign, upload, and complete are executed | MIME, size, hash, malware result, purpose, and owner relation are verified before the attachment is usable | Storage integration test |
| AC-GEN-022 | P0 | Attachment access | A user can guess an object key but lacks access to the parent | Download is requested | No signed URL is issued and the object key is not treated as authorization | Unauthorized download test |
| AC-GEN-023 | P1 | Asynchronous jobs | A report, reconciliation, import, or export exceeds the synchronous threshold | The operation starts | The API returns 202 with job ID; status progresses to a terminal state and retry does not duplicate the job | Job lifecycle test |
| AC-GEN-024 | P1 | Reporting freshness | A report reads an eventually refreshed view | Preview or file is produced | data_as_of and freshness_status are visible and parameters make the result reproducible | Report metadata |
| AC-GEN-025 | P1 | Read performance | Pilot-like indexed data and permitted scope exist | Master/list and detail endpoints run under representative concurrency | P95 meets <=500 ms for list/master and <=400 ms for detail, excluding declared dependencies | Load report |
| AC-GEN-026 | P1 | Command performance | Pilot-like data and ordinary command load exist | A non-report command executes | P95 meets <=1.5 s excluding external dependencies and failure rate is within the approved SLO | Load report |
| AC-GEN-027 | P0 | Safe dependency failure | Identity, bank, or storage dependency is unavailable | A dependent request is made | The API returns DEPENDENCY_UNAVAILABLE with request_id; non-idempotent effects are not duplicated | Dependency fault test |
| AC-GEN-028 | P1 | Rate limiting | A caller exceeds the configured limit | Additional requests arrive | The API returns 429 with Retry-After; permitted traffic from other scoped callers continues | Rate test |
| AC-GEN-029 | P0 | Confirmation summary | A user is about to post, dispatch, receive, settle, close, void, reverse, or reopen | The primary action is selected | The UI shows server-refreshed current state, target state, document, stock/payment/cash impact, and required reason/evidence | E2E interaction test |
| AC-GEN-030 | P0 | Result receipt | A state-changing command succeeds | The result is displayed | The UI shows canonical state, resource/document number, request/posting ID, print/share where permitted, and a safe next action | E2E screenshot |
| AC-GEN-031 | P1 | Universal loading/empty/error states | A screen is loading, empty, filtered empty, forbidden, conflicted, offline, or failed | The state renders | The locked state behavior appears without data leakage or enabled unsafe actions | UI state suite |
| AC-GEN-032 | P1 | Keyboard and focus | A keyboard-only user opens any detailed screen | The user traverses and invokes controls | Focus is visible and logical, labels persist, error summary links to invalid fields, and dialogs trap/restore focus | Accessibility test |
| AC-GEN-033 | P1 | Non-color state | A status, approval, or error is shown | The screen is viewed in normal and high-contrast modes | Text and icon communicate meaning without relying on color alone | Visual accessibility review |
| AC-GEN-034 | P1 | Target and viewport | The POS is 1024x768 or driver UI is 360x640 | The primary flow is completed | Targets are at least 44x44 CSS px, no critical control is clipped, and no hidden horizontal action is required | Responsive E2E |
| AC-GEN-035 | P1 | Localization | The user switches Indonesian/English and locale | Screens, dates, numbers, and currency render | Layout remains usable while API enums, IDs, and decimal semantics remain canonical | Locale snapshot |
| AC-GEN-036 | P0 | Support trace | An unexpected error occurs | The failure message is shown and logs are inspected | The same request_id correlates UI, gateway, service, audit, and outbox without exposing stack traces to the user | Observability trace |

## 4 Detailed Screen Acceptance Criteria

Enam kriteria di setiap layar detail wajib diwariskan juga oleh layar sekunder yang setara. API tetap menjadi enforcement boundary meskipun UI menyembunyikan action.

### AUTH-01 - Login

| Trace | Locked Mapping |
|---|---|
| Route | `/login` |
| Roles | All users |
| API | POST /auth/login |
| Command/endpoint set | AUTH-01..06 |
| Data | users, employees, refresh token store, audit_logs |
| Canonical states | Idle; Submitting; Invalid credentials; MFA required; Locked account |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-AUTH-01-01 | P0 | Authorized load | A user with role All users and permitted context is authenticated | The user opens /login | Login form is available without business data; authenticated users are redirected according to session state. | UI/API snapshot |
| AC-AUTH-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /login | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-AUTH-01-03 | P0 | Primary happy path | An active user supplies valid credentials and any configured second factor. | The user submits Login once. | A secure token family is issued, the user identity is loaded, and the next step is context selection or the role dashboard. | End-to-end evidence |
| AC-AUTH-01-04 | P0 | Validation and business exception | Invalid credentials, locked/inactive account, missing MFA, and refresh-token reuse return the locked error without identifying which credential exists. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-AUTH-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Repeated submit cannot create multiple active token families; logout/revocation prevents refresh and forces a new login. | Concurrency/idempotency assertions |
| AC-AUTH-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | The form supports password managers, Enter-to-submit, visible focus, announced errors, and 360 px width without horizontal scroll. | Responsive/a11y walkthrough |

### CTX-01 - Operational Context Selector

| Trace | Locked Mapping |
|---|---|
| Route | `/select-context` |
| Roles | Authenticated users |
| API | GET /me/contexts; POST /me/context |
| Command/endpoint set | AUTH-04..06 |
| Data | user_scopes, branches, warehouses, counters, audit_logs |
| Canonical states | Loading; Single context auto-select; No allowed context; Validation error |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CTX-01-01 | P0 | Authorized load | A user with role Authenticated users and permitted context is authenticated | The user opens /select-context | Only contexts allowed by effective ALLOW/DENY scope are shown; a single allowed context may auto-select. | UI/API snapshot |
| AC-CTX-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /select-context | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-CTX-01-03 | P0 | Primary happy path | An authenticated user has two or more allowed operational contexts. | The user selects company, branch, warehouse, and counter and continues. | The server validates the combination, returns effective context, and subsequent screens display the same context chip. | End-to-end evidence |
| AC-CTX-01-04 | P0 | Validation and business exception | An impossible combination, inactive context, or direct request for an ungranted scope is rejected without exposing hidden names. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-CTX-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | A context revoked between list and selection returns SCOPE_FORBIDDEN and requires refresh; prior context is not silently retained. | Concurrency/idempotency assertions |
| AC-CTX-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Dependent selectors are keyboard operable, selection is announced, and narrow layouts use stacked fields with one primary Continue action. | Responsive/a11y walkthrough |

### HOME-01 - Role Dashboard

| Trace | Locked Mapping |
|---|---|
| Route | `/` |
| Roles | All operational roles |
| API | GET /me; GET /approval-requests; GET /stock-balances; GET /reports/catalog |
| Command/endpoint set | GET /me; approvals; stock; reports |
| Data | reporting views, approval_requests, stock_balances, report_jobs |
| Canonical states | Loading cards; Partial data; No tasks; Stale reporting data |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-HOME-01-01 | P0 | Authorized load | A user with role All operational roles and permitted context is authenticated | The user opens / | The dashboard shows only role-relevant KPIs, tasks, alerts, freshness, and shortcuts within the active context. | UI/API snapshot |
| AC-HOME-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on / | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-HOME-01-03 | P0 | Primary happy path | A permitted user has dashboard data plus at least one actionable task. | The user opens a KPI, task, alert, or shortcut. | The destination retains context and filters; unauthorized destination actions remain unavailable. | End-to-end evidence |
| AC-HOME-01-04 | P0 | Validation and business exception | Partial data, no tasks, stale reporting data, and one failed widget are isolated and labeled without blanking the whole dashboard. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-HOME-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | A role or context change invalidates cached widgets and reloads effective navigation before actions are enabled. | Concurrency/idempotency assertions |
| AC-HOME-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Cards reflow from four columns to one, preserve reading order, and expose names/values to assistive technology. | Responsive/a11y walkthrough |

### POS-01 - POS Checkout

| Trace | Locked Mapping |
|---|---|
| Route | `/pos` |
| Roles | Cashier, Sales |
| API | GET /skus; GET /customers; POST /sales-orders; POST /sales-orders/{id}/confirm; POST /payment-receipts; POST /sales-orders/{id}/post |
| Command/endpoint set | CMD-01, CMD-02, CMD-03, CMD-04 |
| Data | products, product_skus, sku_units, sales_orders/items/adjustments, payment_receipts |
| Canonical states | Empty cart; Draft; Price approval required; Insufficient stock; Payment pending; Posted |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-POS-01-01 | P0 | Authorized load | A user with role Cashier, Sales and permitted context is authenticated | The user opens /pos | Product search/scan, price, available stock, customer, fulfillment, cart totals, and payment summary load for the active branch/counter. | UI/API snapshot |
| AC-POS-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /pos | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-POS-01-03 | P0 | Primary happy path | A cashier has an open cash session, active sellable SKU, permitted unit, stock, and valid price list. | The cashier scans items, selects customer/fulfillment, confirms payment or credit, and posts the pickup sale. | The server recalculates totals, creates the order/receipt as applicable, posts invoice and inventory atomically, and shows one result receipt. | End-to-end evidence |
| AC-POS-01-04 | P0 | Validation and business exception | Empty cart, qty <= 0, inactive SKU, disallowed unit, price below policy, insufficient stock, walk-in credit, and cash without open session are blocked with field/rule guidance. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-POS-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | A stale price/stock/version triggers reload or approval; a timeout reuses the same idempotency key and never duplicates sale, receipt, invoice, or stock movement. | Concurrency/idempotency assertions |
| AC-POS-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | At 1024x768 the product grid and sticky cart remain usable by keyboard/barcode; the pay/post action is always visible and totals are announced. | Responsive/a11y walkthrough |

### SAL-01 - Sales Order List

| Trace | Locked Mapping |
|---|---|
| Route | `/sales/orders` |
| Roles | Sales, Cashier, Supervisor |
| API | GET /sales-orders; POST /sales-orders |
| Command/endpoint set | SAL-01..04 |
| Data | sales_orders, customers, branches |
| Canonical states | Loading; Empty; Filtered empty; Offline read unavailable; Error |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-SAL-01-01 | P0 | Authorized load | A user with role Sales, Cashier, Supervisor and permitted context is authenticated | The user opens /sales/orders | Orders load with canonical status, document number, customer, fulfillment, total, owner, freshness, filters, sorting, and pagination. | UI/API snapshot |
| AC-SAL-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /sales/orders | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-SAL-01-03 | P0 | Primary happy path | A permitted sales user applies date, status, customer, and branch filters. | The user opens, creates, exports, or resumes an allowed order. | The chosen action preserves filter/context; export matches the scoped list and resume opens only an editable state. | End-to-end evidence |
| AC-SAL-01-04 | P0 | Validation and business exception | Filtered-empty and offline-unavailable states explain the condition; invalid date ranges are rejected before request. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-SAL-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | New rows during pagination do not duplicate/skip cursor results; a role/context change clears saved data before refresh. | Concurrency/idempotency assertions |
| AC-SAL-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Desktop columns collapse to labeled cards on mobile and no row-only hover action is required. | Responsive/a11y walkthrough |

### SAL-02 - Sales Order Detail

| Trace | Locked Mapping |
|---|---|
| Route | `/sales/orders/{orderId}` |
| Roles | Sales, Cashier, Supervisor |
| API | GET /sales-orders/{id}; PATCH /sales-orders/{id}; POST /sales-orders/{id}/confirm; POST /sales-orders/{id}/post; POST /sales-orders/{id}/cancel; POST /sales-orders/{id}/void |
| Command/endpoint set | CMD-02, CMD-03; SAL-08/09/12; CMD-14 |
| Data | sales_orders/items/adjustments, sales_invoices, payment_receipts, delivery_orders, approval_requests |
| Canonical states | Draft; Pending approval; Confirmed; Posted; Cancelled; Void; Version conflict |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-SAL-02-01 | P0 | Authorized load | A user with role Sales, Cashier, Supervisor and permitted context is authenticated | The user opens /sales/orders/{orderId} | The detail shows commercial snapshot, lines, totals, payment, delivery, approval, history, status, version, and permitted actions. | UI/API snapshot |
| AC-SAL-02-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /sales/orders/{orderId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-SAL-02-03 | P0 | Primary happy path | A permitted actor opens an order in DRAFT, CONFIRMED, APPROVED, POSTED, CANCELLED, or VOID. | The actor performs the single allowed primary command for the current state. | The server validates permission/state and the page refreshes to the returned canonical state with document/posting references. | End-to-end evidence |
| AC-SAL-02-04 | P0 | Validation and business exception | Invalid edits, credit/stock/price failure, missing reason, or action from a forbidden state shows the locked error and commits nothing. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-SAL-02-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Stale version opens compare/reload; posted data is immutable and cancel/void uses confirmation plus compensating behavior. | Concurrency/idempotency assertions |
| AC-SAL-02-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Tabs are keyboard accessible, status is text plus icon, and sticky actions never cover line-item content. | Responsive/a11y walkthrough |

### PAY-01 - Payment Receipt

| Trace | Locked Mapping |
|---|---|
| Route | `/payments/receipts/{receiptId}` |
| Roles | Cashier, Finance |
| API | POST /payment-receipts; GET /payment-receipts/{id}; POST /payment-receipts/{id}/verify; POST /payment-receipts/{id}/allocate; POST /payment-receipts/{id}/post; POST /payment-receipts/{id}/reverse |
| Command/endpoint set | CMD-04; PAY-02..06/10 |
| Data | payment_receipts, payment_lines, payment_allocations, receivable_ledger, customer_deposit_ledger, cash_movements |
| Canonical states | Draft; Pending verification; Verified; Posted; Failed; Reversed |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-PAY-01-01 | P0 | Authorized load | A user with role Cashier, Finance and permitted context is authenticated | The user opens /payments/receipts/{receiptId} | Receipt detail shows mixed tenders, evidence/reference, verification, allocations, unallocated balance, status, and trace. | UI/API snapshot |
| AC-PAY-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /payments/receipts/{receiptId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-PAY-01-03 | P0 | Primary happy path | A cashier/finance user has a valid customer payment and, for cash, an open cash session. | The user adds tender/evidence, verifies when required, allocates, and posts. | Line sums and allocations are server-validated; receipt, ledgers/deposit/cash, audit, and event commit atomically with the remaining unallocated amount. | End-to-end evidence |
| AC-PAY-01-04 | P0 | Validation and business exception | Mismatched totals, over-allocation, missing verification reference/evidence, duplicate bank reference, or cash without session is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-PAY-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Retry returns the original receipt; reversal creates linked compensating entries and preserves original allocations/history. | Concurrency/idempotency assertions |
| AC-PAY-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Tender rows expose labels and validation, uploads show progress/retry/hash state, and amount errors are announced. | Responsive/a11y walkthrough |

### REC-01 - Receivable Aging

| Trace | Locked Mapping |
|---|---|
| Route | `/finance/receivables` |
| Roles | Finance, Owner |
| API | GET /receivables; GET /customers/{id}/receivable-ledger; GET /customers/{id}/deposits |
| Command/endpoint set | PAY-07..09 |
| Data | receivable_ledger, sales_invoices, payment_allocations, customer_credit_profiles |
| Canonical states | Current; Overdue; Credit hold; No receivable; Stale report |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-REC-01-01 | P0 | Authorized load | A user with role Finance, Owner and permitted context is authenticated | The user opens /finance/receivables | Aging shows server-reconstructed current/overdue buckets, credit limit/exposure, customer, as-of time, and drill-down ledger. | UI/API snapshot |
| AC-REC-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /finance/receivables | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-REC-01-03 | P0 | Primary happy path | A finance/owner user has customers with current, overdue, credit, and zero balances. | The user filters aging, opens a customer ledger, initiates receipt, or exports. | The drill-down reconciles to the selected balance and export keeps scope, filters, and as-of timestamp. | End-to-end evidence |
| AC-REC-01-04 | P0 | Validation and business exception | No-receivable, credit-hold, stale-report, invalid date, and hidden sensitive profile states are explicit. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-REC-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | A payment posted during viewing is shown only after refresh with updated data_as_of; prior report remains reproducible. | Concurrency/idempotency assertions |
| AC-REC-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Buckets have text labels, tables provide mobile cards, and amounts retain locale formatting plus machine-readable values. | Responsive/a11y walkthrough |

### INV-01 - Stock Balance and Ledger

| Trace | Locked Mapping |
|---|---|
| Route | `/inventory/stock` |
| Roles | Warehouse, Sales, Owner |
| API | GET /stock-balances; GET /inventory-ledger; GET /stock-reservations |
| Command/endpoint set | INV-01..04 |
| Data | stock_balances, inventory_ledger, stock_reservations, inventory_postings |
| Canonical states | Loading; Low stock; Zero stock; Negative exception; Reconciliation mismatch |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-INV-01-01 | P0 | Authorized load | A user with role Warehouse, Sales, Owner and permitted context is authenticated | The user opens /inventory/stock | The screen shows on-hand, reserved, available, in-transit, location, SKU/unit, average cost where permitted, and movement trace. | UI/API snapshot |
| AC-INV-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /inventory/stock | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-INV-01-03 | P0 | Primary happy path | A warehouse/sales/owner user searches a scoped SKU and location. | The user filters, opens ledger/reservations, or begins an allowed adjustment/opname. | Balances reconcile to ledger and reservations; cost is hidden from unauthorized roles and related action inherits context. | End-to-end evidence |
| AC-INV-01-04 | P0 | Validation and business exception | Zero/low/negative-exception/reconciliation-mismatch states are labeled; unknown SKU or hidden location leaks no data. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-INV-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | After a posting commits, strong-consistency reads return the new balance; stale cached values show freshness and cannot authorize stock use. | Concurrency/idempotency assertions |
| AC-INV-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Dense tables support keyboard navigation, sticky headers, mobile cards, and non-color stock warnings. | Responsive/a11y walkthrough |

### INV-02 - Stock Opname Count

| Trace | Locked Mapping |
|---|---|
| Route | `/inventory/opnames/{opnameId}` |
| Roles | Warehouse, Supervisor |
| API | POST /stock-opnames; PUT /stock-opnames/{id}/counts; POST /stock-opnames/{id}/review; POST /stock-opnames/{id}/post |
| Command/endpoint set | INV-05..09; CMD-14 |
| Data | stock_opnames, stock_opname_items, stock_adjustments, inventory_postings/ledger |
| Canonical states | Draft; Counting; Review; Pending approval; Approved; Posted |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-INV-02-01 | P0 | Authorized load | A user with role Warehouse, Supervisor and permitted context is authenticated | The user opens /inventory/opnames/{opnameId} | The count screen shows scope/freeze policy, item list, expected masking policy, counts, variances, approval, and state. | UI/API snapshot |
| AC-INV-02-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /inventory/opnames/{opnameId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-INV-02-03 | P0 | Primary happy path | A scoped warehouse user starts or opens a DRAFT/COUNTING opname. | The user scans/counts items, submits review, obtains approval when required, and posts. | Counts are versioned; review calculates variance; approved post creates one adjustment/posting and moves state to POSTED. | End-to-end evidence |
| AC-INV-02-04 | P0 | Validation and business exception | Duplicate SKU, invalid unit, negative count, missing item, movement-freeze violation, or unapproved variance is blocked. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-INV-02-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Concurrent count update returns VERSION_CONFLICT; offline drafts are visibly local and must reconcile before review/post. | Concurrency/idempotency assertions |
| AC-INV-02-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Scanner/keyboard order is optimized, count targets meet 44 px, and expected quantity can remain masked without breaking labels. | Responsive/a11y walkthrough |

### INV-03 - Stock Adjustment

| Trace | Locked Mapping |
|---|---|
| Route | `/inventory/adjustments/{adjustmentId}` |
| Roles | Warehouse, Supervisor |
| API | POST /stock-adjustments; POST /stock-adjustments/{id}/post |
| Command/endpoint set | CMD-05; INV-10..13 |
| Data | stock_adjustments/items, approval_requests, inventory_postings/ledger, stock_balances |
| Canonical states | Draft; Pending approval; Approved; Posted; Rejected |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-INV-03-01 | P0 | Authorized load | A user with role Warehouse, Supervisor and permitted context is authenticated | The user opens /inventory/adjustments/{adjustmentId} | The detail shows SKU/location deltas, reason, evidence, approval, expected impact, current state, and version. | UI/API snapshot |
| AC-INV-03-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /inventory/adjustments/{adjustmentId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-INV-03-03 | P0 | Primary happy path | A scoped user creates a non-zero correction with a valid reason. | The user submits and an authorized actor posts the approved adjustment. | The server prevents disallowed negative stock and atomically writes posting, ledger, balance cache, audit, and outbox. | End-to-end evidence |
| AC-INV-03-04 | P0 | Validation and business exception | Zero delta, missing reason/evidence, wrong location, inactive SKU, or approval threshold breach without approval is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-INV-03-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Stale version cannot post; a retry returns the original posting and reversal creates a separate opposite posting. | Concurrency/idempotency assertions |
| AC-INV-03-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Impact and destructive confirmation are readable by keyboard/screen reader and never rely on red/green alone. | Responsive/a11y walkthrough |

### TRF-01 - Stock Transfer Detail

| Trace | Locked Mapping |
|---|---|
| Route | `/inventory/transfers/{transferId}` |
| Roles | Warehouse, Supervisor, Driver |
| API | GET /stock-transfers/{id}; PATCH /stock-transfers/{id}; POST /stock-transfers/{id}/request; POST /stock-transfers/{id}/approve; POST /stock-transfers/{id}/dispatch; POST /stock-transfers/{id}/receipts; POST /stock-transfers/{id}/complete |
| Command/endpoint set | CMD-06, CMD-07; TRF-02..10; CMD-14 |
| Data | stock_transfers/items, transfer_receipts/items, stock_reservations, inventory_postings/ledger |
| Canonical states | Draft; Requested; Approved; Picking; In transit; Partial received; Received; Completed |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-TRF-01-01 | P0 | Authorized load | A user with role Warehouse, Supervisor, Driver and permitted context is authenticated | The user opens /inventory/transfers/{transferId} | Transfer detail shows source/destination, requested/approved/shipped/received/discrepant quantities, timeline, reservation, and permitted state action. | UI/API snapshot |
| AC-TRF-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /inventory/transfers/{transferId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-TRF-01-03 | P0 | Primary happy path | A source/destination-scoped actor opens a transfer in a supported state. | The actor requests, approves, dispatches, receives partially/finally, resolves discrepancies, and completes as permitted. | One transfer ID preserves trace; each command creates the correct source/in-transit/destination movement and canonical state. | End-to-end evidence |
| AC-TRF-01-04 | P0 | Validation and business exception | Same source/destination, excess shipment, insufficient stock, receiver outside destination scope, unreconciled discrepancy, or premature complete is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-TRF-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Concurrent receipt cannot over-receive; repeated dispatch/receipt returns the original result and no stock movement duplicates. | Concurrency/idempotency assertions |
| AC-TRF-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Timeline and quantities remain legible on tablet, role-specific action is singular, and discrepancy fields are announced. | Responsive/a11y walkthrough |

### PUR-01 - Purchase Order Detail

| Trace | Locked Mapping |
|---|---|
| Route | `/purchasing/orders/{purchaseOrderId}` |
| Roles | Purchasing, Owner |
| API | POST /purchase-orders; GET /purchase-orders/{id}; PATCH /purchase-orders/{id}; POST /purchase-orders/{id}/approve; POST /purchase-orders/{id}/close |
| Command/endpoint set | PUR-01..08; CMD-14 |
| Data | purchase_requests/items, purchase_orders/items, goods_receipts/items, supplier_invoices |
| Canonical states | Draft; Pending approval; Approved; Partial received; Received; Closed; Cancelled |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-PUR-01-01 | P0 | Authorized load | A user with role Purchasing, Owner and permitted context is authenticated | The user opens /purchasing/orders/{purchaseOrderId} | PO detail shows supplier snapshot, lines, tax/price, approval, receipt/invoice progress, remaining quantity, status, and history. | UI/API snapshot |
| AC-PUR-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /purchasing/orders/{purchaseOrderId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-PUR-01-03 | P0 | Primary happy path | A purchasing/owner user opens a DRAFT/RETURNED PO or approved PO with remaining quantity. | The user edits/submits/approves or creates a goods receipt according to role and state. | Approval locks the commercial snapshot; progress derives from receipts/invoices and close requires a reason for remainder. | End-to-end evidence |
| AC-PUR-01-04 | P0 | Validation and business exception | Inactive supplier/SKU, invalid quantity/price/tax, duplicate reference, over tolerance, or self-approval is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-PUR-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Stale edits do not overwrite; approved commercial fields are immutable and later corrections use controlled documents. | Concurrency/idempotency assertions |
| AC-PUR-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Line editor supports keyboard entry, totals are labeled, and approval/remaining warnings use text plus icon. | Responsive/a11y walkthrough |

### PUR-02 - Goods Receipt

| Trace | Locked Mapping |
|---|---|
| Route | `/purchasing/goods-receipts/{receiptId}` |
| Roles | Warehouse, Purchasing |
| API | POST /goods-receipts; POST /goods-receipts/{id}/post |
| Command/endpoint set | CMD-08; PUR-09/10 |
| Data | goods_receipts/items, purchase_orders/items, inventory_postings/ledger, stock_balances, approval_requests |
| Canonical states | Draft; Pending approval; Posted; Reversed |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-PUR-02-01 | P0 | Authorized load | A user with role Warehouse, Purchasing and permitted context is authenticated | The user opens /purchasing/goods-receipts/{receiptId} | Receipt shows PO/non-PO source, accepted/rejected quantities, batch/expiry, destination/quarantine, tolerance, approval, and impact. | UI/API snapshot |
| AC-PUR-02-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /purchasing/goods-receipts/{receiptId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-PUR-02-03 | P0 | Primary happy path | A scoped warehouse/purchasing user has an approved PO or explicit non-PO approval. | The user scans received items and posts the receipt. | Accepted stock enters warehouse/quarantine and PO progress, posting, ledger, balance, audit, and event commit atomically. | End-to-end evidence |
| AC-PUR-02-04 | P0 | Validation and business exception | Accepted plus rejected mismatch, over-receipt, missing batch/expiry, wrong warehouse, duplicate supplier document, or missing approval is blocked. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-PUR-02-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Retry cannot duplicate receipt/posting; reversal is a separate controlled posting and never deletes the original receipt. | Concurrency/idempotency assertions |
| AC-PUR-02-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Scanner input, batch/expiry validation, and exception summaries work at tablet width with visible focus. | Responsive/a11y walkthrough |

### PAYB-01 - Supplier Invoice and Payables

| Trace | Locked Mapping |
|---|---|
| Route | `/finance/payables/{invoiceId}` |
| Roles | Finance, Purchasing |
| API | POST /supplier-invoices; POST /supplier-invoices/{id}/post; GET /payables; POST /supplier-payments; POST /supplier-payments/{id}/post |
| Command/endpoint set | CMD-09; PUR-11..15 |
| Data | supplier_invoices/items, purchase_orders/items, goods_receipts/items, payable_ledger, supplier_payments |
| Canonical states | Draft; Match exception; Pending approval; Posted; Partially paid; Paid |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-PAYB-01-01 | P0 | Authorized load | A user with role Finance, Purchasing and permitted context is authenticated | The user opens /finance/payables/{invoiceId} | The screen shows supplier invoice, PO/receipt match, variance, approval, payable, allocations, status, and history. | UI/API snapshot |
| AC-PAYB-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /finance/payables/{invoiceId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-PAYB-01-03 | P0 | Primary happy path | Finance/purchasing has a unique supplier invoice with completed 3-way match. | The user resolves/approves variance, posts invoice, and later creates/allocates supplier payment. | Posting increases payable only, does not change stock, and payment reduces payable through atomic ledger entries. | End-to-end evidence |
| AC-PAYB-01-04 | P0 | Validation and business exception | Duplicate supplier invoice, incomplete match, variance above tolerance, invalid allocation, or missing approval is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-PAYB-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Stale post and duplicate payment retry do not duplicate payable/cash effects; reversal preserves original ledger. | Concurrency/idempotency assertions |
| AC-PAYB-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Match variances are text-labeled, sensitive bank data is masked, and tab/summary reading order is logical. | Responsive/a11y walkthrough |

### DLV-01 - Delivery Planning Board

| Trace | Locked Mapping |
|---|---|
| Route | `/delivery` |
| Roles | Logistics, Warehouse |
| API | GET /delivery-orders; POST /delivery-orders; POST /delivery-orders/{id}/assign; POST /delivery-orders/{id}/ready; POST /delivery-orders/{id}/dispatch |
| Command/endpoint set | DLV-01..08 |
| Data | delivery_orders/items, delivery_assignments, delivery_attempts, stock_reservations |
| Canonical states | Waiting; Preparing; Ready; Out for delivery; Delayed; Failed |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-DLV-01-01 | P0 | Authorized load | A user with role Logistics, Warehouse and permitted context is authenticated | The user opens /delivery | The planning board shows scoped deliveries grouped by canonical state, schedule, route/zone, driver, stock readiness, and exception. | UI/API snapshot |
| AC-DLV-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /delivery | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-DLV-01-03 | P0 | Primary happy path | A logistics/warehouse user has waiting and preparing deliveries. | The user creates a split, assigns driver/vehicle, schedules, marks ready, and dispatches. | Each command validates state/scope and dispatch moves reserved stock to in-transit with one active assignment/attempt. | End-to-end evidence |
| AC-DLV-01-04 | P0 | Validation and business exception | Unready stock, double assignment, inactive driver, wrong zone/scope, past schedule policy, or drag to an invalid state is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-DLV-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Board refresh resolves version conflicts; dragging a card requires confirmation and cannot bypass the command endpoint. | Concurrency/idempotency assertions |
| AC-DLV-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Columns reflect locked states, keyboard alternatives exist for drag, cards have accessible names, and tablet layout remains usable. | Responsive/a11y walkthrough |

### DLV-02 - Driver Delivery Task

| Trace | Locked Mapping |
|---|---|
| Route | `/m/deliveries/{deliveryId}` |
| Roles | Driver |
| API | GET /delivery-orders/{id}; POST /delivery-orders/{id}/attempts; POST /delivery-orders/{id}/complete; POST /delivery-orders/{id}/return-to-warehouse |
| Command/endpoint set | CMD-10; DLV-08..11 |
| Data | delivery_orders/items, delivery_assignments, delivery_attempts, proof_of_delivery, cash_handovers |
| Canonical states | Assigned; Out for delivery; Partial; Delivered; Failed; Returning |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-DLV-02-01 | P0 | Authorized load | A user with role Driver and permitted context is authenticated | The user opens /m/deliveries/{deliveryId} | The driver sees only assigned tasks with route, customer/contact, items, state, evidence requirements, and offline indicator. | UI/API snapshot |
| AC-DLV-02-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /m/deliveries/{deliveryId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-DLV-02-03 | P0 | Primary happy path | The assigned driver has an OUT_FOR_DELIVERY task and an open attempt. | The driver records arrival, delivered/returned quantities, POD, COD, and completes or fails the attempt. | POD/COD rules are validated; completion posts in-transit movement and applicable invoice/payment links, then returns canonical result. | End-to-end evidence |
| AC-DLV-02-04 | P0 | Validation and business exception | Unassigned access, missing required photo/signature/GPS/recipient, over-delivery, COD mismatch, or missing failure reason is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-DLV-02-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Offline capture is queued visibly; reconnect uses the same key/version, detects newer server state, and never duplicates attempt/POD/COD. | Concurrency/idempotency assertions |
| AC-DLV-02-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | At 360x640 actions are one-handed, targets >=44 px, map/contact links are labeled, and evidence progress is announced. | Responsive/a11y walkthrough |

### RET-01 - Sales Return Case

| Trace | Locked Mapping |
|---|---|
| Route | `/returns/sales/{returnId}` |
| Roles | Customer Service, Warehouse, Finance |
| API | POST /sales-returns; POST /sales-returns/{id}/approve; POST /sales-returns/{id}/receive; POST /sales-returns/{id}/dispose; POST /sales-returns/{id}/settlements; POST /sales-returns/{id}/close |
| Command/endpoint set | CMD-11, CMD-12, CMD-14; RET-01..07 |
| Data | sales_returns/items, inventory_postings/ledger, return_settlements, payment/receivable/deposit ledgers |
| Canonical states | Draft; Requested; Approved; Partial received; Received; Settled; Closed; Rejected |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-RET-01-01 | P0 | Authorized load | A user with role Customer Service, Warehouse, Finance and permitted context is authenticated | The user opens /returns/sales/{returnId} | Return detail separates request, approval, physical receipt, condition/disposition, settlement, remaining value, and history. | UI/API snapshot |
| AC-RET-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /returns/sales/{returnId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-RET-01-03 | P0 | Primary happy path | A permitted actor links a returnable item to a posted invoice. | The case is requested, approved, received to quarantine, disposed, settled, and closed through role-specific actions. | Physical receipt changes stock only; settlement separately posts refund/deposit/offset/replacement and never exceeds approved value. | End-to-end evidence |
| AC-RET-01-04 | P0 | Validation and business exception | Missing invoice, excess quantity/value, invalid condition/disposition, cash refund without session/permission, or premature close is blocked. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-RET-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Repeated receipt/settlement returns original resources; stale version cannot double receive or over-settle. | Concurrency/idempotency assertions |
| AC-RET-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | The phase separation is explicit, values/quantities are labeled, and destructive settlement confirmation states financial impact. | Responsive/a11y walkthrough |

### CSH-01 - Cash Session

| Trace | Locked Mapping |
|---|---|
| Route | `/cash/sessions/{sessionId}` |
| Roles | Cashier, Supervisor, Finance |
| API | POST /cash-sessions; GET /cash-sessions/{id}; POST /cash-sessions/{id}/movements; POST /cash-sessions/{id}/counts; POST /cash-sessions/{id}/close; POST /cash-sessions/{id}/reopen; POST /cash-handovers |
| Command/endpoint set | CMD-13, CMD-14; CSH-01..09 |
| Data | cash_sessions, cash_movements, cash_counts, cash_variances, cash_handovers, approval_requests |
| Canonical states | Open; Closing; Pending approval; Closed; Reopened |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CSH-01-01 | P0 | Authorized load | A user with role Cashier, Supervisor, Finance and permitted context is authenticated | The user opens /cash/sessions/{sessionId} | The session shows opening amount, immutable movements, expected/actual, counts, variance, handover, status, and actor/counter. | UI/API snapshot |
| AC-CSH-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /cash/sessions/{sessionId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-CSH-01-03 | P0 | Primary happy path | A cashier has no conflicting open session and a valid counter context. | The cashier opens, records controlled movements, counts, submits close, handles approval/handover, and closes. | Expected amount derives from movements; variance policy returns CLOSED or PENDING_APPROVAL and locks the session appropriately. | End-to-end evidence |
| AC-CSH-01-04 | P0 | Validation and business exception | Second open session, unbalanced denomination, missing reason/note, unauthorized movement, unposted cash item, or self-approval is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-CSH-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Close retry does not duplicate count/variance/event; approved reopen preserves source transactions and creates auditable state history. | Concurrency/idempotency assertions |
| AC-CSH-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Denomination entry is keyboard-friendly, expected/actual/variance are clearly distinguished, and close confirmation states impact. | Responsive/a11y walkthrough |

### APR-01 - Approval Inbox and Detail

| Trace | Locked Mapping |
|---|---|
| Route | `/approvals` |
| Roles | Approver roles |
| API | GET /approval-requests; GET /approval-requests/{id}; POST /approval-requests/{id}/actions |
| Command/endpoint set | CMD-14; CTL-01..03 |
| Data | approval_requests, approval_actions, approval_policy_steps, subject tables, audit_logs |
| Canonical states | Pending; In review; Approved; Rejected; Returned; Expired |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-APR-01-01 | P0 | Authorized load | A user with role Approver roles and permitted context is authenticated | The user opens /approvals | Inbox contains only visible/assigned requests with policy snapshot, step, subject, maker, evidence, SLA, and append-only history. | UI/API snapshot |
| AC-APR-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /approvals | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-APR-01-03 | P0 | Primary happy path | An approver matches the current role/scope and is not prohibited as maker. | The approver opens a request and approves, rejects, returns, or cancels with required comment. | Decision, approval state, subject transition, audit, and event commit in one transaction and the inbox refreshes. | End-to-end evidence |
| AC-APR-01-04 | P0 | Validation and business exception | Wrong step/scope, self-approval, missing reject/return comment, expired/completed request, or hidden subject is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-APR-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Two approvers acting on the same version yield one decision and one VERSION_CONFLICT; no duplicate action is appended. | Concurrency/idempotency assertions |
| AC-APR-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Action names include consequences, history has semantic structure, focus returns after decision, and SLA does not rely on color. | Responsive/a11y walkthrough |

### MST-01 - Product, SKU, and Unit

| Trace | Locked Mapping |
|---|---|
| Route | `/master/products/{productId}` |
| Roles | Master Data, Owner |
| API | GET/POST /products; GET/PATCH /products/{id}; GET/POST /skus; GET/POST /sku-units; GET/POST /price-lists |
| Command/endpoint set | Master CRUD: products/SKUs/units/pricing |
| Data | categories, brands, units, products, product_skus, sku_units, price_lists/items, audit_logs |
| Canonical states | Active; Inactive; Duplicate warning; Referenced and protected; Version conflict |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-MST-01-01 | P0 | Authorized load | A user with role Master Data, Owner and permitted context is authenticated | The user opens /master/products/{productId} | Product detail separates family, stocked SKU, barcode, allowed units/conversions, images, sales/purchase flags, pricing links, and history. | UI/API snapshot |
| AC-MST-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /master/products/{productId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-MST-01-03 | P0 | Primary happy path | A master-data user creates or edits a product/SKU within company scope. | The user saves product, SKU, barcode, unit conversion, activation, or deactivation. | Uniqueness, conversion, reference protection, permission, version, audit, and effective dates are enforced. | End-to-end evidence |
| AC-MST-01-04 | P0 | Validation and business exception | Duplicate SKU/barcode, invalid conversion factor, missing base unit, circular unit mapping, deactivation with forbidden dependency, or inactive reference is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-MST-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Concurrent edits show compare/reload; referenced master rows are deactivated/effective-dated rather than destructively removed. | Concurrency/idempotency assertions |
| AC-MST-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Parent/SKU hierarchy is keyboard navigable, labels persist, image upload states are accessible, and long names fit mobile cards. | Responsive/a11y walkthrough |

### MST-02 - Customer Profile

| Trace | Locked Mapping |
|---|---|
| Route | `/master/customers/{customerId}` |
| Roles | Sales, Finance, Master Data |
| API | GET/POST /customers; GET/PATCH /customers/{id}; GET/POST /customer-addresses; GET/POST /customer-contacts; GET /customers/{id}/receivable-ledger; GET /customers/{id}/deposits |
| Command/endpoint set | Master CRUD: customers/addresses/contacts/credit |
| Data | customer_types, customers, customer_addresses/contacts, customer_credit_profiles, receivable/deposit ledgers |
| Canonical states | Active; Credit hold; Duplicate warning; Inactive; Sensitive data masked |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-MST-02-01 | P0 | Authorized load | A user with role Sales, Finance, Master Data and permitted context is authenticated | The user opens /master/customers/{customerId} | Customer profile shows identity, contacts, default address, credit policy/exposure, deposits/receivables, status, and masked sensitive values. | UI/API snapshot |
| AC-MST-02-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /master/customers/{customerId} | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-MST-02-03 | P0 | Primary happy path | A permitted master/sales/finance actor creates or updates the fields allowed by role. | The actor saves identity/contact/address or a separately authorized credit-policy change. | Duplicate detection, one-default rules, effective scope, field-level permission, version, audit, and ledger read consistency apply. | End-to-end evidence |
| AC-MST-02-04 | P0 | Validation and business exception | Duplicate customer, invalid contact/address, multiple defaults, unauthorized credit change, credit below exposure, or raw sensitive value in export is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-MST-02-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Merge/deactivation requires controlled workflow; concurrent edits cannot overwrite and financial history remains attached. | Concurrency/idempotency assertions |
| AC-MST-02-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Sensitive fields announce masked state, tabs preserve focus, mobile cards retain labels, and financial figures are not color-only. | Responsive/a11y walkthrough |

### ADM-01 - Users, Roles, Permissions, and Scopes

| Trace | Locked Mapping |
|---|---|
| Route | `/admin/access` |
| Roles | System Admin, Owner |
| API | GET /permissions; GET/POST /users; GET/POST /roles; GET/POST /users/{id}/roles; GET/POST /users/{id}/scopes; PUT /roles/{id}/permissions |
| Command/endpoint set | IAM-01..08; user/role master CRUD |
| Data | users, roles, permissions, user_roles, role_permissions, user_scopes, employees, audit_logs |
| Canonical states | Active; Invited; Locked; Inactive; Scheduled assignment; Conflict |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-ADM-01-01 | P0 | Authorized load | A user with role System Admin, Owner and permitted context is authenticated | The user opens /admin/access | Administration shows identity status, effective/scheduled roles, direct/inherited ALLOW/DENY scopes, permission set, and audit history. | UI/API snapshot |
| AC-ADM-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /admin/access | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-ADM-01-03 | P0 | Primary happy path | A system admin/owner has explicit access-management permission. | The actor invites/deactivates a user, assigns/revokes role/scope, or replaces role permissions with effective timing. | The server recalculates effective access, preserves assignment history, enforces If-Match, audits changes, and invalidates affected sessions as policy requires. | End-to-end evidence |
| AC-ADM-01-04 | P0 | Validation and business exception | Privilege escalation outside actor authority, last-owner removal, malformed/overlapping interval, unknown permission, or hidden scope assignment is rejected. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-ADM-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Concurrent permission replacement returns VERSION_CONFLICT; DENY precedence remains deterministic and stale access caches are invalidated. | Concurrency/idempotency assertions |
| AC-ADM-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Permission trees have semantic check state, schedule controls have labels, dangerous changes show impact, and keyboard operation is complete. | Responsive/a11y walkthrough |

### RPT-01 - Report Center

| Trace | Locked Mapping |
|---|---|
| Route | `/reports` |
| Roles | Owner, Finance, Managers |
| API | GET /reports/catalog; POST /report-jobs; GET /report-jobs/{id} |
| Command/endpoint set | CTL-08..10 |
| Data | report_jobs, attachments, reporting views |
| Canonical states | Ready; Queued; Running; Completed; Failed; Stale data |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-RPT-01-01 | P0 | Authorized load | A user with role Owner, Finance, Managers and permitted context is authenticated | The user opens /reports | Catalog shows only permitted reports with parameter schema, scope, expected freshness, job history, status, and download authorization. | UI/API snapshot |
| AC-RPT-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /reports | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-RPT-01-03 | P0 | Primary happy path | A permitted user selects a report and valid scoped parameters. | The user previews where supported or queues an export and later downloads it. | A reproducible job records parameters and as_of; result is role-redacted, scoped, hashable, and downloadable via short-lived authorization. | End-to-end evidence |
| AC-RPT-01-04 | P0 | Validation and business exception | Invalid range/scope, unauthorized report/field, excessive synchronous request, expired link, or failed job shows a stable state without broadening data. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-RPT-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Retry with the same key returns the same job; source freshness changes create a new job/as_of rather than mutating old evidence. | Concurrency/idempotency assertions |
| AC-RPT-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Parameters follow logical order, progress is announced, tables/charts have text alternatives, and mobile shows job cards. | Responsive/a11y walkthrough |

### AUD-01 - Audit and Reconciliation

| Trace | Locked Mapping |
|---|---|
| Route | `/admin/audit` |
| Roles | Auditor, Owner, IT |
| API | GET /audit-logs; POST /reconciliation-runs; GET /reconciliation-runs/{id}; GET /events |
| Command/endpoint set | CTL-07, CTL-11..13 |
| Data | audit_logs, reconciliation_runs, outbox_events, ledgers and balance caches |
| Canonical states | No findings; Mismatch; Running; Completed; Restricted field |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-AUD-01-01 | P0 | Authorized load | A user with role Auditor, Owner, IT and permitted context is authenticated | The user opens /admin/audit | Audit/reconciliation view exposes scoped redacted events, filters, request/correlation trace, immutable findings, status, and evidence export. | UI/API snapshot |
| AC-AUD-01-02 | P0 | Permission and scope boundary | The actor lacks a required permission or effective scope, including a direct API attempt | The actor opens or acts on /admin/audit | The UI exposes no hidden data/action and the API returns FORBIDDEN, SCOPE_FORBIDDEN, or scoped not-found with no business write | Negative role/scope test |
| AC-AUD-01-03 | P0 | Primary happy path | An auditor/owner/IT user has explicit permission for the selected company and data class. | The user filters audit, starts a reconciliation, opens findings, or exports redacted evidence. | Run is asynchronous and immutable; findings identify ledger/cache/document differences without changing source records. | End-to-end evidence |
| AC-AUD-01-04 | P0 | Validation and business exception | Unauthorized sensitive field, invalid scope/range, tampered audit chain, concurrent run restriction, or hidden entity is handled without leakage. | The user submits or continues the affected flow | The UI maps field/rule errors to guidance, preserves safe input, disables unsafe continuation, and the server commits no partial effect | Boundary/negative test |
| AC-AUD-01-05 | P0 | Conflict, retry, and history | A stale version, duplicate submission, timeout, or concurrent actor affects the same resource | The user reloads/retries or the second action reaches the API | Retry returns the same run; remediation creates a separately authorized transaction and keeps before/after reconciliation evidence. | Concurrency/idempotency assertions |
| AC-AUD-01-06 | P1 | Responsive and accessible | The screen is used by keyboard and assistive technology at its locked minimum viewport | The complete primary flow and error recovery are performed | Large result sets remain keyboard/filter accessible, severity has text labels, and export clearly states scope and redaction. | Responsive/a11y walkthrough |

## 5 Locked Command and Transaction Acceptance

Empat kriteria untuk setiap command membuktikan success, zero-partial-effect rejection, optimistic concurrency, dan deterministic replay. Database assertions dijalankan dalam transaction-isolated test data.

### CMD-01 - Create sales order

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /sales-orders` |
| Precondition | Active branch; POS has counter; >=1 active sales-enabled SKU/unit; walk-in has no credit |
| Success | 201 DRAFT with server totals, version, approval requirements |
| Atomic writes | sales_orders, items, adjustments, audit_logs, outbox_events |
| Outbox | sales.order.created |
| Rejection | Unknown cross-company reference, invalid qty/unit, client total, or disallowed credit returns validation/business error |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-01-01 | P0 | Allowed transition commits atomically | Active branch; POS has counter; >=1 active sales-enabled SKU/unit; walk-in has no credit | An authorized actor calls POST /sales-orders with current version and a new idempotency key | 201 DRAFT with server totals, version, approval requirements; all writes commit together: sales_orders, items, adjustments, audit_logs, outbox_events; outbox emits sales.order.created | API response plus database trace |
| AC-CMD-01-02 | P0 | Business rejection has zero partial effect | Unknown cross-company reference, invalid qty/unit, client total, or disallowed credit returns validation/business error | The command POST /sales-orders is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-01-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /sales-orders with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-01-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-02 - Confirm sales order

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /sales-orders/{orderId}/confirm` |
| Precondition | DRAFT/RETURNED; current version; pricing, credit, availability, reservation policy evaluable |
| Success | CONFIRMED or PENDING_APPROVAL with reservation/approval reference |
| Atomic writes | sales_orders, stock_reservations, approval_requests if needed, audit_logs, outbox_events |
| Outbox | sales.order.confirmed or approval.requested |
| Rejection | Price/credit/stock/state/version failure prevents reservation and transition |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-02-01 | P0 | Allowed transition commits atomically | DRAFT/RETURNED; current version; pricing, credit, availability, reservation policy evaluable | An authorized actor calls POST /sales-orders/{orderId}/confirm with current version and a new idempotency key | CONFIRMED or PENDING_APPROVAL with reservation/approval reference; all writes commit together: sales_orders, stock_reservations, approval_requests if needed, audit_logs, outbox_events; outbox emits sales.order.confirmed or approval.requested | API response plus database trace |
| AC-CMD-02-02 | P0 | Business rejection has zero partial effect | Price/credit/stock/state/version failure prevents reservation and transition | The command POST /sales-orders/{orderId}/confirm is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-02-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /sales-orders/{orderId}/confirm with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-02-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-03 - Post sales pickup

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /sales-orders/{orderId}/post` |
| Precondition | CONFIRMED/APPROVED PICKUP; payment/credit valid; reservation sufficient |
| Success | POSTED with invoice_id, posting_id, canonical balances |
| Atomic writes | sales invoices/items, inventory posting/ledger, receivable or cash, balances, audit, outbox |
| Outbox | sales.order.posted and sales.invoice.posted |
| Rejection | Wrong fulfillment/state, insufficient reservation, backdate without privilege, or payment failure rolls back all effects |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-03-01 | P0 | Allowed transition commits atomically | CONFIRMED/APPROVED PICKUP; payment/credit valid; reservation sufficient | An authorized actor calls POST /sales-orders/{orderId}/post with current version and a new idempotency key | POSTED with invoice_id, posting_id, canonical balances; all writes commit together: sales invoices/items, inventory posting/ledger, receivable or cash, balances, audit, outbox; outbox emits sales.order.posted and sales.invoice.posted | API response plus database trace |
| AC-CMD-03-02 | P0 | Business rejection has zero partial effect | Wrong fulfillment/state, insufficient reservation, backdate without privilege, or payment failure rolls back all effects | The command POST /sales-orders/{orderId}/post is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-03-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /sales-orders/{orderId}/post with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-03-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-04 - Post payment receipt

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /payment-receipts/{receiptId}/post` |
| Precondition | VERIFIED or direct-post method; lines sum; allocations <= amount; cash session open when cash |
| Success | POSTED with allocation and unallocated balance |
| Atomic writes | receipt/allocations, receivable/deposit ledgers, cash movements, audit, outbox |
| Outbox | payment.receipt.posted |
| Rejection | Unverified reference, line mismatch, over-allocation, duplicate reference, or missing session commits nothing |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-04-01 | P0 | Allowed transition commits atomically | VERIFIED or direct-post method; lines sum; allocations <= amount; cash session open when cash | An authorized actor calls POST /payment-receipts/{receiptId}/post with current version and a new idempotency key | POSTED with allocation and unallocated balance; all writes commit together: receipt/allocations, receivable/deposit ledgers, cash movements, audit, outbox; outbox emits payment.receipt.posted | API response plus database trace |
| AC-CMD-04-02 | P0 | Business rejection has zero partial effect | Unverified reference, line mismatch, over-allocation, duplicate reference, or missing session commits nothing | The command POST /payment-receipts/{receiptId}/post is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-04-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /payment-receipts/{receiptId}/post with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-04-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-05 - Post stock adjustment

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /stock-adjustments/{adjustmentId}/post` |
| Precondition | APPROVED; reason present; non-zero deltas; negative-stock policy satisfied |
| Success | POSTED with inventory_posting_id and updated balances |
| Atomic writes | inventory posting/ledger, balances, adjustment, audit, outbox |
| Outbox | inventory.adjustment.posted |
| Rejection | Unapproved/zero delta/missing reason/disallowed negative stock returns error and preserves balances |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-05-01 | P0 | Allowed transition commits atomically | APPROVED; reason present; non-zero deltas; negative-stock policy satisfied | An authorized actor calls POST /stock-adjustments/{adjustmentId}/post with current version and a new idempotency key | POSTED with inventory_posting_id and updated balances; all writes commit together: inventory posting/ledger, balances, adjustment, audit, outbox; outbox emits inventory.adjustment.posted | API response plus database trace |
| AC-CMD-05-02 | P0 | Business rejection has zero partial effect | Unapproved/zero delta/missing reason/disallowed negative stock returns error and preserves balances | The command POST /stock-adjustments/{adjustmentId}/post is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-05-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /stock-adjustments/{adjustmentId}/post with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-05-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-06 - Dispatch stock transfer

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /stock-transfers/{transferId}/dispatch` |
| Precondition | APPROVED/PICKING; source != destination; valid shipped qty; source stock sufficient |
| Success | SHIPPED/IN_TRANSIT with posting_id |
| Atomic writes | transfer/items, inventory source-to-transit posting/ledger, reservation, balances, audit, outbox |
| Outbox | transfer.dispatched |
| Rejection | Excess ship, wrong state/scope, same location, or insufficient stock prevents any in-transit movement |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-06-01 | P0 | Allowed transition commits atomically | APPROVED/PICKING; source != destination; valid shipped qty; source stock sufficient | An authorized actor calls POST /stock-transfers/{transferId}/dispatch with current version and a new idempotency key | SHIPPED/IN_TRANSIT with posting_id; all writes commit together: transfer/items, inventory source-to-transit posting/ledger, reservation, balances, audit, outbox; outbox emits transfer.dispatched | API response plus database trace |
| AC-CMD-06-02 | P0 | Business rejection has zero partial effect | Excess ship, wrong state/scope, same location, or insufficient stock prevents any in-transit movement | The command POST /stock-transfers/{transferId}/dispatch is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-06-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /stock-transfers/{transferId}/dispatch with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-06-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-07 - Receive stock transfer

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /stock-transfers/{transferId}/receipts` |
| Precondition | IN_TRANSIT/PARTIAL_RECEIVED; destination scope; accepted/rejected/discrepancy reconciles |
| Success | 201 receipt and PARTIAL_RECEIVED/RECEIVED |
| Atomic writes | transfer receipt/items, transit-to-destination/quarantine posting/ledger, transfer cache, balances, audit, outbox |
| Outbox | transfer.received |
| Rejection | Over-receipt, unreconciled quantities, missing discrepancy reason/approval, or wrong warehouse is rejected |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-07-01 | P0 | Allowed transition commits atomically | IN_TRANSIT/PARTIAL_RECEIVED; destination scope; accepted/rejected/discrepancy reconciles | An authorized actor calls POST /stock-transfers/{transferId}/receipts with current version and a new idempotency key | 201 receipt and PARTIAL_RECEIVED/RECEIVED; all writes commit together: transfer receipt/items, transit-to-destination/quarantine posting/ledger, transfer cache, balances, audit, outbox; outbox emits transfer.received | API response plus database trace |
| AC-CMD-07-02 | P0 | Business rejection has zero partial effect | Over-receipt, unreconciled quantities, missing discrepancy reason/approval, or wrong warehouse is rejected | The command POST /stock-transfers/{transferId}/receipts is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-07-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /stock-transfers/{transferId}/receipts with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-07-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-08 - Post goods receipt

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /goods-receipts/{receiptId}/post` |
| Precondition | Approved PO or non-PO approval; accepted+rejected reconciles; tolerance and batch/expiry valid |
| Success | POSTED with posting_id and PO progress |
| Atomic writes | receipt/items, PO receipt cache, inventory posting/ledger, balances, audit, outbox |
| Outbox | purchase.goods_receipt.posted |
| Rejection | Over-tolerance, missing batch/expiry, invalid warehouse, or missing approval commits no stock |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-08-01 | P0 | Allowed transition commits atomically | Approved PO or non-PO approval; accepted+rejected reconciles; tolerance and batch/expiry valid | An authorized actor calls POST /goods-receipts/{receiptId}/post with current version and a new idempotency key | POSTED with posting_id and PO progress; all writes commit together: receipt/items, PO receipt cache, inventory posting/ledger, balances, audit, outbox; outbox emits purchase.goods_receipt.posted | API response plus database trace |
| AC-CMD-08-02 | P0 | Business rejection has zero partial effect | Over-tolerance, missing batch/expiry, invalid warehouse, or missing approval commits no stock | The command POST /goods-receipts/{receiptId}/post is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-08-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /goods-receipts/{receiptId}/post with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-08-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-09 - Post supplier invoice

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /supplier-invoices/{invoiceId}/post` |
| Precondition | Unique supplier invoice; 3-way match complete; variance within tolerance or approved |
| Success | POSTED with payable balance |
| Atomic writes | supplier invoice/items, payable_ledger, audit, outbox |
| Outbox | supplier.invoice.posted |
| Rejection | Duplicate supplier invoice, match failure, variance without approval, or wrong state commits no payable and never changes stock |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-09-01 | P0 | Allowed transition commits atomically | Unique supplier invoice; 3-way match complete; variance within tolerance or approved | An authorized actor calls POST /supplier-invoices/{invoiceId}/post with current version and a new idempotency key | POSTED with payable balance; all writes commit together: supplier invoice/items, payable_ledger, audit, outbox; outbox emits supplier.invoice.posted | API response plus database trace |
| AC-CMD-09-02 | P0 | Business rejection has zero partial effect | Duplicate supplier invoice, match failure, variance without approval, or wrong state commits no payable and never changes stock | The command POST /supplier-invoices/{invoiceId}/post is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-09-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /supplier-invoices/{invoiceId}/post with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-09-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-10 - Complete delivery

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /delivery-orders/{deliveryId}/complete` |
| Precondition | OUT_FOR_DELIVERY/PARTIAL_DELIVERED; open attempt; POD policy; delivered <= dispatched; COD reconciles |
| Success | DELIVERED/PARTIAL_DELIVERED with POD id |
| Atomic writes | attempt, POD, delivery items, transit posting, invoice/receivable as applicable, COD handover link, audit, outbox |
| Outbox | delivery.completed |
| Rejection | Missing/invalid POD, excess delivery, COD mismatch, stale attempt, or wrong driver commits no completion |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-10-01 | P0 | Allowed transition commits atomically | OUT_FOR_DELIVERY/PARTIAL_DELIVERED; open attempt; POD policy; delivered <= dispatched; COD reconciles | An authorized actor calls POST /delivery-orders/{deliveryId}/complete with current version and a new idempotency key | DELIVERED/PARTIAL_DELIVERED with POD id; all writes commit together: attempt, POD, delivery items, transit posting, invoice/receivable as applicable, COD handover link, audit, outbox; outbox emits delivery.completed | API response plus database trace |
| AC-CMD-10-02 | P0 | Business rejection has zero partial effect | Missing/invalid POD, excess delivery, COD mismatch, stale attempt, or wrong driver commits no completion | The command POST /delivery-orders/{deliveryId}/complete is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-10-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /delivery-orders/{deliveryId}/complete with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-10-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-11 - Receive sales return

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /sales-returns/{returnId}/receive` |
| Precondition | APPROVED; received <= approved; valid receiving warehouse |
| Success | RECEIVED/PARTIAL_RECEIVED with inventory posting id |
| Atomic writes | return items, external-to-quarantine posting/ledger, balances, audit, outbox |
| Outbox | sales.return.received |
| Rejection | Over-receipt, wrong state/warehouse, or invalid condition is rejected; receipt never implies refund |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-11-01 | P0 | Allowed transition commits atomically | APPROVED; received <= approved; valid receiving warehouse | An authorized actor calls POST /sales-returns/{returnId}/receive with current version and a new idempotency key | RECEIVED/PARTIAL_RECEIVED with inventory posting id; all writes commit together: return items, external-to-quarantine posting/ledger, balances, audit, outbox; outbox emits sales.return.received | API response plus database trace |
| AC-CMD-11-02 | P0 | Business rejection has zero partial effect | Over-receipt, wrong state/warehouse, or invalid condition is rejected; receipt never implies refund | The command POST /sales-returns/{returnId}/receive is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-11-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /sales-returns/{returnId}/receive with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-11-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-12 - Settle sales return

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /sales-returns/{returnId}/settlements` |
| Precondition | Return received/disposition approved; type valid; amount <= approved remaining; cash session if cash |
| Success | 201 settlement with remaining balance |
| Atomic writes | settlement, payment/deposit/receivable ledger or replacement order, cash movement if needed, audit, outbox |
| Outbox | sales.return.settled |
| Rejection | Over-settlement, unsupported type, cash without session/permission, or premature settlement commits nothing |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-12-01 | P0 | Allowed transition commits atomically | Return received/disposition approved; type valid; amount <= approved remaining; cash session if cash | An authorized actor calls POST /sales-returns/{returnId}/settlements with current version and a new idempotency key | 201 settlement with remaining balance; all writes commit together: settlement, payment/deposit/receivable ledger or replacement order, cash movement if needed, audit, outbox; outbox emits sales.return.settled | API response plus database trace |
| AC-CMD-12-02 | P0 | Business rejection has zero partial effect | Over-settlement, unsupported type, cash without session/permission, or premature settlement commits nothing | The command POST /sales-returns/{returnId}/settlements is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-12-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /sales-returns/{returnId}/settlements with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-12-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-13 - Close cash session

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /cash-sessions/{sessionId}/close` |
| Precondition | OPEN/CLOSING; all movements posted; count supplied; reason/note per variance policy |
| Success | CLOSED or PENDING_APPROVAL with expected, actual, variance |
| Atomic writes | cash count/variance/session, approval request if needed, audit, outbox |
| Outbox | cash.session.closed or approval.requested |
| Rejection | Missing/unbalanced count, open movement, missing reason, or wrong counter/actor leaves session open |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-13-01 | P0 | Allowed transition commits atomically | OPEN/CLOSING; all movements posted; count supplied; reason/note per variance policy | An authorized actor calls POST /cash-sessions/{sessionId}/close with current version and a new idempotency key | CLOSED or PENDING_APPROVAL with expected, actual, variance; all writes commit together: cash count/variance/session, approval request if needed, audit, outbox; outbox emits cash.session.closed or approval.requested | API response plus database trace |
| AC-CMD-13-02 | P0 | Business rejection has zero partial effect | Missing/unbalanced count, open movement, missing reason, or wrong counter/actor leaves session open | The command POST /cash-sessions/{sessionId}/close is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-13-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /cash-sessions/{sessionId}/close with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-13-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

### CMD-14 - Act on approval

| Contract | Locked Value |
|---|---|
| Endpoint | `POST /approval-requests/{approvalId}/actions` |
| Precondition | PENDING/IN_REVIEW; current step role/scope; maker-checker; comment for reject/return |
| Success | 201 action plus updated approval and subject states |
| Atomic writes | approval action/request, subject state, audit, outbox |
| Outbox | approval.action.recorded |
| Rejection | Wrong step/scope, self-approval, missing comment, stale/completed/expired request appends no decision |

| ID | P | Scenario | Given | When | Then | Evidence |
|---|---|---|---|---|---|---|
| AC-CMD-14-01 | P0 | Allowed transition commits atomically | PENDING/IN_REVIEW; current step role/scope; maker-checker; comment for reject/return | An authorized actor calls POST /approval-requests/{approvalId}/actions with current version and a new idempotency key | 201 action plus updated approval and subject states; all writes commit together: approval action/request, subject state, audit, outbox; outbox emits approval.action.recorded | API response plus database trace |
| AC-CMD-14-02 | P0 | Business rejection has zero partial effect | Wrong step/scope, self-approval, missing comment, stale/completed/expired request appends no decision | The command POST /approval-requests/{approvalId}/actions is submitted | The stable error identifies the rule/field where safe; status, ledger, cache, audit success record, and outbox remain unchanged | Negative test plus before/after rows |
| AC-CMD-14-03 | P0 | Stale version is rejected | The resource changed after the client read its version | The client calls POST /approval-requests/{approvalId}/actions with the stale expected_version | VERSION_CONFLICT is returned, the current resource can be reloaded, and no command write/event is committed | Concurrent transaction test |
| AC-CMD-14-04 | P0 | Replay is deterministic | The first command committed but its response was lost | The identical request is retried with the same idempotency key, then the key is reused with a changed body | The identical retry returns the original response/resource IDs; the changed body returns IDEMPOTENCY_CONFLICT; neither creates extra writes/events | Idempotency row and row-count assertion |

## 6 State Transition Coverage

| Resource | From | Action | To | Permission |
|---|---|---|---|---|
| sales_orders | DRAFT | confirm | CONFIRMED or PENDING_APPROVAL | sales.order.confirm |
| sales_orders | CONFIRMED/APPROVED | post | POSTED | sales.order.post |
| sales_orders | DRAFT/CONFIRMED/APPROVED | cancel | CANCELLED | sales.order.cancel |
| sales_orders | POSTED | void | VOID | sales.order.void |
| payment_receipts | DRAFT/PENDING_VERIFICATION | verify | VERIFIED | payment.receipt.verify |
| payment_receipts | VERIFIED | post | POSTED | payment.receipt.post |
| payment_receipts | POSTED | reverse | REVERSED | payment.receipt.reverse |
| stock_opnames | DRAFT/COUNTING | count/review | COUNTING/REVIEW/PENDING_APPROVAL | inventory.opname.count/review |
| stock_opnames | APPROVED | post | POSTED | inventory.opname.post |
| stock_transfers | DRAFT/REQUESTED/APPROVED/PICKING | request/approve/dispatch | REQUESTED/APPROVED/IN_TRANSIT | transfer.* |
| stock_transfers | IN_TRANSIT/PARTIAL_RECEIVED | receive/complete | PARTIAL_RECEIVED/RECEIVED/COMPLETED | transfer.receive/complete |
| goods_receipts | DRAFT/PENDING_APPROVAL | post | POSTED | purchase.receipt.post |
| delivery_orders | WAITING/PREPARING/READY | ready/dispatch | READY/OUT_FOR_DELIVERY | delivery.prepare/dispatch |
| delivery_orders | OUT_FOR_DELIVERY/PARTIAL_DELIVERED | complete | PARTIAL_DELIVERED/DELIVERED | delivery.complete |
| sales_returns | DRAFT/REQUESTED/APPROVED/RECEIVED | approve/receive/settle | APPROVED/PARTIAL_RECEIVED/RECEIVED/SETTLED | return.sales.* |
| cash_sessions | OPEN/CLOSING | close | PENDING_APPROVAL/CLOSED | cash.session.close |
| approval_requests | PENDING/IN_REVIEW | act | APPROVED/REJECTED/RETURNED/CANCELLED | approval.action.create |

Untuk setiap baris: state asal yang sah harus mencapai tepat state tujuan; seluruh state asal lain harus menghasilkan STATE_CONFLICT; generic PATCH status harus gagal; transition, audit, subject/ledger, dan outbox harus berada dalam transaction boundary yang sama.

## 7 Complete Screen Inventory Inheritance

Layar yang belum digambar detail tetap wajib mengikuti AC-GEN-001..036, role/scope matrix, universal UI states, responsive contract, dan kriteria modul/command yang dirujuk.

### Authentication and Home

| ID | Screen | Route | Roles | Inherited Acceptance |
|---|---|---|---|---|
| AUTH-01 | Login | /login | Public | AC-GEN + detailed/module/command criteria |
| AUTH-02 | MFA Challenge | /mfa | Authenticated challenge | AC-GEN + detailed/module/command criteria |
| CTX-01 | Context Selector | /select-context | Authenticated | AC-GEN + detailed/module/command criteria |
| HOME-01 | Role Dashboard | / | All users | AC-GEN + detailed/module/command criteria |
| HOME-02 | Notifications | /notifications | All users | AC-GEN + detailed/module/command criteria |
| HOME-03 | My Profile | /profile | All users | AC-GEN + detailed/module/command criteria |

### Sales and Payments

| ID | Screen | Route | Roles | Inherited Acceptance |
|---|---|---|---|---|
| POS-01 | POS Checkout | /pos | Cashier/Sales | AC-GEN + detailed/module/command criteria |
| POS-02 | Payment Modal | /pos#payment | Cashier | AC-GEN + detailed/module/command criteria |
| POS-03 | Delivery Setup | /pos#delivery | Cashier/Sales | AC-GEN + detailed/module/command criteria |
| SAL-01 | Sales Order List | /sales/orders | Sales | AC-GEN + detailed/module/command criteria |
| SAL-02 | Sales Order Detail | /sales/orders/{id} | Sales/Supervisor | AC-GEN + detailed/module/command criteria |
| PAY-01 | Payment Receipt | /payments/receipts/{id} | Cashier/Finance | AC-GEN + detailed/module/command criteria |
| PAY-02 | Receipt List | /payments/receipts | Finance | AC-GEN + detailed/module/command criteria |
| REC-01 | Receivable Aging | /finance/receivables | Finance/Owner | AC-GEN + detailed/module/command criteria |
| REC-02 | Customer Ledger | /finance/receivables/customers/{id} | Finance | AC-GEN + detailed/module/command criteria |

### Inventory and Transfer

| ID | Screen | Route | Roles | Inherited Acceptance |
|---|---|---|---|---|
| INV-01 | Stock Balance and Ledger | /inventory/stock | Warehouse/Sales | AC-GEN + detailed/module/command criteria |
| INV-02 | Stock Opname Count | /inventory/opnames/{id} | Warehouse | AC-GEN + detailed/module/command criteria |
| INV-03 | Stock Adjustment | /inventory/adjustments/{id} | Warehouse/Supervisor | AC-GEN + detailed/module/command criteria |
| INV-04 | Reservation Monitor | /inventory/reservations | Warehouse/Sales | AC-GEN + detailed/module/command criteria |
| TRF-01 | Transfer Detail | /inventory/transfers/{id} | Warehouse | AC-GEN + detailed/module/command criteria |
| TRF-02 | Transfer List | /inventory/transfers | Warehouse | AC-GEN + detailed/module/command criteria |
| TRF-03 | Transfer Receive | /inventory/transfers/{id}/receive | Destination Warehouse | AC-GEN + detailed/module/command criteria |

### Purchasing and Payables

| ID | Screen | Route | Roles | Inherited Acceptance |
|---|---|---|---|---|
| PREQ-01 | Purchase Request | /purchasing/requests/{id} | Requester/Purchasing | AC-GEN + detailed/module/command criteria |
| PUR-01 | Purchase Order Detail | /purchasing/orders/{id} | Purchasing/Owner | AC-GEN + detailed/module/command criteria |
| PUR-02 | Goods Receipt | /purchasing/goods-receipts/{id} | Warehouse/Purchasing | AC-GEN + detailed/module/command criteria |
| PUR-03 | Supplier Return | /purchasing/returns/{id} | Purchasing/Warehouse | AC-GEN + detailed/module/command criteria |
| PAYB-01 | Supplier Invoice | /finance/payables/{id} | Finance/Purchasing | AC-GEN + detailed/module/command criteria |
| PAYB-02 | Payable Aging | /finance/payables | Finance | AC-GEN + detailed/module/command criteria |
| PAYB-03 | Supplier Payment | /finance/supplier-payments/{id} | Finance | AC-GEN + detailed/module/command criteria |

### Delivery, Returns, and Cash

| ID | Screen | Route | Roles | Inherited Acceptance |
|---|---|---|---|---|
| DLV-01 | Delivery Planning Board | /delivery | Logistics/Warehouse | AC-GEN + detailed/module/command criteria |
| DLV-02 | Driver Delivery Task | /m/deliveries/{id} | Driver | AC-GEN + detailed/module/command criteria |
| DLV-03 | Delivery Detail | /delivery/{id} | Logistics | AC-GEN + detailed/module/command criteria |
| RET-01 | Sales Return Case | /returns/sales/{id} | Service/Warehouse/Finance | AC-GEN + detailed/module/command criteria |
| RET-02 | Return Inspection | /returns/sales/{id}/inspection | Warehouse | AC-GEN + detailed/module/command criteria |
| CSH-01 | Cash Session | /cash/sessions/{id} | Cashier/Supervisor | AC-GEN + detailed/module/command criteria |
| CSH-02 | Cash Handover | /cash/handovers/{id} | Cashier/Supervisor | AC-GEN + detailed/module/command criteria |

### Master, Administration, and Control

| ID | Screen | Route | Roles | Inherited Acceptance |
|---|---|---|---|---|
| APR-01 | Approval Inbox and Detail | /approvals | Approver | AC-GEN + detailed/module/command criteria |
| MST-01 | Product SKU Unit | /master/products/{id} | Master Data | AC-GEN + detailed/module/command criteria |
| MST-02 | Customer Profile | /master/customers/{id} | Sales/Finance/Master Data | AC-GEN + detailed/module/command criteria |
| MST-03 | Supplier Profile | /master/suppliers/{id} | Purchasing/Master Data | AC-GEN + detailed/module/command criteria |
| MST-04 | Pricing and Tax | /master/pricing | Owner/Finance | AC-GEN + detailed/module/command criteria |
| MST-05 | Reference Data | /master/reference | Master Data | AC-GEN + detailed/module/command criteria |
| ADM-01 | Users Roles Permissions Scopes | /admin/access | Admin/Owner | AC-GEN + detailed/module/command criteria |
| ADM-02 | Branches Warehouses Counters | /admin/organization | Admin/Owner | AC-GEN + detailed/module/command criteria |
| ADM-03 | Policies Sequences Reasons | /admin/policies | Admin/Owner | AC-GEN + detailed/module/command criteria |
| RPT-01 | Report Center | /reports | Owner/Managers | AC-GEN + detailed/module/command criteria |
| AUD-01 | Audit and Reconciliation | /admin/audit | Auditor/Owner/IT | AC-GEN + detailed/module/command criteria |

## 8 UAT Data and Execution Matrix

| ID | Seed / Persona | Coverage |
|---|---|---|
| ORG-A | Company A with branches A1/A2, warehouses sellable/quarantine, two counters | Positive and cross-scope tests |
| ORG-B | Separate Company B with similar codes | Cross-tenant negative tests |
| USR-01 | Owner with cross-module scope | Owner dashboards, approvals, reports |
| USR-02 | Cashier counter A1 with open/closed session variants | POS, payment, cash |
| USR-03 | Sales A1 without cost visibility | Orders/customer/read masking |
| USR-04 | Warehouse source A1 and receiver A2 as separate actors | Stock, transfer, receipt |
| USR-05 | Purchasing and Finance as separate maker/checker actors | PO, supplier invoice/payment |
| USR-06 | Logistics planner and assigned/unassigned drivers | Delivery scope/POD/offline |
| USR-07 | Approver plus a maker prohibited from self-approval | Approval policy |
| USR-08 | Admin with delegated access ceiling; auditor read-only | IAM and audit |
| SKU-01 | Active stocked SKU with base and alternate unit conversion | Normal sales/purchase/stock |
| SKU-02 | Inactive SKU; duplicate barcode candidate; batch/expiry-required SKU | Master and validation |
| STK-01 | Sufficient, exact, zero, low, reserved, in-transit, and negative-policy stock | Boundary and concurrency |
| CUS-01 | Walk-in, cash customer, credit customer below/at/over limit | Pricing, credit, receivable |
| SUP-01 | Supplier with unique and duplicate invoice references | 3-way match and payable |
| PAY-01 | Cash, bank/evidence-required, mixed tender, over-allocation cases | Payment and cash |
| CFG-SNAP | Effective-dated snapshot of all 28 CONFIG values | Parameterized expected results |

### Mandatory Boundary Values

- Quantity: 0, minimum precision, exact available, available + minimum precision, partial, and maximum configured.
- Money: 0, minimum currency unit, threshold - 1 unit, threshold, threshold + 1 unit, rounding boundary, and mixed tender.
- Dates: period boundary, timezone day boundary, expiry, authorized/unauthorized backdate, and cutover timestamp.
- Collections: empty, 1, default page, max page, >max page, concurrent insert, and deleted/hidden row.
- Files: zero/oversize, allowed/disallowed MIME, wrong hash, malware failure, expired URL, and unauthorized parent.
- State/version: every valid transition, every invalid source state, stale version, same-key/same-body, and same-key/different-body.

## 9 CONFIG Register and Parameterized Acceptance

| ID | Parameter | Baseline / Test Variable | Owner |
|---|---|---|---|
| CFG-01 | Negative stock | Default false; scoped policy | Owner + Operations |
| CFG-02 | Discount/minimum price approval | Branch/role/amount/percent threshold | Owner |
| CFG-03 | Reservation timing and expiry | Confirmation/payment timing and expiry minutes | Sales + Warehouse |
| CFG-04 | Costing method | Weighted average baseline; final policy | Owner + Finance |
| CFG-05 | Non-PO receipt | Branch/value threshold | Owner + Purchasing |
| CFG-06 | Partial payment vs delivery release | Customer type/approval policy | Finance + Sales |
| CFG-07 | Cash reopen role/window | Roles, maximum hours, approval | Owner + Finance |
| CFG-08 | Retention | Transactions, attachments, audit, exports, idempotency | Owner + Legal |
| CFG-09 | Payment integrations | Selected gateway/bank adapters | Finance + IT |
| CFG-10 | Pilot/opening balance date | Branch/warehouse/cutover timestamp | Owner + Project |
| CFG-11 | Tax inclusive/exclusive | Default and override | Finance |
| CFG-12 | Receipt tolerance | Over/short/price variance thresholds | Purchasing + Finance |
| CFG-13 | Cash variance tolerance | Amount/percent by counter | Finance |
| CFG-14 | Proof of delivery | Photo/signature/GPS/recipient requirements | Logistics |
| API-CFG-01 | Access token lifetime | 15 minute baseline | Identity + IT |
| API-CFG-02 | Refresh token lifetime | 30 day rotating-family baseline | Identity + IT |
| API-CFG-03 | Interactive rate limit | 300 requests/user/minute baseline | IT |
| API-CFG-04 | POS burst limit | 120 commands/counter/minute baseline | Operations + IT |
| API-CFG-05 | Idempotency retention | >=7 days, aligned with retry window | IT + Finance |
| API-CFG-06 | Page size | Default 25, maximum 100 | Product + IT |
| API-CFG-07 | Bulk master rows | 500/request baseline | Master Data + IT |
| API-CFG-08 | Report threshold | File export always async | Reporting + IT |
| API-CFG-09 | Attachment limits | MIME/size per classification | IT + Legal |
| API-CFG-10 | Signed URL lifetime | 5 minute baseline | IT |
| API-CFG-11 | Event retention | Aligned with outbox retention | Integration + IT |
| API-CFG-12 | Backdate privilege window | Per module/role | Owner + Finance |
| API-CFG-13 | Client timeout/retry | 10s read, 30s command, safe/idempotent only | IT |
| API-CFG-14 | Deprecation notice | >=90 days for non-security changes | Product + IT |

A test dependent on CONFIG must record configuration ID, effective value, effective time, approver, and expected boundary. Changing a value invalidates only dependent evidence, not locked state names, permission semantics, transaction boundaries, or error contract. Pilot sign-off cannot proceed while a P0-dependent value has no approved effective snapshot.

## 10 Defect, Exception, and Retest Policy

| Severity | Definition | Disposition |
|---|---|---|
| Critical | Security boundary bypass, duplicate/imbalanced financial or stock posting, unrecoverable data loss | Release blocked; immediate triage |
| High | Core P0 flow cannot complete, incorrect permission/state/amount, missing audit/outbox | Release blocked unless fixed and retested |
| Medium | P1 operational exception or accessibility failure with constrained workaround | Owner-approved exception with expiry |
| Low | Non-blocking presentation/convenience issue outside integrity | Backlog with target release |

Every failed criterion creates a defect linked to criterion ID, build, environment, data snapshot, request_id, expected/actual, reproduction, severity, owner, and retest evidence. A code or CONFIG change requires rerun of the failed test plus impacted traceability set; a waived P1 requires explicit risk acceptance and expiry.

## 11 Acceptance Gate

| ID | Locked Criterion | Evidence |
|---|---|---|
| AC-GATE-01 | All 36 cross-cutting criteria executed; every P0 passes | Test management export |
| AC-GATE-02 | All 25 detailed wireframes have six criteria and approved evidence | Screen trace index |
| AC-GATE-03 | All 47 inventoried screens inherit the applicable global and module criteria | Inventory coverage review |
| AC-GATE-04 | All 14 locked commands pass success, rejection, version, and idempotency tests | Command suite |
| AC-GATE-05 | All locked state transitions pass; generic PATCH status mutation fails | State matrix suite |
| AC-GATE-06 | Role, permission, company, branch, warehouse, counter, and assignment boundaries pass | Security matrix |
| AC-GATE-07 | Every posting scenario has zero ledger/cache/document reconciliation difference | Reconciliation evidence |
| AC-GATE-08 | Fault injection proves atomic rollback for each posting family | Transaction test report |
| AC-GATE-09 | Reversal/void/reopen preserves immutable origin and audit history | History trace |
| AC-GATE-10 | Attachments, reports, and exports pass parent authorization and redaction | Privacy evidence |
| AC-GATE-11 | POS 1024x768 and driver 360x640 primary flows pass | Responsive recordings |
| AC-GATE-12 | Keyboard, focus, labels, errors, non-color state, and target size pass | Accessibility report |
| AC-GATE-13 | Performance targets pass on pilot-like volume and concurrency | Load report |
| AC-GATE-14 | Request IDs correlate UI/API/audit/outbox and support runbook | Observability trace |
| AC-GATE-15 | Each CONFIG value has owner, effective value, date, and dependent rerun evidence | Configuration register |
| AC-GATE-16 | No open Critical/High defect; Medium exceptions have owner, expiry, and rollback/workaround | Defect register |
| AC-GATE-17 | UAT evidence identifies build, data snapshot, actor, time, request/resource/posting IDs | Evidence index |
| AC-GATE-18 | Owner and module representatives sign the release recommendation | Sign-off record |

## 12 Handoff to PRD Final

Acceptance Criteria v0.1 dinyatakan locked setelah gate di atas disetujui. PRD Final harus merujuk criterion ID tanpa menulis ulang state, endpoint, field/database source of truth, role/scope, atau transaction boundary. Setiap perubahan pasca-lock wajib memakai change request dengan dampak ke Business Rules, Database, API, Wireframe, test data, migration, dan rollback.
