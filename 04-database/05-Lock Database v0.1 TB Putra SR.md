# Lock Database v0.1

## TB Putra SR Unified Retail and Distribution System

**Status:** DATABASE LOCKED v0.1  
**Tanggal:** 11 September 2026  
**Database:** PostgreSQL-compatible relational database  
**Tahap berikutnya:** Lock API

## 1 Ringkasan Keputusan

Dokumen ini mengunci model data logis dan fisik untuk modul Organization, Master Data, Sales/POS, Payment, Receivable, Inventory, Transfer, Purchasing, Payable, Delivery, Return, Daily Cash, Approval, Audit, Integration, dan Reporting. Struktur ini menjadi kontrak sumber data untuk tahap Lock API.

Nilai threshold bisnis yang belum disetujui tidak mengubah struktur database. Nilai tersebut disimpan sebagai konfigurasi efektif bertanggal dan approval policy. General ledger penuh tidak termasuk scope v0.1; database menyediakan sub-ledger operasional dan titik integrasi untuk sistem akuntansi di masa depan.

| Keputusan | Hasil | Status |
|---|---|---|
| Database engine | PostgreSQL-compatible relational database | LOCKED |
| Primary keys | UUID generated once; business numbers remain alternate keys | LOCKED |
| Tenant boundary | company_id on every business table; branch and warehouse scope where applicable | LOCKED |
| Time | timestamptz stored in UTC; displayed in Asia/Jakarta by default | LOCKED |
| Money | numeric(19,2); no floating point | LOCKED |
| Quantity | numeric(19,4) in base unit; conversion factor numeric(19,8) | LOCKED |
| Inventory truth | inventory_ledger; stock_balances is rebuildable cache | LOCKED |
| Financial truth | receivable, payable, deposit, and cash sub-ledgers | LOCKED |
| Posted data | immutable; corrections use reversal or compensating transaction | LOCKED |
| Business thresholds | stored as effective-dated configuration and approval policy | CONFIG |
| General ledger | not implemented in v0.1; expose integration boundary for future accounting | OUT OF SCOPE |

## 2 Konvensi Global

- Semua identifier internal memakai UUID. Nomor dokumen adalah alternate key dan tidak dipakai sebagai foreign key.
- Semua timestamp memakai `timestamptz`, disimpan dalam UTC, dan ditampilkan dalam zona waktu organisasi.
- Nilai uang memakai `numeric(19,2)`, quantity base memakai `numeric(19,4)`, conversion memakai `numeric(19,8)`, dan unit cost memakai `numeric(19,6)`.
- Foreign key lintas perusahaan dilarang. Service dan constraint harus memastikan seluruh parent berada dalam `company_id` yang sama.
- Master data boleh dinonaktifkan dan hanya dapat soft delete jika belum pernah direferensikan. Transaksi posted, ledger, approval action, dan audit log tidak boleh dihapus.
- Posted transaction dikoreksi dengan reversal atau compensating transaction. Field snapshot pada line item dipertahankan untuk audit historis.
- Semua tabel mutable memakai `version_no` untuk optimistic concurrency control.
- Semua command posting eksternal memakai idempotency key.

## 3 ERD Tingkat Domain

```mermaid
flowchart LR
  ORG[Organization and Access] --> MASTER[Master Data]
  MASTER --> SALES[Sales and POS]
  MASTER --> PURCHASE[Purchasing]
  SALES --> PAYMENT[Payments and Receivables]
  SALES --> DELIVERY[Delivery and Returns]
  SALES --> INVENTORY[Inventory Ledger]
  PURCHASE --> INVENTORY
  PURCHASE --> PAYABLE[Payables]
  INVENTORY --> TRANSFER[Inter-branch Transfer]
  PAYMENT --> CASH[Daily Cash]
  ORG --> APPROVAL[Approval and Audit]
  SALES --> APPROVAL
  PURCHASE --> APPROVAL
  INVENTORY --> APPROVAL
  APPROVAL --> REPORTING[Reporting Layer]
  CASH --> REPORTING
  TRANSFER --> REPORTING
```

## 4 Canonical Source of Truth

| Data | Tabel Canonical | Pemilik |
|---|---|---|
| Product identity and units | products, product_skus, sku_units | Master Data |
| Selling price | price_lists, price_list_items | Master Data with effective dates |
| Customer credit terms | customer_credit_profiles | Finance owner |
| Stock quantity | inventory_ledger | Inventory posting service |
| Available stock | stock_balances minus active stock_reservations | Rebuildable calculation |
| Customer receivable | receivable_ledger | Payment and invoice posting |
| Supplier payable | payable_ledger | Supplier invoice and payment posting |
| Customer deposit | customer_deposit_ledger | Payment and return settlement |
| Cash expected | cash_movements grouped by cash_session_id | Daily Cash |
| Approval history | approval_requests, approval_actions | Approval service |
| Record change history | audit_logs | Audit service |
| Report totals | read-only views or materialized views over canonical tables | Reporting layer |

## 5 Common Column Profiles

Setiap tabel memakai satu profile di bawah. Field profile ditambah field khusus pada data dictionary menghasilkan daftar field final tabel.

### Profile ROOT

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Generated once; never reused |
| version_no | integer | NO | DEFAULT 1 | Optimistic locking |
| created_at | timestamptz | NO | DEFAULT now() | UTC storage |
| created_by | uuid | YES | FK users.id | Nullable only during bootstrap |
| updated_at | timestamptz | NO | DEFAULT now() | Updated on every mutation |
| updated_by | uuid | YES | FK users.id | Actor of latest change |

### Profile MASTER

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Generated once; never reused |
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| active | boolean | NO | DEFAULT true | Inactive blocks new usage |
| version_no | integer | NO | DEFAULT 1 | Optimistic locking |
| created_at | timestamptz | NO | DEFAULT now() | UTC storage |
| created_by | uuid | NO | FK users.id | Maker |
| updated_at | timestamptz | NO | DEFAULT now() | Latest change time |
| updated_by | uuid | YES | FK users.id | Latest editor |
| deleted_at | timestamptz | YES |  | Soft delete only when unreferenced |

### Profile TXN_BRANCH

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Stable transaction identifier |
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| branch_id | uuid | NO | FK branches.id | Owning branch |
| document_no | varchar(64) | NO |  | Unique per company, type, and branch |
| status | varchar(32) | NO |  | CHECK against state catalog |
| version_no | integer | NO | DEFAULT 1 | Optimistic locking |
| created_at | timestamptz | NO | DEFAULT now() | UTC storage |
| created_by | uuid | NO | FK users.id | Maker |
| updated_at | timestamptz | NO | DEFAULT now() | Latest change time |
| updated_by | uuid | YES | FK users.id | Latest editor |
| posted_at | timestamptz | YES |  | Set once when posted |
| posted_by | uuid | YES | FK users.id | Poster |
| cancelled_at | timestamptz | YES |  | No hard delete after posting |
| cancelled_by | uuid | YES | FK users.id | Cancellation actor |
| cancel_reason_code_id | uuid | YES | FK reason_codes.id | Mandatory for cancellation or void |

### Profile TXN_COMPANY

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Stable transaction identifier |
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| document_no | varchar(64) | NO |  | Unique per company and document type |
| status | varchar(32) | NO |  | CHECK against state catalog |
| version_no | integer | NO | DEFAULT 1 | Optimistic locking |
| created_at | timestamptz | NO | DEFAULT now() | UTC storage |
| created_by | uuid | NO | FK users.id | Maker |
| updated_at | timestamptz | NO | DEFAULT now() | Latest change time |
| updated_by | uuid | YES | FK users.id | Latest editor |
| posted_at | timestamptz | YES |  | Set once when posted |
| posted_by | uuid | YES | FK users.id | Poster |

### Profile LINE

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Stable line identifier |
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| line_no | integer | NO |  | Unique inside parent document |
| created_at | timestamptz | NO | DEFAULT now() | UTC storage |

### Profile LEDGER

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Immutable entry identifier |
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| posting_id | uuid | NO |  | Groups atomic ledger entries |
| sequence_no | integer | NO |  | Unique inside posting |
| occurred_at | timestamptz | NO |  | Business effective time |
| created_at | timestamptz | NO | DEFAULT now() | Insertion time |
| created_by | uuid | NO | FK users.id | Posting actor or service identity |

### Profile LINK

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| created_at | timestamptz | NO | DEFAULT now() | Link creation time |
| created_by | uuid | NO | FK users.id | Link creator |

### Profile EVENT

| Field | Type | Nullable | Key or Default | Rule |
|---|---|---|---|---|
| id | uuid | NO | PK | Event identifier |
| company_id | uuid | NO | FK companies.id | Tenant boundary |
| occurred_at | timestamptz | NO |  | Business event time |
| created_at | timestamptz | NO | DEFAULT now() | Persisted time |

## 6 Data Dictionary Final

# Domain Organization and Access

## `companies`

Legal and operating tenant boundary

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(32) | NO | UNIQUE |  |
| name | varchar(160) | NO |  |  |
| tax_number | varchar(64) | YES |  |  |
| timezone | varchar(64) | NO | DEFAULT 'Asia/Jakarta' |  |
| currency_code | char(3) | NO | DEFAULT 'IDR' |  |
| active | boolean | NO | DEFAULT true |  |

**Constraints**

- code unique globally

**Required indexes**

- `active`

## `company_settings`

