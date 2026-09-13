# Workflow per Modul v0.1 - Reporting

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-H-Workflow_Per_Modul_v0.1_Reporting_TB_Putra_SR.pdf`
- Source pages: 11
- Source SHA256: `15353A166EABA7CB4BA7BCDBD27902247C9CA348D2E158273F8D0527C2AB596E`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Nilai |
| --- | --- |
| Versi | v0.1 |
| Modul | Reporting - Operational, Financial Summary, Multi-Branch & Audit<br>Reporting |
| Status | Draft for Review |
| Sumber desain | RootScripts + Toqoo + Unified Workflow Blueprint |
| Owner proses | Owner / Manager / Finance / Supervisor / Admin |
| Tahap proyek | Workflow per Modul -> Business Rules |

### Keputusan arsitektur utama

Reporting adalah read-only projection dan semantic layer di atas transaksi canonical. Laporan tidak boleh menjadi tempat memperbaiki transaksi atau stok. Setiap angka harus dapat ditelusuri sampai source transaction, status, branch, warehouse, user, dan timestamp. Laporan operasional kritis membaca sumber transaksi yang konsisten; agregasi berat dapat memakai reporting read-model/warehouse dengan data- freshness yang terlihat jelas.

- Menyatukan kekuatan laporan RootScripts yang detail dan operasional dengan UI/reporting Toqoo yang lebih modern, downloadable, serta terhubung ke kas dan stok.

- Menyediakan satu pusat laporan untuk Sales/POS, Payment & Piutang, Inventory, Transfer, Purchasing, Delivery, Return, Daily Cash, customer, produk, sales, dan audit.

- Menstandarkan definisi KPI agar angka dashboard, report, export, dan drill-down tidak berbeda antar modul atau cabang.

- Mendukung branch-level dan consolidated multi-branch reporting dengan data scope berdasarkan role.

- Menjadi input Business Rules untuk definisi revenue, return, COGS, gross profit, aging, stock valuation, data freshness, period locking, dan export policy.

| Sumber | Kekuatan yang dipertahankan | Peningkatan pada sistem baru |
| --- | --- | --- |
| RootScripts | Daily sales report; selling per member/periode; stock,<br>low-stock, order, delivery, transfer/mutation, detail<br>line item; print report. | Satukan report catalog, definisi KPI, cross-module<br>drill-down, consolidated branch, status-aware filtering,<br>dan export standar. |
| Toqoo | Report/financial tab, Unduh Laporan, Stock<br>Opname/Kartu Stok, Transaction History, Daily Cash<br>detail, modern filtering. | Tambah report lineage, cross-branch scope, metrics<br>catalog, asynchronous export, snapshot/close<br>semantics, dan audit evidence. |
| Sistem Baru | Menggabungkan operational detail dan management<br>visibility. | Satu reporting semantic layer; setiap metric punya<br>definisi, source, status inclusion, time grain,<br>permission, dan drill-down path. |

| Role | Tanggung jawab reporting | Batasan kontrol |
| --- | --- | --- |
| Kasir | Melihat own session, transaksi, receipt, daily cash,<br>settlement yang relevan. | Tidak melihat margin/cost sensitif atau cabang lain<br>kecuali permission. |
| Sales | Melihat penjualan/customer miliknya,<br>target/performance jika diaktifkan. | Tidak mengakses cost, cash variance, supplier/AP<br>tanpa permission. |
| Gudang | Melihat stock, stock card, movement, low stock,<br>transfer, receiving. | Tidak melihat financial margin/AR/AP di luar<br>kebutuhan. |
| Supervisor Toko | Monitoring operasional cabang: sales, cash, stock,<br>delivery, return, exception. | Scope default hanya cabang yang ditugaskan. |
| Finance | Payment, piutang, utang, cash, settlement, financial<br>summary, reconciliation. | Tidak mengubah source transaction dari halaman<br>report. |

<!-- Source PDF page 2 -->

| Role | Tanggung jawab reporting | Batasan kontrol |
| --- | --- | --- |
| Owner/Manager | Consolidated multi-branch, KPI, margin, aging, stock<br>value, risk/exception. | Semua akses export sensitif tetap diaudit. |
| Admin/Auditor | Configuration, audit report, data lineage, export log. | Tidak mengubah data bisnis melalui report. |

## 4. Prinsip Reporting Canonical

| Field | Value |
| --- | --- |
| Prinsip | Rule v0.1 |
| Read-only | Report tidak menyediakan edit transaksi, stok, payment, atau ledger. |
| Single definition | Satu KPI hanya punya satu definisi canonical dan versioned metric key. |
| Traceable | Aggregate -> document -> transaction -> line item -> ledger/movement harus<br>dapat ditelusuri. |
| Status aware | Draft/cancelled/void/reversed tidak boleh tercampur dengan posted/approved<br>tanpa filter eksplisit. |
| Branch aware | Semua fact memiliki branch/location dimension; consolidated report tidak<br>kehilangan origin. |
| Time aware | Bedakan transaction_date, posted_at, due_date, delivered_at, closed_at,<br>settlement_date. |
| Immutable export evidence | Formal export menyimpan filter, generated_at, requested_by, dataset/version<br>hash bila diperlukan. |
| No hidden correction | Perubahan source setelah export harus tercermin sebagai reversal/correction<br>dan dapat dibandingkan. |

## 5. Arsitektur Reporting yang Direkomendasikan

| Layer | Fungsi | Catatan |
| --- | --- | --- |
| Operational DB | Source of truth transaksi dan ledger. | Digunakan untuk detail/real-time critical lookup. |
| Reporting Read Model | Projection terdenormalisasi untuk filter, aggregation,<br>dashboard. | Event-driven / incremental; punya last_synced_at. |
| Semantic Metric Layer | Definisi KPI, formula, status inclusion, dimensions. | Menghindari formula berbeda di UI/export. |
| Report Service | Query, pagination, export, schedule, permission, audit. | Tidak menulis ke transactional tables. |
| Export Store | Hasil PDF/XLSX/CSV dan metadata request. | Retention dan permission ditentukan Business Rules. |
| Dashboard UI | Ringkasan dan drill-down. | Bukan pengganti report formal atau ledger. |

## 6. Capability Scope Reporting

| Capability | Priority | Catatan desain |
| --- | --- | --- |
| Report Center & Catalog | P0 | Satu navigasi per domain dengan role/data scope. |
| Standard Filter Engine | P0 | Date, branch, warehouse, user, customer, supplier,<br>product, category, status. |
| Sales & Margin Report | P0 | Gross, discount, return, net, COGS, gross profit sesuai<br>permission. |
| Payment & AR Aging | P0 | Collected, outstanding, due, overdue, aging bucket. |
| Inventory / Stock Card | P0 | On-hand, reserved, available, in-transit, movement,<br>valuation. |
| Transfer Report | P0 | Requested, dispatched, in-transit, received,<br>discrepancy, aging. |
| Purchasing / AP | P0 | PO, receipt, invoice, payment, outstanding, variance. |
| Delivery | P0 | Scheduled, dispatched, delivered, partial, failed, COD<br>custody. |
| Return | P0 | Sales/purchase return, disposition, refund/credit note. |

<!-- Source PDF page 3 -->

| Capability | Priority | Catatan desain |
| --- | --- | --- |
| Daily Cash | P0 | Opening, cash-in/out, expected, actual, variance, close<br>status. |
| Multi-Branch Consolidation | P0 | Owner/Finance consolidated with branch drill-down. |
| Export PDF/XLSX/CSV | P0 | Permission aware, filter metadata, async for large jobs. |
| Saved Views | P1 | User-defined reusable filter sets. |
| Scheduled Reports | P1 | Email/download inbox when delivery channel exists. |
| Alerts/Subscriptions | P1 | Low stock, overdue AR, transfer aging, variance<br>threshold. |
| BI/Data Warehouse Feed | P2 | External analytics after canonical metrics locked. |

## 7. Source-of-Truth Map

| Report Domain | Primary canonical source | Secondary context |
| --- | --- | --- |
| Sales | sales + sale_items + pricing/tax/discount snapshots | customer, sales_user, branch, fulfillment |
| Payments | payments + allocations + payment_method | cash_session, bank settlement, invoice |
| Piutang | receivables/customer_ledger + payment allocations | customer, due date, credit rule |
| Inventory | inventory_ledger/stock_movements + balance<br>projection | product, unit, warehouse, reservation |
| Transfer | transfer header/lines + transfer events | source/destination warehouse, delivery docs |
| Purchasing | PO/receipt/supplier_invoice/payment | supplier, AP ledger, inventory |
| Delivery | delivery header/lines/events/POD | sale, driver, warehouse, COD |
| Return | return header/lines/disposition/refund | sale/purchase, inventory, payment |
| Daily Cash | cash_session + cash_movements + close_snapshot | payment, cashier, counter |
| Audit | audit_log + approval_log + export_log | user, role, entity, reason |

## 8. Standard Filter Contract

| Field | Value |
| --- | --- |
| Filter | Rule |
| Date range | Wajib mendefinisikan date basis: transaction/posting/due/delivery/close/settlement. |
| Branch | Default sesuai user scope; Owner dapat All Branches. |
| Warehouse | Optional, dependent pada branch. |
| Status | Multi-select; default hanya business-valid status untuk KPI canonical. |
| Customer / Supplier | Search by code/name/alias; server-side. |
| Product / Category / Brand | Searchable dimension; product parent/eceran tetap dapat dibedakan. |
| User / Sales / Cashier / Driver | Role-specific dimension. |
| Payment method | Cash, transfer, card, giro, deposit, credit, point, other configured. |
| Amount range | Optional untuk audit/exception report. |
| Include reversed/cancelled | Default OFF; jika ON wajib diberi visual warning. |

## 9. Date & Period Semantics

- Business report harus menampilkan date basis yang dipakai; jangan memakai satu kolom "Tanggal" untuk semua arti waktu.

- Sales harian default menggunakan posted/approved transaction business date; cash reconciliation menggunakan cash-session business date;

AR aging menggunakan due date terhadap as_of_date.

- Inventory stock position adalah as-of snapshot; stock movement report menggunakan posted movement timestamp.

- Consolidated report harus mengikuti timezone branch yang dikonfigurasi dan menyimpan timestamp UTC/internal untuk konsistensi teknis.

- Period close/lock tidak menghapus koreksi; koreksi setelah close muncul sebagai adjusting/reversal event dengan audit reference.

<!-- Source PDF page 4 -->

10. Main Workflow - Generate Interactive Report

| Step | Stage | Aktivitas | System Effect |
| --- | --- | --- | --- |
| 01 | Select | User membuka Report Center dan<br>memilih report/domain. | Load allowed report catalog by role. |
| 02 | Filter | User memilih date basis, range, branch,<br>status, dimensions. | Validate data scope and query limits. |
| 03 | Query | Report Service resolve metric version<br>dan source projection. | Generate query/read model request. |
| 04 | Render | UI tampilkan summary + table +<br>pagination/charts bila relevan. | Return data with<br>generated_at/last_synced_at. |
| 05 | Drill-down | User klik metric/document/row. | Open detail preserving filter context. |
| 06 | Export | User pilih PDF/XLSX/CSV. | Create export job + audit metadata. |
| 07 | Complete | File tersedia ketika job selesai. | Store export reference/expiry and access<br>log. |

## 11. Drill-down & Data Lineage

| Level | Contoh | Requirement |
| --- | --- | --- |
| KPI | Net Sales Rp X | Click to report rows behind metric. |
| Document | Invoice / PO / Transfer / Delivery | Show status, dates, actors, linked entities. |
| Line Item | Product, qty, unit, price/cost | Show calculation snapshot. |
| Ledger/Movement | Payment allocation, inventory movement, cash<br>movement | Show source_type/source_id and reversal chain. |
| Audit | Approval, void, reopen, export | Show actor, timestamp, reason, before/after where<br>applicable. |

## 12. Sales Report Family

| Report | Metric/kolom minimum | Drill-down |
| --- | --- | --- |
| Daily Sales | Invoice count, gross sales, discount, return, tax, fees,<br>net/grand total, payment collected. | Invoice -> items -> payment. |
| Sales by Product | Qty, unit, gross, discount, return qty/value, net sales,<br>COGS, gross profit. | Product -> invoice lines. |
| Sales by Category/Brand | Net sales, qty, margin, contribution %. | Category -> product -> lines. |
| Sales by Customer | Invoice, net sales, collected, outstanding, return, average<br>ticket. | Customer ledger/invoices. |
| Sales by Salesperson | Net sales, invoices, customers, collection if attributed. | Sales -> invoices. |
| Sales by Branch | Net sales, return, gross profit, margin %, transaction<br>count. | Branch -> invoice. |
| Discount Report | Discount type/value, approver, below-min-price<br>exception. | Invoice line/approval. |

## 13. KPI Sales - Definition Draft

| Metric | Formula draft | Exclusion/notes |
| --- | --- | --- |
| Gross Sales | Sum line qty x base selling price before discount. | Posted/approved sales only. |
| Discount | Line discount + invoice discount allocated<br>consistently. | Exclude void/cancelled. |
| Sales Return | Value of approved/posted sales return. | Based on return settlement/inventory rule as locked<br>later. |
| Net Sales | Gross Sales - Discount - Sales Return. | Tax/fees treatment displayed separately. |
| COGS | Cost snapshot x sold qty, adjusted by accepted return<br>disposition. | Costing method must be locked in Business Rules. |

<!-- Source PDF page 5 -->

| Metric | Formula draft | Exclusion/notes |
| --- | --- | --- |
| Gross Profit | Net Sales - COGS. | Role-restricted. |
| Margin % | Gross Profit / Net Sales x 100. | Handle zero/negative net sales explicitly. |
| Average Ticket | Net Sales / posted invoice count. | Zero-division safe. |

## 14. Payment & Piutang Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Payment Collection | Payment date, method, amount, invoice allocation, cashier/user, branch, status. |
| Receivable Aging | Customer, invoice, invoice date, due date, outstanding, days overdue, aging bucket. |
| Customer Ledger | Debit/credit movement, invoice, payment, return/credit note, running balance. |
| Credit Exposure | Credit limit, open receivable, overdue, available credit, oldest due. |
| Payment Method Summary | Cash, transfer, card, giro, deposit, credit, point totals per period/branch. |
| Unallocated Payment | Payment received but not fully allocated; exception queue. |
| Overdue Collection | Overdue by bucket/customer/salesperson with collection status. |

## 15. Inventory Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Stock Position | On-hand, reserved, available, in-transit, min/max, unit, valuation per warehouse. |
| Stock Card | Opening, movement in/out, source document, running balance, actor, timestamp. |
| Low Stock | Available/on-hand vs min stock; reorder suggestion flag. |
| Negative Stock Exception | SKU/warehouse with negative balance and source chronology. |
| Stock Opname | System qty, counted qty, variance, value variance, status, approver. |
| Stock Valuation | Qty x costing valuation, branch/warehouse/category totals. |
| Dead/Slow/Fast Moving | Movement/sales velocity over configured lookback. |
| Unit Conversion Audit | Parent/eceran conversion movement and exception. |

## 16. Transfer Antar Cabang Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Transfer Status | Transfer ID, source/destination, request, approve, dispatch, receive, state. |
| In-Transit Aging | Dispatched not fully received, elapsed time, driver/document. |
| Transfer Discrepancy | Expected vs received, shortage/overage/damage/wrong item, resolution. |
| Branch Transfer Volume | Qty/value moved by source/destination/product/category. |
| Transfer SLA | Request-to-approve, approve-to-dispatch, dispatch-to-receive duration. |

## 17. Purchasing & AP Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Purchase Order | PO value, supplier, status, ordered/received/open qty, dates. |
| Goods Receipt | Receipt, PO/non-order source, received qty/value, discrepancy, warehouse. |
| 3-Way Match | PO vs receipt vs supplier invoice variances. |
| Supplier AP Aging | Invoice, due date, outstanding, payment, aging bucket. |
| Purchase by Supplier/Product | Qty, unit cost, total, last price, variance/trend. |
| Non-Order Receipt Exception | Reason, amount/value, approver, supplier, warehouse. |

<!-- Source PDF page 6 -->

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Purchase Return | Return qty/value, supplier, disposition/refund/credit status. |

## 18. Delivery Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Delivery Status | Delivery ID, invoice, customer, scheduled, driver, warehouse, state. |
| Delivery SLA | Schedule-to-dispatch, dispatch-to-delivery, on-time rate. |
| Failed/Rescheduled | Reason, attempt count, next schedule, responsible actor. |
| Partial Delivery | Ordered vs delivered vs remaining quantities. |
| COD Custody | Collected, driver held, handed over, received by cash session, dispute. |
| Driver/Courier Performance | Trips, delivered, failed, on-time, COD handover exceptions. |

## 19. Return Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Sales Return | Request/approval/received/refund/credit note, customer, item, reason, condition. |
| Purchase Return | Supplier, item, qty/value, reason, dispatch/acknowledgement/refund/credit. |
| Return Disposition | Restock, damaged, quarantine, scrap, supplier return quantities/value. |
| Refund Report | Refund method, amount, payment reference, approver, status. |
| Return Rate | Return value/qty as % of sales by product/category/customer/branch. |

## 20. Daily Cash Report Family

| Field | Value |
| --- | --- |
| Report | Isi minimum |
| Cash Session Summary | Opening, cash-in, cash-out, expected, actual, variance, open/close time. |
| Cash Movement | Source type/id, direction, amount, actor, timestamp, reversal chain. |
| Payment Channel Reconciliation | Tender totals vs payment ledger/settlement by session. |
| Variance Report | Short/over, tolerance, recount, approver, reason, branch/cashier. |
| Cash Transfer/Handover | From/to drawer/safe/driver, amount, dual acknowledgement. |
| Open Session Exception | Session still open, duration, cashier/counter, pending issue. |

## 21. Customer, Supplier, Product & Sales Performance

| Field | Value |
| --- | --- |
| Dimension | KPI/insight |
| Customer | Net sales, frequency, average ticket, outstanding AR, overdue, return rate, deposit. |
| Supplier | Purchase value, receipt variance, AP, return, lead time, last/average cost. |
| Product | Net sales, qty, margin, stock, turnover, return rate, last sale/purchase. |
| Category/Brand | Sales contribution, margin, stock value, slow-moving share. |
| Salesperson | Sales, customer count, average ticket, credit sales/collection attribution. |
| Branch | Sales, margin, cash variance, AR/AP, stock value, transfer, delivery, return. |

<!-- Source PDF page 7 -->

## 22. Owner / Management Consolidated Dashboard

| Widget/KPI | Default scope | Drill-down |
| --- | --- | --- |
| Net Sales & Growth | Today/MTD vs previous comparable period, all allowed<br>branches. | Branch -> invoice. |
| Gross Profit / Margin | MTD, role-restricted. | Branch/category/product. |
| Cash Collected vs Outstanding AR | Today/MTD + aging. | Payment/customer. |
| Stock Value & Low Stock | As-of now. | Warehouse/product. |
| Purchase & AP | MTD purchase; AP aging. | Supplier/invoice. |
| Transfer In Transit | Current open. | Transfer detail. |
| Delivery Exceptions | Current failed/overdue. | Delivery detail. |
| Return Rate | MTD/value and qty. | Return detail. |
| Cash Variance | Today/MTD. | Cash session. |
| Operational Alerts | Exceptions requiring action. | Source record/approval queue. |

### Batasan financial reporting

Sistem baru dapat menyediakan operational financial summary seperti net sales, COGS, gross profit, AR/AP, cash dan stock valuation. Ini belum otomatis menjadi General Ledger/accounting statutory report. Jika kelak dibutuhkan P&L/Balance Sheet resmi, perlu accounting chart-of-accounts dan posting rules tersendiri.

## 23. Operational Dashboard vs Formal Report

| Jenis | Karakteristik | Use case |
| --- | --- | --- |
| Dashboard | Fast, summarized, near-real-time, interactive. | Monitoring & action. |
| Interactive Report | Filterable table, drill-down, pagination. | Investigation & reconciliation. |
| Formal Export | Stable layout/data set, filter metadata, generated<br>timestamp. | Approval, archive, external sharing. |
| Transaction Document | Invoice/receipt/surat jalan/PO/return document from<br>immutable snapshot. | Legal/operational evidence. |
| Audit Extract | Entity history, approvals, before/after, export log. | Audit/internal control. |

## 24. Export, Print, dan Download Workflow

| Field | Value |
| --- | --- |
| Format | Rule |
| PDF | Untuk formal summary/print; header menampilkan report name, period, filters,<br>generated by/time. |
| XLSX | Untuk analysis; numeric/date fields typed, not flattened text; include metadata<br>sheet. |
| CSV | Untuk raw tabular export; UTF-8, documented delimiter/decimal policy. |
| Print | Menggunakan printable view atau generated PDF; tidak print DOM dashboard<br>mentah. |
| Large Export | Asynchronous job; UI memberi status queued/running/completed/failed. |
| Sensitive Export | Role permission + audit log; optional watermark/user identity later. |

25. Main Workflow - Export Report

| Step | Stage | Aktivitas | System Effect |
| --- | --- | --- | --- |
| 01 | Request | User klik Export dan memilih format. | Capture report key, metric version,<br>filters, scope. |
| 02 | Authorize | System validasi role, branch scope,<br>sensitive columns. | Reject unauthorized fields/scope. |

<!-- Source PDF page 8 -->

| Step | Stage | Aktivitas | System Effect |
| --- | --- | --- | --- |
| 03 | Queue | Small job sync; large job asynchronous. | Create report_export job. |
| 04 | Generate | Query consistent snapshot/read model. | Create file + row count +<br>checksum/metadata. |
| 05 | Publish | File tersedia di UI/download inbox. | Record completed_at/expiry. |
| 06 | Audit | Download dicatat. | export_log with user/IP/device if<br>available. |

## 26. Data Freshness & Consistency

| Report type | Freshness target draft | UI requirement |
| --- | --- | --- |
| Transaction detail / receipt | Immediate / transactional. | No stale badge; source DB. |
| Cash session / critical stock detail | Seconds / near-real-time. | Show last refreshed. |
| Operational dashboard | <= 1-5 minutes where read model used. | Show data updated at. |
| Heavy consolidated analytics | <= 15 minutes acceptable for MVP/P1. | Prominent last_synced_at. |
| Formal period snapshot | Immutable as generated/closed. | Show snapshot/period version. |

## 27. Period Close, Snapshot, dan Reproducibility

- Formal report yang digunakan untuk close/reconciliation harus dapat direproduce berdasarkan metric version, filters, period, and source snapshot/version.

- Jika source transaction dikoreksi setelah period close, koreksi tampil pada adjustment period atau restatement policy yang diputuskan Business Rules.

- Dashboard current-state tidak dianggap historical evidence; historical report menggunakan effective/posted data pada period yang relevan.

- Inventory valuation as-of date wajib memakai movement/cost history, bukan current price dikalikan historical quantity.

- Export metadata minimal: report_key, version, requested_by, generated_at, filters, branch scope, row count, data freshness marker.

## 28. Metric Catalog - Governance

| Field metric definition | Contoh |
| --- | --- |
| metric_key | sales.net_sales |
| display_name | Net Sales |
| version | v1 |
| formula | gross_sales - discount - approved_sales_return |
| source facts | sale_items, sales, returns |
| included status | POSTED/APPROVED as applicable |
| date basis | sales.business_date / posted_at |
| dimensions | branch, product, category, customer, sales_user |
| permissions | margin/cost role restriction where applicable |
| drill-down report | sales_detail |
| owner | Finance/Product Owner |
| effective_from | Configuration release date |

## 29. Access Control & Data Scope

| Field | Value |
| --- | --- |
| Control | Rule |
| Report permission | User must have report_key capability. |
| Row-level scope | Branch/warehouse/customer/sales scope applied server-side, never only in UI. |
| Column-level permission | Cost, margin, credit limit, bank info, identity fields can be hidden. |
| Export permission | Can be stricter than view permission. |

<!-- Source PDF page 9 -->

| Field | Value |
| --- | --- |
| Control | Rule |
| Cross-branch | Explicit role/scope; not inferred from UI dropdown availability. |
| Audit | Sensitive report view/export can be logged. |
| Impersonation/debug | Admin support action must be explicit and auditable if implemented. |

## 30. Alerts & Exception Reporting

| Alert/Exception | Trigger draft |
| --- | --- |
| Low / Negative Stock | available/on-hand below threshold or negative. |
| Overdue Receivable | due_date < as_of_date and outstanding > 0. |
| Transfer Aging | dispatched not fully received beyond SLA. |
| Delivery Failed/Overdue | failed or scheduled but not completed beyond tolerance. |
| Cash Variance | abs(variance) > tolerance. |
| Non-Order Receipt | posted exception requiring review. |
| Below Minimum Price | sale line approved below configured minimum. |
| Unallocated Payment | payment amount not fully allocated. |
| Open Cash Session | session open beyond expected shift duration. |

## 31. Reporting State Model

| Object | States |
| --- | --- |
| Interactive Query | REQUESTED -> RUNNING -> COMPLETED / FAILED / CANCELLED |
| Export Job | QUEUED -> RUNNING -> COMPLETED / FAILED / EXPIRED |
| Scheduled Report | ACTIVE / PAUSED / DISABLED; each run has Export Job state |
| Formal Snapshot | GENERATING -> LOCKED; correction creates new version, not overwrite |

## 32. Reporting Data Objects - Candidate

| Object/Table | Tujuan |
| --- | --- |
| report_catalog | Report key, domain, default filters, supported formats, role capability. |
| metric_catalog | Metric key/version/formula metadata/owner/effective dates. |
| report_saved_view | User/team saved filters and column layout. |
| report_export_job | Request, status, format, scope, file reference, expiry, error. |
| report_export_log | View/download audit and metadata. |
| report_snapshot | Formal period/report snapshot identity and version. |
| report_schedule | Recurring report setup when enabled. |
| report_alert_subscription | User/role alert preferences when enabled. |
| report_read_model_* | Domain-specific projections/materialized views, implementation choice later. |

## 33. Integration Events

| Event | Reporting effect |
| --- | --- |
| SalePosted / SaleReversed | Update sales/payment/COGS projections. |
| PaymentPosted / Reversed | Update collection, AR, cash/payment method. |
| InventoryMovementPosted | Update stock balance/card/valuation projection. |
| TransferStateChanged | Update transfer status/aging/discrepancy. |

<!-- Source PDF page 10 -->

| Event | Reporting effect |
| --- | --- |
| GoodsReceiptPosted | Update purchasing/stock/AP match. |
| DeliveryStateChanged | Update delivery/SLA/COD. |
| ReturnPosted / RefundPosted | Update return/net sales/payment/stock. |
| CashSessionClosed | Update cash reconciliation/variance. |
| MasterDataChanged | Refresh dimensions without rewriting historical transaction snapshots. |
| ApprovalCompleted | Update exception/approval reporting. |

## 34. Error Handling & Exception Scenarios

| Field | Value |
| --- | --- |
| Scenario | Expected behavior |
| Read model lag | Show last_synced_at; critical drill-down may read canonical source. |
| Large query | Require narrower filters or queue async job; never freeze UI. |
| Unauthorized branch/column | Server rejects; do not silently expose then hide client-side. |
| Metric definition changed | Increment metric version/effective date; historical export remains reproducible. |
| Duplicate export request | Can reuse existing completed job if identical and still valid, or create new audited<br>request. |
| Source reversal after export | New report reflects reversal; original export remains immutable evidence. |
| Missing dimension/master | Display fallback code/Unknown and create data-quality exception; do not drop fact<br>row. |
| Data mismatch dashboard vs detail | Expose data freshness/version; escalate as consistency defect. |
| PDF/XLSX generation failure | Job FAILED with retriable reason; no partial file presented as complete. |
| Zero/negative values | Preserve valid business values; do not coerce to zero except formula-specific safe<br>handling. |

## 35. Role Capability Matrix

| Action | Cashier | Supervisor | Finance | Owner/Admin |
| --- | --- | --- | --- | --- |
| Own session/transactions | Y | Y | Y | Y |
| Branch operational reports | Limited | Y | Y | Y |
| Cross-branch consolidated | N | Limited | Y | Y |
| Cost / margin | N | Optional | Y | Y |
| AR/AP aging | Limited | View branch | Y | Y |
| Stock valuation | N | Optional | Y | Y |
| Audit report | Own actions | Branch | Y | Y |
| Export PDF/CSV/XLSX | Limited | Y | Y | Y |
| Schedule report | N | Optional | Y | Y |
| Manage metric definition | N | N | N | Admin/Product Owner only |

## 36. Acceptance Checkpoint - Workflow Level

- Setiap KPI pada dashboard dan report memiliki metric key/version dan formula yang sama.

- User tidak dapat melihat data cabang/kolom di luar server-side permission scope.

- Sales, payment, stock, transfer, purchase, delivery, return, dan cash report dapat drill-down ke source document/ledger.

- Cancelled/void/reversed tidak masuk KPI canonical kecuali explicit filter/report meminta.

- Export menyimpan period/filter/branch scope/generated timestamp/requested_by dan dapat diaudit.

- Large export tidak memblok UI dan memiliki job status yang jelas.

- Inventory stock card running balance dapat direkonsiliasi dengan inventory ledger.

- AR aging total dapat direkonsiliasi dengan customer ledger outstanding.

- Daily Cash report dapat direkonsiliasi dengan cash movements dan close snapshot.

- Consolidated report total sama dengan penjumlahan branch report untuk metric/version/filter yang identik.

<!-- Source PDF page 11 -->

- Report tidak menyediakan edit source transaction.

- Data freshness terlihat jika menggunakan asynchronous read model.

## 37. Dependency

| Dependency | Mengapa diperlukan |
| --- | --- |
| Semua workflow transactional | Reporting hanya benar jika source status/ledger/event canonical. |
| Master Data/Admin | Branch, warehouse, product, category, brand, unit, users, customer/supplier<br>dimensions. |
| RBAC/Data Scope | Server-side report/column/export permissions. |
| Audit & Approval Engine | Exception, approval, reversal, export lineage. |
| Document Service | Invoice, receipt, surat jalan, PO, return, formal PDF. |
| Background Job/Queue | Large export, schedules, read-model refresh. |
| File Storage | Export artifact lifecycle and access control. |
| Notification | Scheduled report/alert delivery when enabled. |
| Metric Catalog | Single source of KPI definitions. |

## 38. Open Decisions untuk Tahap Business Rules

| Decision | Pilihan yang perlu dikunci | Rekomendasi awal |
| --- | --- | --- |
| Sales recognition date | Transaction / posted / delivery date. | Use posted business date for operational sales; delivery<br>metric separate. |
| Return effect on sales | Request / approved / received / refund state. | Use posted/approved financial return event; inventory<br>effect separate. |
| COGS method | Weighted average / FIFO / other. | Lock before gross-profit report. |
| Stock valuation | Costing source and as-of rule. | Inventory ledger cost snapshot. |
| AR aging buckets | e.g. current, 1-30, 31-60, 61-90, >90. | Use standard buckets, configurable if needed. |
| Data freshness SLA | Real-time vs N-minute by report type. | Critical detail realtime; analytics projection <=5-15 min. |
| Period close/restatement | Adjust next period / reopen / restate. | Controlled adjustment/restate with versioning. |
| Export retention | Days/months/permanent. | Define by report sensitivity and operational need. |
| Scheduled report delivery | In-app/email/WhatsApp. | In-app first; external channel later. |
| Sensitive fields | Which roles can view cost/margin/credit/bank data. | Least privilege; Owner/Finance default. |
| Dashboard comparison | Previous day/month/year comparable logic. | Define same-length prior period and configurable<br>comparison. |
| Slow-moving rule | Days without sale / turnover threshold. | Lock per product/category profile. |
| SLA thresholds | Transfer/delivery/open cash aging. | Configurable by branch/process. |
| Rounding/decimal | Rupiah, fractional quantity, unit conversion. | Central monetary/quantity precision rules. |

## 39. Rekomendasi Lock untuk Tahap Berikutnya

- Lock Reporting sebagai read-only semantic/reporting layer, bukan modul koreksi data.

- Lock metric catalog dan status inclusion rules sebelum database/report API final.

- Lock source-of-truth map dan date basis per report agar angka antar modul tidak bertentangan.

- Lock branch/column/export permission sebagai server-side control.

- Lock export metadata dan drill-down lineage sebagai P0 untuk auditability.

- Business Rules berikutnya harus menetapkan revenue/return recognition, costing/COGS, aging buckets, data freshness, period restatement, sensitive metrics, dan SLA thresholds.

### Status dokumen

Workflow Reporting v0.1 siap direview dan digunakan sebagai input tahap Business Rules. Field database, endpoint API, wireframe, dan acceptance criteria detail belum dianggap final sampai definisi metric dan open reporting rules di atas dikunci.