Versioned business and system configuration

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| setting_key | varchar(96) | NO |  |  |
| value_json | jsonb | NO |  |  |
| effective_from | timestamptz | NO |  |  |
| effective_to | timestamptz | YES |  |  |
| locked | boolean | NO | DEFAULT false |  |

**Constraints**

- unique(company_id, setting_key, effective_from)
- effective_to > effective_from when present

**Required indexes**

- `company_id, setting_key, effective_to`

## `branches`

Store or operating branch

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(32) | NO |  |  |
| name | varchar(160) | NO |  |  |
| phone | varchar(32) | YES |  |  |
| email | varchar(160) | YES |  |  |
| address_json | jsonb | NO |  |  |
| tax_registration_no | varchar(64) | YES |  |  |

**Constraints**

- unique(company_id, code)

**Required indexes**

- `company_id, active`

## `warehouses`

Physical warehouse owned by a branch

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| branch_id | uuid | NO | FK branches.id |  |
| code | varchar(32) | NO |  |  |
| name | varchar(160) | NO |  |  |
| address_json | jsonb | NO |  |  |
| allow_sales_issue | boolean | NO | DEFAULT true |  |

**Constraints**

- unique(company_id, code)
- branch belongs to same company

**Required indexes**

- `branch_id, active`

## `stock_locations`

Physical or virtual inventory bucket

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| branch_id | uuid | YES | FK branches.id |  |
| warehouse_id | uuid | YES | FK warehouses.id |  |
| location_type | varchar(24) | NO |  |  |
| code | varchar(48) | NO |  |  |
| name | varchar(160) | NO |  |  |
| sellable | boolean | NO | DEFAULT false |  |

**Constraints**

- location_type in WAREHOUSE, IN_TRANSIT, QUARANTINE, DAMAGED, RETURN_TO_VENDOR
- unique(company_id, code)
- warehouse_id required only for WAREHOUSE

**Required indexes**

- `company_id, location_type`
- `warehouse_id`

## `counters`

POS counter inside a branch

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| branch_id | uuid | NO | FK branches.id |  |
| code | varchar(32) | NO |  |  |
| name | varchar(96) | NO |  |  |
| default_warehouse_id | uuid | NO | FK warehouses.id |  |

**Constraints**

- unique(company_id, branch_id, code)
- warehouse must belong to branch

**Required indexes**

- `branch_id, active`

## `employees`

Employee profile independent from login account

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| employee_no | varchar(32) | NO |  |  |
| branch_id | uuid | YES | FK branches.id |  |
| full_name | varchar(160) | NO |  |  |
| phone | varchar(32) | YES |  |  |
| job_title | varchar(96) | YES |  |  |
| employment_status | varchar(24) | NO |  |  |

**Constraints**

- unique(company_id, employee_no)

**Required indexes**

- `branch_id, active`
- `full_name`

## `users`

Authenticated user account

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| employee_id | uuid | YES | FK employees.id |  |
| username | varchar(96) | NO |  |  |
| email | varchar(160) | YES |  |  |
| password_hash | text | YES |  |  |
| account_status | varchar(24) | NO |  |  |
| last_login_at | timestamptz | YES |  |  |
| mfa_enabled | boolean | NO | DEFAULT false |  |

**Constraints**

- unique(company_id, lower(username))
- email unique per company when present
- password_hash never exported

**Required indexes**

- `company_id, account_status`

## `roles`

Named bundle of permissions

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(48) | NO |  |  |
| name | varchar(96) | NO |  |  |
| system_role | boolean | NO | DEFAULT false |  |

**Constraints**

- unique(company_id, code)

**Required indexes**

- `company_id, active`

## `permissions`

Canonical action permission catalog

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(96) | NO | UNIQUE |  |
| module | varchar(48) | NO |  |  |
| action | varchar(48) | NO |  |  |
| description | text | NO |  |  |
| sensitive | boolean | NO | DEFAULT false |  |

**Constraints**

- unique(module, action)

**Required indexes**

- `module`

## `user_roles`

Assign roles to users

**Common profile:** `LINK`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| user_id | uuid | NO | FK users.id |  |
| role_id | uuid | NO | FK roles.id |  |
| effective_from | timestamptz | NO | DEFAULT now() |  |
| effective_to | timestamptz | YES |  |  |

**Constraints**

- PK(company_id, user_id, role_id, effective_from)

**Required indexes**

- `user_id, effective_to`

## `role_permissions`

Assign permissions to roles

**Common profile:** `LINK`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| role_id | uuid | NO | FK roles.id |  |
| permission_id | uuid | NO | FK permissions.id |  |
| effect | varchar(8) | NO | DEFAULT 'ALLOW' |  |

**Constraints**

- PK(company_id, role_id, permission_id)
- effect in ALLOW, DENY; DENY wins

**Required indexes**

- `role_id`

## `user_scopes`

Limit a user or role to company, branch, warehouse, or counter

**Common profile:** `LINK`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| user_id | uuid | YES | FK users.id |  |
| role_id | uuid | YES | FK roles.id |  |
| scope_type | varchar(16) | NO |  |  |
| scope_id | uuid | NO |  |  |
| effect | varchar(8) | NO | DEFAULT 'ALLOW' |  |

**Constraints**

- exactly one of user_id or role_id
- scope_type in COMPANY, BRANCH, WAREHOUSE, COUNTER
- unique assignment

**Required indexes**

- `user_id`
- `role_id`
- `scope_type, scope_id`

## `reason_codes`

Controlled reasons for overrides and corrections

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| module | varchar(48) | NO |  |  |
| code | varchar(48) | NO |  |  |
| name | varchar(120) | NO |  |  |
| requires_note | boolean | NO | DEFAULT false |  |
| requires_attachment | boolean | NO | DEFAULT false |  |

**Constraints**

- unique(company_id, module, code)

**Required indexes**

- `module, active`

## `document_sequences`

Concurrency-safe document numbering

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| branch_id | uuid | YES | FK branches.id |  |
| document_type | varchar(48) | NO |  |  |
| prefix_template | varchar(64) | NO |  |  |
| period_pattern | varchar(24) | NO |  |  |
| last_value | bigint | NO | DEFAULT 0 |  |
| reset_policy | varchar(16) | NO |  |  |

**Constraints**

- unique(company_id, branch_id, document_type, period_pattern)
- last_value allocated under row lock

**Required indexes**

- `document_type, branch_id`

## `approval_policies`

Versioned maker-checker and threshold policy

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| module | varchar(48) | NO |  |  |
| action_code | varchar(64) | NO |  |  |
| scope_type | varchar(16) | NO |  |  |
| scope_id | uuid | YES |  |  |
| condition_json | jsonb | NO |  |  |
| effective_from | timestamptz | NO |  |  |
| effective_to | timestamptz | YES |  |  |

**Constraints**

- unique active policy by company, action, scope, effective range

**Required indexes**

- `module, action_code, effective_to`

## `approval_policy_steps`

Ordered approval steps

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| approval_policy_id | uuid | NO | FK approval_policies.id |  |
| step_no | integer | NO |  |  |
| approver_role_id | uuid | YES | FK roles.id |  |
| min_approvals | integer | NO | DEFAULT 1 |  |
| allow_self_approval | boolean | NO | DEFAULT false |  |
| sla_minutes | integer | YES |  |  |

**Constraints**

- unique(approval_policy_id, step_no)
- maker cannot approve when false

**Required indexes**

- `approval_policy_id, step_no`

# Domain Master Data

## `categories`

Unlimited product category hierarchy

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| parent_id | uuid | YES | FK categories.id |  |
| code | varchar(48) | NO |  |  |
| name | varchar(160) | NO |  |  |
| path_cache | text | YES |  |  |

**Constraints**

- unique(company_id, code)
- parent in same company
- no cycles

**Required indexes**

- `parent_id`
- `name`

## `brands`

Product brand catalog

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(48) | NO |  |  |
| name | varchar(160) | NO |  |  |
| description | text | YES |  |  |

**Constraints**

- unique(company_id, code)
- unique(company_id, lower(name))

**Required indexes**

- `name`

## `units`

Measurement unit catalog

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(24) | NO |  |  |
| name | varchar(80) | NO |  |  |
| dimension | varchar(32) | NO |  |  |
| decimal_scale | smallint | NO | DEFAULT 4 |  |

**Constraints**

- unique(company_id, code)
- decimal_scale between 0 and 6

**Required indexes**

- `dimension`

## `products`

Product family independent from sellable SKU

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(48) | NO |  |  |
| name | varchar(200) | NO |  |  |
| alias | varchar(200) | YES |  |  |
| category_id | uuid | NO | FK categories.id |  |
| brand_id | uuid | YES | FK brands.id |  |
| description | text | YES |  |  |
| image_attachment_id | uuid | YES | FK attachments.id |  |

**Constraints**

- unique(company_id, code)

**Required indexes**

- `category_id, active`
- `brand_id`
- `name`

## `product_skus`

Stocked and transacted SKU

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| product_id | uuid | NO | FK products.id |  |
| sku | varchar(64) | NO |  |  |
| barcode | varchar(64) | YES |  |  |
| base_unit_id | uuid | NO | FK units.id |  |
| purchase_enabled | boolean | NO | DEFAULT true |  |
| sales_enabled | boolean | NO | DEFAULT true |  |
| min_stock_default | numeric(19,4) | NO | DEFAULT 0 |  |
| max_stock_default | numeric(19,4) | YES |  |  |

**Constraints**

- unique(company_id, sku)
- barcode unique per company when present
- max >= min

**Required indexes**

- `product_id`
- `barcode`
- `sales_enabled`

## `sku_units`

Allowed purchase or sales units and conversion

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sku_id | uuid | NO | FK product_skus.id |  |
| unit_id | uuid | NO | FK units.id |  |
| conversion_to_base | numeric(19,8) | NO |  |  |
| barcode | varchar(64) | YES |  |  |
| allow_sales | boolean | NO | DEFAULT true |  |
| allow_purchase | boolean | NO | DEFAULT true |  |

**Constraints**

- unique(company_id, sku_id, unit_id)
- conversion_to_base > 0
- one unit has conversion 1

**Required indexes**

- `sku_id`
- `barcode`

## `tax_codes`

Versioned tax rule

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(32) | NO |  |  |
| name | varchar(96) | NO |  |  |
| rate_percent | numeric(9,6) | NO |  |  |
| price_inclusive | boolean | NO | DEFAULT false |  |
| effective_from | date | NO |  |  |
| effective_to | date | YES |  |  |

**Constraints**

- unique(company_id, code, effective_from)
- rate between 0 and 100

**Required indexes**

- `code, effective_to`

## `payment_methods`

Payment channel and behavior

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(32) | NO |  |  |
| name | varchar(96) | NO |  |  |
| method_type | varchar(24) | NO |  |  |
| requires_reference | boolean | NO | DEFAULT false |  |
| creates_receivable | boolean | NO | DEFAULT false |  |
| creates_deposit | boolean | NO | DEFAULT false |  |
| settlement_account_code | varchar(64) | YES |  |  |

**Constraints**

- unique(company_id, code)
- type in CASH, BANK_TRANSFER, QRIS, CARD, GIRO, DEPOSIT, RECEIVABLE, POINTS, OTHER

**Required indexes**

- `method_type, active`

## `banks`

Bank and settlement account master

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(32) | NO |  |  |
| name | varchar(120) | NO |  |  |
| account_no_masked | varchar(64) | NO |  |  |
| account_name | varchar(160) | NO |  |  |
| branch_id | uuid | YES | FK branches.id |  |

**Constraints**

- unique(company_id, code)

**Required indexes**

- `branch_id, active`

## `price_lists`

Versioned price list by customer segment or scope

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(48) | NO |  |  |
| name | varchar(120) | NO |  |  |
| customer_type_id | uuid | YES | FK customer_types.id |  |
| branch_id | uuid | YES | FK branches.id |  |
| effective_from | timestamptz | NO |  |  |
| effective_to | timestamptz | YES |  |  |
| priority | integer | NO | DEFAULT 100 |  |

**Constraints**

- no overlapping active list for same code and scope

**Required indexes**

- `customer_type_id, branch_id, effective_to`

## `price_list_items`

Price and minimum price per SKU and unit

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| price_list_id | uuid | NO | FK price_lists.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| unit_id | uuid | NO | FK units.id |  |
| selling_price | numeric(19,2) | NO |  |  |
| minimum_price | numeric(19,2) | NO |  |  |
| effective_from | timestamptz | NO |  |  |
| effective_to | timestamptz | YES |  |  |

**Constraints**

- unique active row per list, sku, unit, effective range
- selling_price >= 0
- minimum_price >= 0

**Required indexes**

- `sku_id, unit_id, effective_to`

## `customer_types`

Retail, contractor, project, reseller, or company type

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| code | varchar(32) | NO |  |  |
| name | varchar(96) | NO |  |  |
| default_payment_term_days | integer | NO | DEFAULT 0 |  |
| credit_allowed | boolean | NO | DEFAULT false |  |

**Constraints**

- unique(company_id, code)

**Required indexes**

- `credit_allowed, active`

## `customers`

Canonical customer replacing member and client

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_no | varchar(48) | NO |  |  |
| customer_type_id | uuid | NO | FK customer_types.id |  |
| name | varchar(200) | NO |  |  |
| alias | varchar(200) | YES |  |  |
| phone | varchar(32) | YES |  |  |
| email | varchar(160) | YES |  |  |
| tax_number | varchar(64) | YES |  |  |
| identity_number_encrypted | text | YES |  |  |
| default_payment_term_days | integer | NO | DEFAULT 0 |  |

**Constraints**

- unique(company_id, customer_no)
- sensitive identity encrypted
- duplicate match key maintained by service

**Required indexes**

- `name`
- `phone`
- `tax_number`
- `customer_type_id, active`

## `customer_addresses`

Multiple billing and delivery addresses

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_id | uuid | NO | FK customers.id |  |
| address_type | varchar(16) | NO |  |  |
| label | varchar(96) | NO |  |  |
| address_line | text | NO |  |  |
| province | varchar(96) | YES |  |  |
| city | varchar(96) | YES |  |  |
| postal_code | varchar(16) | YES |  |  |
| latitude | numeric(10,7) | YES |  |  |
| longitude | numeric(10,7) | YES |  |  |
| is_default | boolean | NO | DEFAULT false |  |

**Constraints**

- at most one default per customer and address_type

**Required indexes**

- `customer_id, address_type`
- `city`

## `customer_contacts`

Customer contact persons

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_id | uuid | NO | FK customers.id |  |
| name | varchar(160) | NO |  |  |
| role_title | varchar(96) | YES |  |  |
| phone | varchar(32) | YES |  |  |
| email | varchar(160) | YES |  |  |
| is_primary | boolean | NO | DEFAULT false |  |

**Constraints**

- at most one primary per customer

**Required indexes**

- `customer_id, is_primary`

## `customer_credit_profiles`

Credit policy and current exposure cache

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_id | uuid | NO | FK customers.id UNIQUE |  |
| credit_limit | numeric(19,2) | NO | DEFAULT 0 |  |
| payment_term_days | integer | NO | DEFAULT 0 |  |
| credit_status | varchar(16) | NO |  |  |
| exposure_cache | numeric(19,2) | NO | DEFAULT 0 |  |
| last_reconciled_at | timestamptz | YES |  |  |

**Constraints**

- credit_limit >= 0
- exposure cache never source of truth

**Required indexes**

- `credit_status`
- `exposure_cache`

## `suppliers`

Canonical supplier master

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_no | varchar(48) | NO |  |  |
| name | varchar(200) | NO |  |  |
| phone | varchar(32) | YES |  |  |
| email | varchar(160) | YES |  |  |
| tax_number | varchar(64) | YES |  |  |
| address_json | jsonb | NO |  |  |
| default_payment_term_days | integer | NO | DEFAULT 0 |  |

**Constraints**

- unique(company_id, supplier_no)

**Required indexes**

- `name`
- `tax_number`
- `active`

## `supplier_contacts`

Supplier contact persons

**Common profile:** `MASTER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_id | uuid | NO | FK suppliers.id |  |
| name | varchar(160) | NO |  |  |
| role_title | varchar(96) | YES |  |  |
| phone | varchar(32) | YES |  |  |
| email | varchar(160) | YES |  |  |
| is_primary | boolean | NO | DEFAULT false |  |

**Constraints**

- at most one primary per supplier

**Required indexes**

- `supplier_id, is_primary`

# Domain Sales Payments and Receivables

## `sales_orders`

Commercial order created by POS or back office

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| counter_id | uuid | YES | FK counters.id |  |
| customer_id | uuid | YES | FK customers.id |  |
| cashier_id | uuid | YES | FK users.id |  |
| sales_person_id | uuid | YES | FK users.id |  |
| order_at | timestamptz | NO |  |  |
| fulfillment_type | varchar(16) | NO |  |  |
| currency_code | char(3) | NO | DEFAULT 'IDR' |  |
| subtotal | numeric(19,2) | NO |  |  |
| discount_total | numeric(19,2) | NO |  |  |
| tax_total | numeric(19,2) | NO |  |  |
| fee_total | numeric(19,2) | NO |  |  |
| grand_total | numeric(19,2) | NO |  |  |
| payment_status | varchar(16) | NO |  |  |
| notes | text | YES |  |  |
| idempotency_key | varchar(96) | YES |  |  |

**Constraints**

- walk-in customer allowed
- totals nonnegative
- fulfillment in PICKUP, DELIVERY
- unique(company_id, idempotency_key) when present

**Required indexes**

- `branch_id, order_at`
- `customer_id, order_at`
- `status, payment_status`

## `sales_order_items`

Priced item snapshot for a sales order

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_order_id | uuid | NO | FK sales_orders.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| stock_location_id | uuid | NO | FK stock_locations.id |  |
| unit_id | uuid | NO | FK units.id |  |
| qty | numeric(19,4) | NO |  |  |
| conversion_to_base | numeric(19,8) | NO |  |  |
| qty_base | numeric(19,4) | NO |  |  |
| list_price | numeric(19,2) | NO |  |  |
| selling_price | numeric(19,2) | NO |  |  |
| minimum_price_snapshot | numeric(19,2) | NO |  |  |
| discount_amount | numeric(19,2) | NO |  |  |
| tax_amount | numeric(19,2) | NO |  |  |
| line_total | numeric(19,2) | NO |  |  |
| cost_snapshot | numeric(19,6) | YES |  |  |

**Constraints**

- unique(sales_order_id, line_no)
- qty > 0
- qty_base = qty * conversion
- price below minimum requires approval

**Required indexes**

- `sales_order_id`
- `sku_id, stock_location_id`

## `sales_order_adjustments`

Order-level discount, tax, or fee

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_order_id | uuid | NO | FK sales_orders.id |  |
| adjustment_type | varchar(16) | NO |  |  |
| code | varchar(48) | NO |  |  |
| calculation_type | varchar(16) | NO |  |  |
| rate | numeric(19,6) | YES |  |  |
| amount | numeric(19,2) | NO |  |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |

**Constraints**

- type in DISCOUNT, TAX, FEE
- amount sign follows type

**Required indexes**

- `sales_order_id, adjustment_type`

## `sales_invoices`

Posted customer financial document

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_order_id | uuid | NO | FK sales_orders.id |  |
| customer_id | uuid | YES | FK customers.id |  |
| invoice_date | date | NO |  |  |
| due_date | date | NO |  |  |
| original_amount | numeric(19,2) | NO |  |  |
| paid_amount_cache | numeric(19,2) | NO | DEFAULT 0 |  |
| remaining_amount_cache | numeric(19,2) | NO |  |  |
| payment_status | varchar(16) | NO |  |  |
| tax_document_no | varchar(64) | YES |  |  |

**Constraints**

- due_date >= invoice_date
- remaining cache reconciled from receivable ledger
- posted invoice immutable

**Required indexes**

- `customer_id, due_date`
- `payment_status, due_date`
- `sales_order_id`

## `sales_invoice_items`

Immutable invoice line snapshot

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_invoice_id | uuid | NO | FK sales_invoices.id |  |
| sales_order_item_id | uuid | NO | FK sales_order_items.id |  |
| description | varchar(240) | NO |  |  |
| qty_base | numeric(19,4) | NO |  |  |
| unit_price | numeric(19,2) | NO |  |  |
| discount_amount | numeric(19,2) | NO |  |  |
| tax_amount | numeric(19,2) | NO |  |  |
| line_total | numeric(19,2) | NO |  |  |

**Constraints**

- unique(sales_invoice_id, line_no)
- invoice totals equal line totals plus adjustments

**Required indexes**

- `sales_invoice_id`
- `sales_order_item_id`

## `payment_receipts`

Customer payment receipt header

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_id | uuid | YES | FK customers.id |  |
| received_at | timestamptz | NO |  |  |
| total_amount | numeric(19,2) | NO |  |  |
| unallocated_amount_cache | numeric(19,2) | NO |  |  |
| cash_session_id | uuid | YES | FK cash_sessions.id |  |
| verified_at | timestamptz | YES |  |  |
| verified_by | uuid | YES | FK users.id |  |
| external_reference | varchar(160) | YES |  |  |
| idempotency_key | varchar(96) | YES |  |  |

**Constraints**

- total_amount > 0
- unique(company_id, idempotency_key) when present
- posted receipt cannot be edited

**Required indexes**

- `customer_id, received_at`
- `status`
- `external_reference`

## `payment_lines`

Mixed-payment tender line

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| payment_receipt_id | uuid | NO | FK payment_receipts.id |  |
| payment_method_id | uuid | NO | FK payment_methods.id |  |
| bank_id | uuid | YES | FK banks.id |  |
| amount | numeric(19,2) | NO |  |  |
| reference_no | varchar(160) | YES |  |  |
| attachment_id | uuid | YES | FK attachments.id |  |
| settlement_status | varchar(16) | NO |  |  |

**Constraints**

- unique(payment_receipt_id, line_no)
- sum amount equals receipt total
- reference required by method

**Required indexes**

- `payment_receipt_id`
- `payment_method_id, settlement_status`

## `payment_allocations`

Allocate payment to invoice or deposit

**Common profile:** `LINK`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| payment_line_id | uuid | NO | FK payment_lines.id |  |
| sales_invoice_id | uuid | YES | FK sales_invoices.id |  |
| customer_deposit_ledger_id | uuid | YES | FK customer_deposit_ledger.id |  |
| amount | numeric(19,2) | NO |  |  |
| allocated_at | timestamptz | NO |  |  |

**Constraints**

- exactly one allocation target
- amount > 0
- sum allocations <= payment line amount

**Required indexes**

- `sales_invoice_id`
- `payment_line_id`

## `receivable_ledger`

Immutable customer receivable sub-ledger

**Common profile:** `LEDGER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_id | uuid | NO | FK customers.id |  |
| sales_invoice_id | uuid | YES | FK sales_invoices.id |  |
| payment_allocation_id | uuid | YES | FK payment_allocations |  |
| entry_type | varchar(24) | NO |  |  |
| amount_delta | numeric(19,2) | NO |  |  |
| due_date | date | YES |  |  |
| reference_type | varchar(48) | NO |  |  |
| reference_id | uuid | NO |  |  |

**Constraints**

- unique(posting_id, sequence_no)
- sum by invoice reconstructs balance
- entries immutable

**Required indexes**

- `customer_id, occurred_at`
- `sales_invoice_id`
- `due_date`

## `customer_deposit_ledger`

Immutable customer deposit balance

**Common profile:** `LEDGER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| customer_id | uuid | NO | FK customers.id |  |
| payment_line_id | uuid | YES | FK payment_lines.id |  |
| entry_type | varchar(24) | NO |  |  |
| amount_delta | numeric(19,2) | NO |  |  |
| reference_type | varchar(48) | NO |  |  |
| reference_id | uuid | NO |  |  |

**Constraints**

- unique(posting_id, sequence_no)
- deposit balance cannot go negative without approved override
- immutable

**Required indexes**

- `customer_id, occurred_at`
- `reference_type, reference_id`

# Domain Inventory and Transfer

## `inventory_postings`

Atomic posting header for inventory ledger entries

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| reference_type | varchar(48) | NO |  |  |
| reference_id | uuid | NO |  |  |
| posting_type | varchar(32) | NO |  |  |
| idempotency_key | varchar(96) | NO |  |  |
| reversal_of_id | uuid | YES | FK inventory_postings.id |  |
| posted_by | uuid | NO | FK users.id |  |

**Constraints**

- unique(company_id, idempotency_key)
- reversal points to original posting

**Required indexes**

- `reference_type, reference_id`
- `occurred_at`

## `inventory_ledger`

Immutable quantity and cost movement by stock location

**Common profile:** `LEDGER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| inventory_posting_id | uuid | NO | FK inventory_postings.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| stock_location_id | uuid | NO | FK stock_locations.id |  |
| movement_type | varchar(32) | NO |  |  |
| qty_delta_base | numeric(19,4) | NO |  |  |
| unit_cost | numeric(19,6) | YES |  |  |
| value_delta | numeric(19,2) | YES |  |  |
| reference_type | varchar(48) | NO |  |  |
| reference_id | uuid | NO |  |  |
| reference_line_id | uuid | YES |  |  |

**Constraints**

- unique(inventory_posting_id, sequence_no)
- qty_delta != 0
- immutable
- transfer posting balances across internal locations

**Required indexes**

- `sku_id, stock_location_id, occurred_at`
- `reference_type, reference_id`

## `stock_balances`

Rebuildable inventory balance cache

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| stock_location_id | uuid | NO | FK stock_locations.id |  |
| qty_balance | numeric(19,4) | NO |  |  |
| reserved_qty | numeric(19,4) | NO | DEFAULT 0 |  |
| available_qty | numeric(19,4) | NO |  |  |
| average_cost | numeric(19,6) | YES |  |  |
| last_ledger_id | uuid | YES | FK inventory_ledger.id |  |
| reconciled_at | timestamptz | YES |  |  |

**Constraints**

- PK(company_id, sku_id, stock_location_id)
- available = qty_balance - reserved
- cache not source of truth

**Required indexes**

- `stock_location_id, available_qty`
- `sku_id`

## `stock_reservations`

Reserve available stock for order, transfer, or delivery

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| source_type | varchar(32) | NO |  |  |
| source_id | uuid | NO |  |  |
| source_line_id | uuid | NO |  |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| stock_location_id | uuid | NO | FK stock_locations.id |  |
| qty_reserved_base | numeric(19,4) | NO |  |  |
| expires_at | timestamptz | YES |  |  |
| released_at | timestamptz | YES |  |  |
| consumed_at | timestamptz | YES |  |  |

**Constraints**

- qty > 0
- one active reservation per source line and location
- available stock locked during creation

**Required indexes**

- `source_type, source_id`
- `sku_id, stock_location_id, status`
- `expires_at`

## `stock_opnames`

Physical stock count session

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| warehouse_id | uuid | NO | FK warehouses.id |  |
| started_at | timestamptz | NO |  |  |
| completed_at | timestamptz | YES |  |  |
| count_mode | varchar(16) | NO |  |  |
| freeze_movement | boolean | NO | DEFAULT false |  |
| approved_by | uuid | YES | FK users.id |  |
| approved_at | timestamptz | YES |  |  |

**Constraints**

- only one active freeze per warehouse
- posted opname immutable

**Required indexes**

- `warehouse_id, status`
- `started_at`

## `stock_opname_items`

System quantity, counted quantity, and variance

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| stock_opname_id | uuid | NO | FK stock_opnames.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| stock_location_id | uuid | NO | FK stock_locations.id |  |
| system_qty_base | numeric(19,4) | NO |  |  |
| counted_qty_base | numeric(19,4) | YES |  |  |
| variance_qty_base | numeric(19,4) | YES |  |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |
| note | text | YES |  |  |

**Constraints**

- unique(stock_opname_id, sku_id, stock_location_id)
- variance = counted - system

**Required indexes**

- `stock_opname_id`
- `sku_id`

## `stock_adjustments`

Approved stock correction document

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| warehouse_id | uuid | NO | FK warehouses.id |  |
| adjustment_type | varchar(16) | NO |  |  |
| reason_code_id | uuid | NO | FK reason_codes.id |  |
| stock_opname_id | uuid | YES | FK stock_opnames.id |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |
| notes | text | YES |  |  |

**Constraints**

- posted adjustment creates one inventory posting
- reason mandatory

**Required indexes**

- `warehouse_id, created_at`
- `status`

## `stock_adjustment_items`

Adjustment quantity and cost

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| stock_adjustment_id | uuid | NO | FK stock_adjustments.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| stock_location_id | uuid | NO | FK stock_locations.id |  |
| qty_delta_base | numeric(19,4) | NO |  |  |
| unit_cost | numeric(19,6) | YES |  |  |
| note | text | YES |  |  |

**Constraints**

- unique(stock_adjustment_id, line_no)
- qty_delta != 0

**Required indexes**

- `stock_adjustment_id`
- `sku_id`

## `stock_transfers`

Single end-to-end inter-branch transfer

**Common profile:** `TXN_COMPANY`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| source_branch_id | uuid | NO | FK branches.id |  |
| source_warehouse_id | uuid | NO | FK warehouses.id |  |
| destination_branch_id | uuid | NO | FK branches.id |  |
| destination_warehouse_id | uuid | NO | FK warehouses.id |  |
| requested_at | timestamptz | NO |  |  |
| approved_at | timestamptz | YES |  |  |
| dispatched_at | timestamptz | YES |  |  |
| completed_at | timestamptz | YES |  |  |
| driver_id | uuid | YES | FK employees.id |  |
| notes | text | YES |  |  |

**Constraints**

- source != destination
- one Transfer ID for outbound and inbound
- state transition controlled

**Required indexes**

- `source_warehouse_id, status`
- `destination_warehouse_id, status`
- `requested_at`

## `stock_transfer_items`

Requested, shipped, received, and discrepancy quantity

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| stock_transfer_id | uuid | NO | FK stock_transfers.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| unit_id | uuid | NO | FK units.id |  |
| requested_qty_base | numeric(19,4) | NO |  |  |
| shipped_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |
| received_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |
| rejected_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |
| discrepancy_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |

**Constraints**

- unique(stock_transfer_id, line_no)
- all quantities nonnegative
- received + rejected reconciled to shipped or approved discrepancy

**Required indexes**

- `stock_transfer_id`
- `sku_id`

## `transfer_receipts`

Receiving event against a transfer

**Common profile:** `TXN_COMPANY`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| stock_transfer_id | uuid | NO | FK stock_transfers.id |  |
| destination_warehouse_id | uuid | NO | FK warehouses.id |  |
| received_at | timestamptz | NO |  |  |
| receiver_id | uuid | NO | FK users.id |  |
| notes | text | YES |  |  |

**Constraints**

- may be multiple for partial receipt
- posted receipt immutable

**Required indexes**

- `stock_transfer_id, received_at`

## `transfer_receipt_items`

Per-item accepted, rejected, damaged, shortage, or overage

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| transfer_receipt_id | uuid | NO | FK transfer_receipts.id |  |
| stock_transfer_item_id | uuid | NO | FK stock_transfer_items.id |  |
| accepted_qty_base | numeric(19,4) | NO |  |  |
| rejected_qty_base | numeric(19,4) | NO |  |  |
| damaged_qty_base | numeric(19,4) | NO |  |  |
| shortage_qty_base | numeric(19,4) | NO |  |  |
| overage_qty_base | numeric(19,4) | NO |  |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |
| note | text | YES |  |  |

**Constraints**

- unique(transfer_receipt_id, line_no)
- discrepancy requires reason and approval

**Required indexes**

- `transfer_receipt_id`
- `stock_transfer_item_id`

# Domain Purchasing and Payables

## `purchase_requests`

Optional internal purchase request

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| warehouse_id | uuid | NO | FK warehouses.id |  |
| requested_by_employee_id | uuid | YES | FK employees.id |  |
| needed_by_date | date | YES |  |  |
| source_type | varchar(24) | YES |  |  |
| notes | text | YES |  |  |

**Constraints**

- request does not change stock or payable

**Required indexes**

- `warehouse_id, status`
- `needed_by_date`

## `purchase_request_items`

Requested SKU and quantity

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| purchase_request_id | uuid | NO | FK purchase_requests.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| unit_id | uuid | NO | FK units.id |  |
| qty | numeric(19,4) | NO |  |  |
| qty_base | numeric(19,4) | NO |  |  |
| suggested_supplier_id | uuid | YES | FK suppliers.id |  |

**Constraints**

- unique(purchase_request_id, line_no)
- qty > 0

**Required indexes**

- `purchase_request_id`
- `sku_id`

## `purchase_orders`

Approved supplier purchase order

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_id | uuid | NO | FK suppliers.id |  |
| warehouse_id | uuid | NO | FK warehouses.id |  |
| order_date | date | NO |  |  |
| expected_date | date | YES |  |  |
| currency_code | char(3) | NO | DEFAULT 'IDR' |  |
| subtotal | numeric(19,2) | NO |  |  |
| discount_total | numeric(19,2) | NO |  |  |
| tax_total | numeric(19,2) | NO |  |  |
| grand_total | numeric(19,2) | NO |  |  |
| payment_term_days | integer | NO | DEFAULT 0 |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |
| notes | text | YES |  |  |

**Constraints**

- PO does not change stock or payable
- posted/approved price snapshot immutable

**Required indexes**

- `supplier_id, order_date`
- `warehouse_id, status`
- `expected_date`

## `purchase_order_items`

Ordered item and price snapshot

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| purchase_order_id | uuid | NO | FK purchase_orders.id |  |
| purchase_request_item_id | uuid | YES | FK purchase_request_items.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| unit_id | uuid | NO | FK units.id |  |
| qty | numeric(19,4) | NO |  |  |
| conversion_to_base | numeric(19,8) | NO |  |  |
| qty_base | numeric(19,4) | NO |  |  |
| unit_price | numeric(19,2) | NO |  |  |
| discount_amount | numeric(19,2) | NO |  |  |
| tax_amount | numeric(19,2) | NO |  |  |
| line_total | numeric(19,2) | NO |  |  |
| received_qty_base_cache | numeric(19,4) | NO | DEFAULT 0 |  |

**Constraints**

- unique(purchase_order_id, line_no)
- qty > 0
- receipt cache reconciled

**Required indexes**

- `purchase_order_id`
- `sku_id`

## `goods_receipts`

Physical receipt from supplier

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| purchase_order_id | uuid | YES | FK purchase_orders.id |  |
| supplier_id | uuid | NO | FK suppliers.id |  |
| warehouse_id | uuid | NO | FK warehouses.id |  |
| receipt_type | varchar(16) | NO |  |  |
| received_at | timestamptz | NO |  |  |
| supplier_document_no | varchar(96) | YES |  |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |
| notes | text | YES |  |  |

**Constraints**

- receipt_type in PO, NON_PO
- NON_PO requires approval and reason
- posting alone increases stock

**Required indexes**

- `purchase_order_id`
- `supplier_id, received_at`
- `warehouse_id, status`

## `goods_receipt_items`

Accepted, rejected, and costed receipt line

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| goods_receipt_id | uuid | NO | FK goods_receipts.id |  |
| purchase_order_item_id | uuid | YES | FK purchase_order_items.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| unit_id | uuid | NO | FK units.id |  |
| received_qty | numeric(19,4) | NO |  |  |
| received_qty_base | numeric(19,4) | NO |  |  |
| accepted_qty_base | numeric(19,4) | NO |  |  |
| rejected_qty_base | numeric(19,4) | NO |  |  |
| unit_cost | numeric(19,6) | NO |  |  |
| batch_no | varchar(64) | YES |  |  |
| expiry_date | date | YES |  |  |

**Constraints**

- unique(goods_receipt_id, line_no)
- accepted + rejected = received
- over receipt follows tolerance policy

**Required indexes**

- `goods_receipt_id`
- `purchase_order_item_id`
- `sku_id`

## `supplier_invoices`

Supplier billing document and 3-way match result

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_id | uuid | NO | FK suppliers.id |  |
| purchase_order_id | uuid | YES | FK purchase_orders.id |  |
| supplier_invoice_no | varchar(96) | NO |  |  |
| invoice_date | date | NO |  |  |
| due_date | date | NO |  |  |
| original_amount | numeric(19,2) | NO |  |  |
| paid_amount_cache | numeric(19,2) | NO | DEFAULT 0 |  |
| remaining_amount_cache | numeric(19,2) | NO |  |  |
| match_status | varchar(24) | NO |  |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |

**Constraints**

- unique(company_id, supplier_id, supplier_invoice_no)
- invoice does not change stock
- posted invoice creates payable

**Required indexes**

- `supplier_id, due_date`
- `match_status`
- `payment status`

## `supplier_invoice_items`

Supplier invoice line matched to receipt

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_invoice_id | uuid | NO | FK supplier_invoices.id |  |
| goods_receipt_item_id | uuid | YES | FK goods_receipt_items.id |  |
| sku_id | uuid | YES | FK product_skus.id |  |
| description | varchar(240) | NO |  |  |
| qty_base | numeric(19,4) | NO |  |  |
| unit_price | numeric(19,2) | NO |  |  |
| tax_amount | numeric(19,2) | NO |  |  |
| line_total | numeric(19,2) | NO |  |  |
| match_variance_amount | numeric(19,2) | NO | DEFAULT 0 |  |

**Constraints**

- unique(supplier_invoice_id, line_no)
- variance above tolerance requires approval

**Required indexes**

- `supplier_invoice_id`
- `goods_receipt_item_id`

## `payable_ledger`

Immutable supplier payable sub-ledger

**Common profile:** `LEDGER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_id | uuid | NO | FK suppliers.id |  |
| supplier_invoice_id | uuid | YES | FK supplier_invoices.id |  |
| supplier_payment_allocation_id | uuid | YES | FK supplier_payment_allocations.id |  |
| entry_type | varchar(24) | NO |  |  |
| amount_delta | numeric(19,2) | NO |  |  |
| due_date | date | YES |  |  |
| reference_type | varchar(48) | NO |  |  |
| reference_id | uuid | NO |  |  |

**Constraints**

- unique(posting_id, sequence_no)
- sum by invoice reconstructs balance
- immutable

**Required indexes**

- `supplier_id, occurred_at`
- `supplier_invoice_id`
- `due_date`

## `supplier_payments`

Payment to supplier

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_id | uuid | NO | FK suppliers.id |  |
| paid_at | timestamptz | NO |  |  |
| payment_method_id | uuid | NO | FK payment_methods.id |  |
| bank_id | uuid | YES | FK banks.id |  |
| total_amount | numeric(19,2) | NO |  |  |
| reference_no | varchar(160) | YES |  |  |
| cash_session_id | uuid | YES | FK cash_sessions.id |  |
| attachment_id | uuid | YES | FK attachments.id |  |

**Constraints**

- total_amount > 0
- posted payment immutable

**Required indexes**

- `supplier_id, paid_at`
- `status`

## `supplier_payment_allocations`

Allocate supplier payment to invoice

**Common profile:** `LINK`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_payment_id | uuid | NO | FK supplier_payments.id |  |
| supplier_invoice_id | uuid | NO | FK supplier_invoices.id |  |
| amount | numeric(19,2) | NO |  |  |
| allocated_at | timestamptz | NO |  |  |

**Constraints**

- PK(company_id, supplier_payment_id, supplier_invoice_id)
- sum allocations <= payment total

**Required indexes**

- `supplier_invoice_id`
- `supplier_payment_id`

## `purchase_returns`

Return goods to supplier

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| supplier_id | uuid | NO | FK suppliers.id |  |
| goods_receipt_id | uuid | YES | FK goods_receipts.id |  |
| warehouse_id | uuid | NO | FK warehouses.id |  |
| return_date | date | NO |  |  |
| settlement_type | varchar(24) | NO |  |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |
| notes | text | YES |  |  |

**Constraints**

- posting reduces stock only after dispatch to supplier
- settlement in CREDIT_NOTE, REFUND, PAYABLE_OFFSET

**Required indexes**

- `supplier_id, return_date`
- `goods_receipt_id`

## `purchase_return_items`

Returned supplier item

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| purchase_return_id | uuid | NO | FK purchase_returns.id |  |
| goods_receipt_item_id | uuid | NO | FK goods_receipt_items.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| qty_base | numeric(19,4) | NO |  |  |
| unit_cost | numeric(19,6) | NO |  |  |
| reason_code_id | uuid | NO | FK reason_codes.id |  |

**Constraints**

- unique(purchase_return_id, line_no)
- qty cannot exceed returnable received qty

**Required indexes**

- `purchase_return_id`
- `goods_receipt_item_id`

# Domain Delivery Returns and Daily Cash

## `delivery_orders`

Logistics order separate from sales invoice

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_order_id | uuid | NO | FK sales_orders.id |  |
| customer_id | uuid | YES | FK customers.id |  |
| delivery_address_id | uuid | NO | FK customer_addresses.id |  |
| scheduled_date | date | YES |  |  |
| delivery_fee | numeric(19,2) | NO | DEFAULT 0 |  |
| cod_amount | numeric(19,2) | NO | DEFAULT 0 |  |
| source_warehouse_id | uuid | NO | FK warehouses.id |  |
| notes | text | YES |  |  |

**Constraints**

- one sale may split into multiple delivery orders
- delivery cannot exceed undelivered qty

**Required indexes**

- `scheduled_date, status`
- `customer_id`
- `sales_order_id`

## `delivery_order_items`

Quantity assigned to one delivery

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| delivery_order_id | uuid | NO | FK delivery_orders.id |  |
| sales_order_item_id | uuid | NO | FK sales_order_items.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| planned_qty_base | numeric(19,4) | NO |  |  |
| dispatched_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |
| delivered_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |
| returned_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |

**Constraints**

- unique(delivery_order_id, line_no)
- all quantities nonnegative

**Required indexes**

- `delivery_order_id`
- `sales_order_item_id`

## `delivery_assignments`

Driver, vehicle, and warehouse assignment history

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| delivery_order_id | uuid | NO | FK delivery_orders.id |  |
| driver_employee_id | uuid | NO | FK employees.id |  |
| warehouse_employee_id | uuid | YES | FK employees.id |  |
| vehicle_reference | varchar(96) | YES |  |  |
| assigned_by | uuid | NO | FK users.id |  |
| unassigned_at | timestamptz | YES |  |  |

**Constraints**

- only one active driver assignment per delivery

**Required indexes**

- `driver_employee_id, occurred_at`
- `delivery_order_id`

## `delivery_attempts`

Dispatch and delivery attempt

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| delivery_order_id | uuid | NO | FK delivery_orders.id |  |
| attempt_no | integer | NO |  |  |
| dispatch_at | timestamptz | YES |  |  |
| arrived_at | timestamptz | YES |  |  |
| completed_at | timestamptz | YES |  |  |
| outcome | varchar(24) | NO |  |  |
| failure_reason_code_id | uuid | YES | FK reason_codes.id |  |
| return_received_at | timestamptz | YES |  |  |

**Constraints**

- unique(delivery_order_id, attempt_no)
- failed attempt does not restore stock until warehouse receives return

**Required indexes**

- `delivery_order_id, attempt_no`
- `outcome`

## `proof_of_delivery`

Proof captured for successful delivery

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id |  |
| delivery_attempt_id | uuid | NO | FK delivery_attempts.id UNIQUE |  |
| recipient_name | varchar(160) | NO |  |  |
| received_at | timestamptz | NO |  |  |
| signature_attachment_id | uuid | YES | FK attachments.id |  |
| photo_attachment_id | uuid | YES | FK attachments.id |  |
| latitude | numeric(10,7) | YES |  |  |
| longitude | numeric(10,7) | YES |  |  |
| notes | text | YES |  |  |

**Constraints**

- required fields follow company setting
- sensitive coordinates access-controlled

**Required indexes**

- `received_at`
- `delivery_attempt_id`

## `sales_returns`

Customer return request and commercial decision

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_invoice_id | uuid | NO | FK sales_invoices.id |  |
| customer_id | uuid | YES | FK customers.id |  |
| requested_at | timestamptz | NO |  |  |
| return_type | varchar(24) | NO |  |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |
| notes | text | YES |  |  |

**Constraints**

- request alone does not change stock or money
- posted return immutable

**Required indexes**

- `sales_invoice_id`
- `customer_id, requested_at`
- `status`

## `sales_return_items`

Returned quantity, condition, and disposition

**Common profile:** `LINE`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_return_id | uuid | NO | FK sales_returns.id |  |
| sales_invoice_item_id | uuid | NO | FK sales_invoice_items.id |  |
| sku_id | uuid | NO | FK product_skus.id |  |
| requested_qty_base | numeric(19,4) | NO |  |  |
| received_qty_base | numeric(19,4) | NO | DEFAULT 0 |  |
| condition_code | varchar(24) | NO |  |  |
| disposition_location_id | uuid | YES | FK stock_locations.id |  |
| return_value | numeric(19,2) | NO |  |  |
| reason_code_id | uuid | NO | FK reason_codes.id |  |

**Constraints**

- qty cannot exceed returnable qty
- only GOOD may move to sellable location

**Required indexes**

- `sales_return_id`
- `sales_invoice_item_id`

## `return_settlements`

Refund, deposit, receivable offset, or replacement settlement

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| sales_return_id | uuid | NO | FK sales_returns.id |  |
| settlement_type | varchar(24) | NO |  |  |
| amount | numeric(19,2) | NO |  |  |
| payment_receipt_id | uuid | YES | FK payment_receipts.id |  |
| customer_deposit_ledger_id | uuid | YES | FK customer_deposit_ledger.id |  |
| receivable_ledger_id | uuid | YES | FK receivable_ledger.id |  |
| replacement_sales_order_id | uuid | YES | FK sales_orders.id |  |

**Constraints**

- exactly one target based on settlement_type
- settlement total <= approved return value

**Required indexes**

- `sales_return_id`
- `settlement_type`

## `cash_sessions`

Daily cash sub-ledger per cashier, counter, and shift

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| counter_id | uuid | NO | FK counters.id |  |
| cashier_id | uuid | NO | FK users.id |  |
| opened_at | timestamptz | NO |  |  |
| opening_amount | numeric(19,2) | NO |  |  |
| expected_amount_cache | numeric(19,2) | NO |  |  |
| actual_amount_cache | numeric(19,2) | YES |  |  |
| variance_amount_cache | numeric(19,2) | YES |  |  |
| closed_at | timestamptz | YES |  |  |
| closed_by | uuid | YES | FK users.id |  |
| reopen_count | integer | NO | DEFAULT 0 |  |

**Constraints**

- one open session per cashier and counter unless configured
- closing never edits source transactions

**Required indexes**

- `counter_id, status`
- `cashier_id, opened_at`

## `cash_movements`

Immutable cash in or out within a session

**Common profile:** `LEDGER`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| cash_session_id | uuid | NO | FK cash_sessions.id |  |
| movement_type | varchar(24) | NO |  |  |
| amount_delta | numeric(19,2) | NO |  |  |
| reference_type | varchar(48) | NO |  |  |
| reference_id | uuid | NO |  |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |
| attachment_id | uuid | YES | FK attachments.id |  |

**Constraints**

- unique(posting_id, sequence_no)
- amount_delta != 0
- manual movement requires reason

**Required indexes**

- `cash_session_id, occurred_at`
- `reference_type, reference_id`

## `cash_counts`

Denomination or summarized physical cash count

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| cash_session_id | uuid | NO | FK cash_sessions.id |  |
| count_type | varchar(16) | NO |  |  |
| counted_amount | numeric(19,2) | NO |  |  |
| denomination_json | jsonb | YES |  |  |
| counted_by | uuid | NO | FK users.id |  |

**Constraints**

- count_type in OPENING, CLOSING, RECOUNT

**Required indexes**

- `cash_session_id, occurred_at`

## `cash_variances`

Documented expected versus actual variance

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| cash_session_id | uuid | NO | FK cash_sessions.id UNIQUE |  |
| expected_amount | numeric(19,2) | NO |  |  |
| actual_amount | numeric(19,2) | NO |  |  |
| variance_amount | numeric(19,2) | NO |  |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |
| note | text | YES |  |  |
| approval_request_id | uuid | YES | FK approval_requests.id |  |

**Constraints**

- variance = actual - expected
- reason and approval follow tolerance

**Required indexes**

- `variance_amount`
- `status`

## `cash_handovers`

Cash transfer between cashier, supervisor, safe, or driver

**Common profile:** `TXN_BRANCH`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| from_cash_session_id | uuid | YES | FK cash_sessions.id |  |
| to_cash_session_id | uuid | YES | FK cash_sessions.id |  |
| from_employee_id | uuid | YES | FK employees.id |  |
| to_employee_id | uuid | YES | FK employees.id |  |
| amount | numeric(19,2) | NO |  |  |
| handed_over_at | timestamptz | NO |  |  |
| received_at | timestamptz | YES |  |  |
| attachment_id | uuid | YES | FK attachments.id |  |

**Constraints**

- amount > 0
- maker and receiver must differ
- creates matching cash movements when received

**Required indexes**

- `from_cash_session_id`
- `to_cash_session_id`
- `status`

# Domain Control Integration and Reporting

## `approval_requests`

Approval instance for a sensitive action

**Common profile:** `TXN_COMPANY`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| approval_policy_id | uuid | NO | FK approval_policies.id |  |
| subject_type | varchar(48) | NO |  |  |
| subject_id | uuid | NO |  |  |
| action_code | varchar(64) | NO |  |  |
| requested_by | uuid | NO | FK users.id |  |
| requested_at | timestamptz | NO |  |  |
| current_step_no | integer | NO | DEFAULT 1 |  |
| decision_at | timestamptz | YES |  |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |
| note | text | YES |  |  |

**Constraints**

- one open approval per subject and action
- policy version captured

**Required indexes**

- `subject_type, subject_id`
- `status, requested_at`

## `approval_actions`

Append-only approval decision history

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| approval_request_id | uuid | NO | FK approval_requests.id |  |
| step_no | integer | NO |  |  |
| actor_id | uuid | NO | FK users.id |  |
| action | varchar(16) | NO |  |  |
| comment | text | YES |  |  |

**Constraints**

- action in APPROVE, REJECT, RETURN, CANCEL
- maker-checker enforced

**Required indexes**

- `approval_request_id, occurred_at`
- `actor_id`

## `attachments`

Metadata for files stored outside the relational database

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id |  |
| storage_key | varchar(512) | NO | UNIQUE |  |
| file_name | varchar(255) | NO |  |  |
| mime_type | varchar(128) | NO |  |  |
| byte_size | bigint | NO |  |  |
| sha256 | char(64) | NO |  |  |
| classification | varchar(24) | NO |  |  |
| uploaded_by | uuid | NO | FK users.id |  |
| uploaded_at | timestamptz | NO |  |  |
| deleted_at | timestamptz | YES |  |  |

**Constraints**

- binary content not stored in DB
- hash verified
- access follows owning record

**Required indexes**

- `company_id, uploaded_at`
- `sha256`

## `audit_logs`

Tamper-evident record change and sensitive action trail

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| actor_user_id | uuid | YES | FK users.id |  |
| actor_type | varchar(16) | NO |  |  |
| action | varchar(64) | NO |  |  |
| entity_type | varchar(64) | NO |  |  |
| entity_id | uuid | NO |  |  |
| branch_id | uuid | YES | FK branches.id |  |
| reason_code_id | uuid | YES | FK reason_codes.id |  |
| before_json | jsonb | YES |  |  |
| after_json | jsonb | YES |  |  |
| request_id | varchar(96) | YES |  |  |
| ip_hash | varchar(128) | YES |  |  |
| prev_hash | char(64) | YES |  |  |
| entry_hash | char(64) | NO |  |  |

**Constraints**

- append-only
- sensitive fields redacted
- hash chain or equivalent integrity control

**Required indexes**

- `entity_type, entity_id, occurred_at`
- `actor_user_id, occurred_at`
- `branch_id, occurred_at`

## `idempotency_keys`

Prevent duplicate command execution

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id |  |
| scope | varchar(64) | NO |  |  |
| key_value | varchar(128) | NO |  |  |
| request_hash | char(64) | NO |  |  |
| resource_type | varchar(64) | YES |  |  |
| resource_id | uuid | YES |  |  |
| response_code | integer | YES |  |  |
| response_json | jsonb | YES |  |  |
| expires_at | timestamptz | NO |  |  |

**Constraints**

- unique(company_id, scope, key_value)
- same key with different request hash rejected

**Required indexes**

- `expires_at`
- `resource_type, resource_id`

## `outbox_events`

Transactional event outbox for reliable integrations

**Common profile:** `EVENT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| aggregate_type | varchar(64) | NO |  |  |
| aggregate_id | uuid | NO |  |  |
| event_type | varchar(96) | NO |  |  |
| payload_json | jsonb | NO |  |  |
| event_version | integer | NO | DEFAULT 1 |  |
| published_at | timestamptz | YES |  |  |
| attempt_count | integer | NO | DEFAULT 0 |  |
| next_attempt_at | timestamptz | YES |  |  |
| last_error | text | YES |  |  |

**Constraints**

- written in same transaction as source change
- consumer deduplicates by event id

**Required indexes**

- `published_at, next_attempt_at`
- `aggregate_type, aggregate_id`

## `reconciliation_runs`

Track ledger, cache, and external settlement reconciliation

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id |  |
| run_type | varchar(48) | NO |  |  |
| scope_json | jsonb | NO |  |  |
| started_at | timestamptz | NO |  |  |
| completed_at | timestamptz | YES |  |  |
| status | varchar(16) | NO |  |  |
| mismatch_count | integer | NO | DEFAULT 0 |  |
| result_json | jsonb | YES |  |  |
| created_by | uuid | YES | FK users.id |  |

**Constraints**

- results immutable after completion

**Required indexes**

- `run_type, started_at`
- `status`

## `report_jobs`

Async report, export, and period snapshot job

**Common profile:** `ROOT`

| Field | Type | Nullable | Key or Default | Rule or FK |
|---|---|---|---|---|
| company_id | uuid | NO | FK companies.id |  |
| report_code | varchar(64) | NO |  |  |
| requested_by | uuid | NO | FK users.id |  |
| parameters_json | jsonb | NO |  |  |
| as_of_at | timestamptz | NO |  |  |
| format | varchar(12) | NO |  |  |
| status | varchar(16) | NO |  |  |
| output_attachment_id | uuid | YES | FK attachments.id |  |
| row_count | bigint | YES |  |  |
| completed_at | timestamptz | YES |  |  |
| error_message | text | YES |  |  |

**Constraints**

- reporting read-only
- parameters and as-of time retained for reproducibility

**Required indexes**

- `requested_by, created_at`
- `report_code, status`

## 7 State Catalog

| Object | Allowed Status |
|---|---|
| sales_orders | DRAFT, CONFIRMED, APPROVED, POSTED, LOCKED, CANCELLED, VOID |
| sales_invoices | DRAFT, POSTED, LOCKED, VOID, REVERSED |
| payment_receipts | DRAFT, PENDING_VERIFICATION, VERIFIED, POSTED, FAILED, REVERSED |
| purchase_orders | DRAFT, REQUESTED, APPROVED, PARTIAL_RECEIVED, RECEIVED, CLOSED, CANCELLED |
| goods_receipts | DRAFT, PENDING_APPROVAL, POSTED, REVERSED, CANCELLED |
| stock_reservations | ACTIVE, PARTIAL, CONSUMED, RELEASED, EXPIRED, CANCELLED |
| stock_opnames | DRAFT, COUNTING, REVIEW, APPROVED, POSTED, CANCELLED |
| stock_transfers | DRAFT, REQUESTED, APPROVED, PICKING, SHIPPED, IN_TRANSIT, PARTIAL_RECEIVED, RECEIVED, COMPLETED, CANCELLED |
| delivery_orders | WAITING, PREPARING, READY, OUT_FOR_DELIVERY, PARTIAL_DELIVERED, DELIVERED, FAILED, RETURNING, RETURNED, CLOSED, CANCELLED |
| sales_returns | DRAFT, REQUESTED, APPROVED, RECEIVING, RECEIVED, POSTED, SETTLED, REJECTED, CANCELLED |
| cash_sessions | OPEN, CLOSING, PENDING_APPROVAL, CLOSED, REOPENED |
| approval_requests | PENDING, IN_REVIEW, APPROVED, REJECTED, RETURNED, CANCELLED, EXPIRED |

Status disimpan sebagai `varchar(32)` dengan CHECK constraint atau reference catalog yang dimigrasikan bersama aplikasi. Transisi tetap divalidasi pada service layer dan diaudit.

## 8 Atomic Posting Matrix

| Business Event | Inventory Effect | Receivable or Payable Effect | Cash Effect |
|---|---|---|---|
| Sales pickup posted | Warehouse -> External | Invoice/receivable or payment | Cash if cash tender |
| Sales delivery confirmed | Reservation only | None | None |
| Delivery dispatched | Warehouse -> In Transit | None | COD not yet cash |
| Delivery completed | In Transit -> External | Invoice/payment state updated as applicable | COD handover pending |
| Goods receipt posted | Supplier -> Warehouse or Quarantine | None until supplier invoice | None |
| Supplier invoice posted | None | Payable increase | None |
| Transfer dispatched | Source Warehouse -> In Transit | None | None |
| Transfer received | In Transit -> Destination/Quarantine | None | None |
| Sales return received | External -> Quarantine | None | None |
| Return disposition posted | Quarantine -> Sellable/Damaged/External | Refund/deposit/receivable offset | If cash refund |
| Cash session closed | None | No source transaction changes | Session locked after variance handling |

Setiap event posting menjalankan perubahan source document, ledger, cache, audit, dan outbox dalam satu database transaction. Jika salah satu write gagal, seluruh transaction rollback.

## 9 Constraint and Index Policy

- Semua unique business key memasukkan `company_id`; dokumen cabang juga memasukkan `branch_id` dan `document_type` bila relevan.
- Foreign key transaksi memakai `ON DELETE RESTRICT`. Link assignment dapat memakai cascade hanya ketika parent belum menjadi bagian transaksi posted.
- Partial unique index digunakan untuk satu default address, satu primary contact, satu active assignment, dan satu open session sesuai policy.
- Query operasional harus memiliki composite index yang dimulai dengan `company_id` dan scope utama, lalu status atau tanggal.
- Ledger diindeks berdasarkan `(company_id, sku/customer/supplier, occurred_at)` dan reference pair.
- Index JSONB hanya dibuat untuk key configuration atau payload yang benar-benar menjadi filter operasional.
- Table besar dapat dipartisi bulanan berdasarkan `occurred_at` setelah volume aktual memenuhi threshold operasi. Partitioning bukan sumber perbedaan perilaku bisnis.

## 10 Concurrency Idempotency and Reversal

- Stock reservation dan consumption mengunci row balance dalam urutan deterministic berdasarkan SKU dan location untuk mencegah oversell dan deadlock.
- Document sequence dialokasikan dengan row-level lock. Nomor yang sudah diberikan tidak dipakai ulang walaupun dokumen void.
- Optimistic update wajib menyertakan `version_no`; update dengan versi lama menghasilkan conflict.
- Idempotency key mengembalikan resource yang sama untuk request identik dan menolak payload berbeda dengan key yang sama.
- Reversal membuat posting baru yang menunjuk ke posting asal. Ledger dan audit lama tetap utuh.

## 11 Security Privacy and Retention

- KTP dan data sensitif lain disimpan terenkripsi dan tidak muncul dalam log aplikasi atau export umum.
- Password hash, secret gateway, dan token tidak disimpan pada tabel konfigurasi umum. Gunakan secret manager.
- Row access selalu diawali company scope, kemudian branch, warehouse, counter, atau assigned delivery scope.
- Audit log bersifat append-only dan harus memiliki kontrol integritas. Before/after JSON menghapus atau mem-mask data sensitif.
- Attachment disimpan pada object storage; database hanya menyimpan metadata, hash, klasifikasi, dan owner relation.
- Retention period dikonfigurasi per jenis data. Data finansial dan audit tidak dapat dihapus hanya karena user master dinonaktifkan.

## 12 Migration Mapping RootScripts and Toqoo

| Legacy Source | Target | Migration Rule |
|---|---|---|
| RootScripts store/toko | branches | Normalize code; map one legacy record to one branch |
| RootScripts warehouse | warehouses + stock_locations | Create sellable stock location per warehouse |
| RootScripts member/client and Toqoo pelanggan | customers + customer_types | Deduplicate by approved match rules; retain legacy IDs |
| RootScripts rekanan/partner | suppliers | Normalize terminology and tax/contact data |
| RootScripts barang and Toqoo produk | products + product_skus + sku_units | Separate product family, SKU, and unit conversion |
| Legacy current stock | opening inventory_posting + inventory_ledger | Import only after physical and financial reconciliation |
| RootScripts selling and Toqoo transaction | sales_orders + sales_invoices | Preserve legacy number and source_system metadata |
| Legacy paid amount | payment_receipts + allocations + receivable_ledger | Opening receivable must equal approved aging |
| Mutation Out and Mutation In | stock_transfers + receipts | Pair by approved mapping; unresolved pairs become migration exception |
| RootScripts order and receipt | purchase_orders + goods_receipts | Preserve partial quantities and close status |
| Legacy delivery/surat jalan | delivery_orders + attempts | Preserve document number, driver, date, and completion state |
| Legacy return | sales_returns or purchase_returns | Map physical receipt separately from settlement when evidence exists |

Setiap imported record wajib menyimpan `source_system`, `source_record_id`, dan `migration_batch_id` pada migration staging serta audit log. Field tersebut dapat disimpan dalam tabel staging terpisah dan tidak wajib berada pada tabel operasional setelah cutover tervalidasi.

## 13 Reporting Views

Reporting tidak mengubah transaksi. View dan materialized view minimum: `vw_sales_daily`, `vw_sales_by_product`, `vw_inventory_current`, `vw_inventory_movement`, `vw_stock_low`, `vw_receivable_aging`, `vw_payable_aging`, `vw_transfer_status`, `vw_delivery_status`, `vw_cash_session_summary`, `vw_purchase_order_balance`, dan `vw_profit_estimate`. Semua view membawa `company_id`, `branch_id` bila relevan, source document ID, dan timestamp freshness.

## 14 Backup Restore and Operational Gate

- Backup terenkripsi, point-in-time recovery, restore test, dan documented RPO/RTO wajib sebelum pilot.
- Reconciliation job membandingkan ledger dengan cache, invoice dengan receivable/payable, payment dengan allocation, dan cash session dengan movements.
- Deploy migration menggunakan forward-only migration dengan precheck, transaction boundary, dan rollback plan berupa compensating migration atau restore terkontrol.
- Production migration tidak boleh menjalankan destructive column removal pada release yang sama dengan penghentian pemakaian field.

## 15 Configuration Values to Confirm

| ID | Parameter | Database Handling | Owner |
|---|---|---|---|
| CFG-01 | Negative stock | Default false; may be enabled only by scoped policy | Owner and Operations |
| CFG-02 | Discount and minimum price approval thresholds | Stored by branch, role, amount, or percentage | Owner |
| CFG-03 | Reservation timing and expiry | On order confirmation or payment; expiry minutes | Sales and Warehouse |
| CFG-04 | Costing method | Schema supports weighted average baseline; final company policy must be approved | Owner and Finance |
| CFG-05 | Non-PO receipt | Allow by branch and value threshold | Owner and Purchasing |
| CFG-06 | Partial payment versus delivery release | Policy by customer type or approval | Finance and Sales |
| CFG-07 | Cash reopen role and window | Role list, maximum hours, and approval step | Owner and Finance |
| CFG-08 | Retention | Transactions, attachments, audit, exports, and idempotency periods | Owner and Legal |
| CFG-09 | Payment integrations | Gateway and bank adapters selected during Lock API | Finance and IT |
| CFG-10 | Pilot and opening balance date | Branch, warehouse, cutover timestamp | Owner and Project Team |
| CFG-11 | Tax inclusive or exclusive pricing | Default and permitted overrides | Finance |
| CFG-12 | Receipt tolerance | Over, short, and price variance thresholds | Purchasing and Finance |
| CFG-13 | Cash variance tolerance | Amount and percent thresholds by counter | Finance |
| CFG-14 | Proof of delivery requirements | Photo, signature, GPS, recipient name | Logistics |

## 16 Database Lock Gate

Database v0.1 dianggap locked ketika seluruh table name, common profile, field khusus, relation, constraint, index minimum, state catalog, posting matrix, dan migration mapping dalam dokumen ini disetujui. Perubahan setelah approval harus melalui change request yang menyebut dampak ke API, migration, data reconciliation, reporting, dan rollback.

Handoff ke Lock API harus menghasilkan endpoint dan event yang memakai identifier, state, transaction boundary, idempotency, permission, dan error contract dari database ini. API tidak boleh memperkenalkan source of truth kedua.
