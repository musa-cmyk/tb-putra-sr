# Workflow per Modul v0.1 - Master Data / Admin

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-I-Workflow_Per_Modul_v0.1_Master_Data_Admin_TB_Putra_SR.pdf`
- Source pages: 11
- Source SHA256: `70A388190430CC682EBBE8230F7629F7F57C908902F45BD31FFF18258B4926C3`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Nilai |
| --- | --- |

Versi v0.1

| Modul | Master Data & Administration - Canonical Configuration, Identity,<br>Access & Reference Data |
| --- | --- |

Multi-branch, multi-warehouse, product/SKU, partner, policy, users, Cakupan permissions, devices, numbering, settings, audit

| Field | Value |
| --- | --- |
| Sumber desain | Feature Matrix + seluruh workflow Sales/POS s.d. Reporting + observasi<br>RootScripts dan Toqoo |

Tahap berikutnya Business Rules

| Status | Draft for Review - keputusan policy detail belum dikunci |
| --- | --- |

Keputusan arsitektur utama Master Data menjadi canonical shared configuration untuk seluruh sistem dan seluruh cabang. Data referensi global (mis. kategori, brand, unit, payment method) hanya punya satu identitas canonical; data operasional tertentu boleh memiliki scope cabang, gudang, counter, atau user. Modul Admin mengatur identitas, akses, organisasi, device, approval, numbering, integrasi, dan system policy; modul Master Data mengatur business reference data yang dipakai transaksi.

- Menyediakan satu sumber data referensi yang konsisten agar Sales/POS, Payment, Inventory, Transfer, Purchasing, Delivery, Return, Daily Cash, dan Reporting tidak memakai master yang berbeda-beda.

- Memisahkan tanggung jawab Administration (security, access, organization, configuration) dari Master Data (business reference data) agar navigasi, ownership, dan approval lebih jelas.

- Mendukung multi-cabang dengan konfigurasi global dan override/scoping yang terkontrol tanpa membuat duplikasi master per cabang.

- Menjamin perubahan master yang kritis versioned, effective-dated, auditable, dan tidak merusak transaksi historis.

- Menjadi dasar tahap Business Rules untuk mengunci validation rule, approval threshold, permission, duplicate handling, merge policy, migration policy, dan effective dating.

| Sumber | Fitur yang terlihat | Keputusan pada sistem baru |
| --- | --- | --- |

Admin > Registrasi Pertahankan kedalaman multi-toko dan reference Pengguna/Toko/Barang/Satuan; data Karyawan; RootScripts master, tetapi satukan struktur, role scope, audit, multi-toko; branch selector; Member/Klien; dan hindari master tersebar di banyak menu. Rekanan; min/max stock.

| Toqoo | Products > SKU Master, Kategori 1/2/3, Brand,<br>Unit; Relasi; Master > Sales, Daftar Rekening,<br>Credit Subscription; profile toko; pengaturan stok. | Pertahankan UI master yang lebih modern,<br>category hierarchy, product parent/eceran, bank<br>account, customer details; tambah<br>supplier/warehouse/device/RBAC/approval<br>governance. |
| --- | --- | --- |

Satu canonical ID, external legacy code mapping, Sistem Baru Unified master + admin governance. scoping, maker-checker, versioning, import staging, audit trail, dan dependency protection.

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 2 -->

## 3. Perbedaan Admin vs Master Data

| Area | Admin | Master Data |
| --- | --- | --- |

Siapa boleh melakukan apa, di organisasi/cabang Data referensi bisnis yang dipilih/dipakai oleh Fokus mana, dengan device/approval/policy apa. transaksi.

| Contoh | User, role, permission, branch, warehouse,<br>counter, device, approval matrix, document<br>numbering, integration, settings, audit. | Product/SKU, category, brand, unit, customer,<br>supplier, pricing, tax, payment method,<br>bank/payment channel, delivery zone, reason code. |
| --- | --- | --- |

Functional data owner: Inventory Admin, Owner utama Owner / System Admin / authorized Admin. Purchasing, Finance, Sales Admin sesuai domain.

| Risiko jika salah | Unauthorized access, salah scope cabang, approval<br>bypass, numbering collision, security incident. | Harga/stok/customer/supplier salah, laporan tidak<br>konsisten, transaksi gagal atau salah posting. |
| --- | --- | --- |

Menu Master Data yang terstruktur per domain; UI recommendation Menu khusus Administration; akses terbatas. sebagian role hanya read-only.

## 4. Aktor, Role, dan Tanggung Jawab

| Role | Tanggung jawab | Batasan utama |
| --- | --- | --- |

Tidak melakukan hard-delete data historis; Menetapkan organisasi, role, high-risk approval, Owner / Super Admin perubahan kritis tetap melalui audit/maker- system policy, branch scope, audit oversight. checker.

| System Admin | Kelola user, role, permission, branch scope,<br>warehouse/counter/device, settings, numbering,<br>integrations. | Tidak otomatis memiliki hak financial approval<br>atau price override. |
| --- | --- | --- |

Kelola/approve master yang scope-nya cabang; Tidak mengubah global canonical master tanpa Branch Manager staff assignment; local configuration dalam policy permission. pusat.

| Inventory Admin / Gudang | Product-SKU, UOM conversion, min/max,<br>storage/location mapping, barcode, stock policy<br>request. | Cost/price sensitif dan global delete dibatasi. |
| --- | --- | --- |

Supplier, purchasing reference, supplier payment Tidak mengubah payment/finance policy tanpa Purchasing / Supplier Admin terms, procurement-related master. approval.

| Finance Admin | Tax, payment method, bank account, credit term,<br>customer credit setting, settlement configuration. | Tidak mengubah SKU/stock policy kecuali<br>diberikan scope. |
| --- | --- | --- |

Customer/member, sales person, price level Credit limit dan below-minimum price tetap Sales Admin assignment, customer terms request. mengikuti approval.

| Auditor / Reviewer | Read-only access ke master history, approvals,<br>import log, security change, merge log. | Tidak dapat membuat/mengubah master. |
| --- | --- | --- |

## 5. Prinsip Canonical Master Data

| Field | Value |
| --- | --- |
| Prinsip | Rule v0.1 |

Setiap entity memiliki internal immutable ID. Legacy code Canonical ID RootScripts/Toqoo disimpan sebagai external_code/source_mapping, bukan primary key.

| Field | Value |
| --- | --- |
| Global vs Scoped | Master global tidak diduplikasi per cabang. Override hanya untuk field yang<br>secara eksplisit diizinkan dan selalu menyimpan scope. |

Data yang pernah direferensikan transaksi tidak boleh hard-delete; gunakan No destructive delete inactive/end-date/merge.

| Field | Value |
| --- | --- |
| Historical integrity | Perubahan nama, harga, tax, term, atau policy tidak mengubah fakta historis;<br>transaksi menyimpan snapshot/reference version yang diperlukan. |

Perubahan sensitif dapat memiliki effective_from/effective_to agar Effective dating perubahan future-dated dan historis dapat direproduce.

| Field | Value |
| --- | --- |
| Maker-checker | Perubahan high-risk dibuat oleh maker dan berlaku setelah checker/approver<br>menyetujui. |

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 3 -->

| Field | Value |
| --- | --- |
| Prinsip | Rule v0.1 |

Create/update/approve/reject/deactivate/reactivate/merge/import dicatat Audit first dengan actor, timestamp, before/after, reason, source.

## 6. Rekomendasi Struktur Navigasi Final

| Menu utama | Submenu final | Catatan |
| --- | --- | --- |

Products & SKU; Category; Brand; Unit & Conversion; Customers; Suppliers; Pricing; Tax; Fokus reference data bisnis. Produk dapat punya Master Data Payment Methods; Banks/Payment Channels; tab parent SKU dan retail/conversion SKU. Delivery Zones; Reason Codes.

| Administration | Users; Roles & Permissions;<br>Employees/Assignments; Organization &<br>Branches; Warehouses/Bins;<br>Counters/Devices/Printers; Approval Matrix;<br>Document Numbering; Policies; Notifications;<br>Integrations; Import Jobs; Audit Logs; System<br>Settings. | Fokus identity/access/configuration. Hanya role<br>tertentu melihat seluruh submenu. |
| --- | --- | --- |

Sales/POS; Inventory; Purchasing; Transfer; Tidak menyimpan master lokal sendiri; selalu refer Operational menu Delivery; Return; Daily Cash; Reporting. canonical master.

## 7. Master Data Ownership & Source of Truth

| Domain | Canonical owner | Scope default | Source-of-truth final |
| --- | --- | --- | --- |

Organization / Branch System Admin / Owner Global New System

| Warehouse / Bin / Counter / Device | System Admin + Branch Manager | Branch | New System |
| --- | --- | --- | --- |

Product / SKU / Barcode Inventory/Product Admin Global product; branch availability New System

| Category / Brand / Unit | Product Admin | Global | New System |
| --- | --- | --- | --- |

Global relationship; branch Customer / Member Sales Admin / Finance New System interaction

| Supplier / Partner | Purchasing Admin | Global | New System |
| --- | --- | --- | --- |

Pricing / Minimum Price / Price Authorized Pricing Admin Global + allowed branch override New System Level

| Tax / Payment / Bank / QRIS | Finance Admin | Global + branch account mapping | New System |
| --- | --- | --- | --- |

Credit Term / Credit Limit Finance / Credit Approver Customer + optional branch policy New System

| Approval Matrix / Numbering /<br>Policies | System Admin / Owner | Global + scoped rules | New System |
| --- | --- | --- | --- |

## 8. Struktur Organisasi dan Multi-Cabang

- Hierarchy minimal: Company -> Branch/Store -> Warehouse -> Bin/Location dan Branch -> Counter/Terminal.

- User assignment dapat multi-branch; active_branch context harus eksplisit pada transaksi dan tidak hanya ditentukan dari UI dropdown.

- Warehouse wajib terkait satu branch kecuali future central/distribution warehouse didesain khusus.

- Counter/terminal mempunyai branch, device identity, printer profile, receipt template, dan optional cash-session requirement.

- Global master dapat diberi availability scope; contoh SKU aktif global tetapi belum dijual pada cabang tertentu.

| Entity | Field minimum | Control |
| --- | --- | --- |

code, name, legal/display name, address, phone, Code unik; deactivation dicek dependency open Branch timezone, tax profile, active status transaction/warehouse.

| Warehouse | code, branch_id, name, type, allow_sale,<br>allow_receipt, active | Tidak boleh pindah branch setelah mempunyai<br>movement tanpa controlled migration. |
| --- | --- | --- |

Optional P1; mandatory jika bin-level stock Bin/Location warehouse_id, code, name, type, active diaktifkan.

| Counter/Terminal | branch_id, code, device_id, printer_profile, status | Unique active device binding; audit login/session. |
| --- | --- | --- |

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 4 -->

## 9. User & Account Lifecycle

### 9.1 Main Workflow - User Account

| Step | Aksi | System control |
| --- | --- | --- |

Validasi unique username/email/employee 1 Admin membuat user atau mengundang account. binding.

| 2 | Assign role dan scope branch/warehouse/counter. | Least privilege; no implicit all-branch kecuali role<br>memiliki global scope. |
| --- | --- | --- |

3 Jika role kritis, approval admin/owner. Maker tidak boleh approve request-nya sendiri.

| 4 | Account ACTIVE setelah credential setup. | Password/MFA policy sesuai keputusan Business<br>Rules. |
| --- | --- | --- |

User beroperasi dan menghasilkan audit/session Permission dicek server-side pada setiap protected 5 history. action.

| 6 | Transfer/suspend/lock/deactivate. | Session revoked sesuai security policy; transaksi<br>historis tetap refer user ID. |
| --- | --- | --- |

7 Reactivate bila diizinkan. Role/scope direview kembali sebelum active.

## 10. RBAC + Scope Model

Model permission yang direkomendasikan Authorization = Role Permission x Data Scope x Record/Action Constraint. Contoh: role Gudang boleh RECEIVE_TRANSFER, tetapi hanya warehouse W1 dan W2; role Kasir boleh POST_SALE hanya pada branch/counter assignment aktif. Permission harus diverifikasi server-side, bukan hanya menyembunyikan tombol di UI.

| Komponen | Contoh | Rule |
| --- | --- | --- |

product.read, product.update, sale.post, Permission Atomic capability; hindari satu role monolitik. refund.approve, user.manage

| Scope | company, branch[], warehouse[], counter[],<br>own_record | Dapat lebih sempit dari role. |
| --- | --- | --- |

max_discount, max_refund, below_min_price, Action tertentu tetap membutuhkan approval jika Constraint credit_override melewati threshold.

| Sensitive field | cost, margin, credit_limit, bank_account,<br>audit_security | Field-level visibility dapat dibatasi. |
| --- | --- | --- |

## 11. Employee, Cashier, Sales, Driver, Warehouse Staff Master

| Entity/Assignment | Field minimum | Catatan |
| --- | --- | --- |

Dapat terkait ke user account, tetapi employee != Employee employee_code, name, phone, employment_status user.

| Cashier Assignment | employee/user, branch, counter, effective date | Dipakai Daily Cash/POS; satu user dapat memiliki<br>beberapa assignment tetapi satu active context per<br>session. |
| --- | --- | --- |

Sales Assignment employee, branch/territory, active Dipakai transaksi dan performance report.

| Driver/Courier | employee/vendor, phone, vehicle optional, branch | Dipakai Delivery; status active dan availability<br>terpisah. |
| --- | --- | --- |

Warehouse Staff employee/user, warehouse scope, role Dipakai picking/receiving/opname/transfer audit.

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 5 -->

## 12. Product / SKU Master

| Area | Rule v0.1 |
| --- | --- |

Identitas komersial utama: product_code, name, brand, category, description, Product Parent tax profile, status.

| Field | Value |
| --- | --- |
| SKU | Sellable/stockable unit dengan sku_code, barcode, UOM, conversion,<br>minimum/standard price, inventory attributes. |

Child/alternate SKU memiliki conversion ke base stock unit; conversion Retail / Eceran SKU tidak boleh mengubah historical transaction.

| Field | Value |
| --- | --- |
| Barcode | Unique pada active SKU kecuali controlled multi-barcode alias. Print<br>barcode merupakan output dari canonical SKU. |

Branch availability SKU global dapat active/inactive per branch; price/stock policy dapat scoped.

| Field | Value |
| --- | --- |
| Critical changes | Base UOM, conversion factor, stockability, tax profile, item type<br>memerlukan checker jika sudah memiliki transaksi. |

RootScripts MT code dan Toqoo SKU ID disimpan pada external_identifier Legacy mapping table agar migration/reconciliation dapat ditelusuri.

## 13. Category, Brand, Unit & Conversion

- Category hierarchy direkomendasikan flexible tree, bukan hard-code Kategori 1/2/3 sebagai tabel terpisah. UI tetap dapat menampilkan level 1/2/3.

- Brand adalah global reference dan dapat memiliki alias untuk hasil migration/deduplication.

- Unit/UOM memiliki code, display name, precision, category/type. Conversion didefinisikan per SKU bila faktor tergantung produk.

- Conversion yang sudah dipakai transaksi tidak diedit in-place; create new effective version.

## 14. Customer / Member / Partner / Supplier Master

| Entity | Field utama | Governance |
| --- | --- | --- |

customer_code, type, name, alias, phone, email, Duplicate detection by normalized name/phone/tax Customer address, contact, payment term, tax identity ID; credit fields restricted. optional, status

| Customer Type | Retail individual, project individual, company,<br>store/reseller; extensible | Type tidak hard-code pada UI; reference master. |
| --- | --- | --- |

supplier_code, name, contact, phone, address, tax Supplier from RootScripts Rekanan/Partner Supplier info, payment term, category/scope migrated with legacy code.

| Merge | Survivor canonical ID + merged alias mapping | No transaction re-write without controlled<br>migration; historical references remain resolvable. |
| --- | --- | --- |

Existing receivable/payable/open order still Deactivate Stop selection in new transaction accessible until settled.

## 15. Pricing, Tax, Payment, Bank & Credit Configuration

| Config | Scope | Rule |
| --- | --- | --- |

Standard Price SKU + optional branch Effective-dated; update history retained.

| Minimum Price | SKU + optional branch | Below-minimum sale requires<br>permission/approval; hidden from unauthorized<br>role. |
| --- | --- | --- |

Assignment versioned; conflict resolution defined Price Level Customer segment/wholesale/project in Business Rules.

| Tax/VAT | Tax code/profile | Tax rate/effective period; historical invoice locks<br>applied tax snapshot. |
| --- | --- | --- |

Active methods can be scoped branch/counter; Cash, transfer, QRIS, debit/credit, giro, deposit, Payment Method settlement account mapping required where piutang relevant.

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 6 -->

| Config | Scope | Rule |
| --- | --- | --- |
| Bank/Payment Channel | Bank account, QRIS/acquirer, transfer channel | Sensitive details permissioned; account active<br>dates tracked. |

Credit Term Customer/default segment Days/due date rule; Finance-owned.

| Credit Limit | Customer | Limit, temporary override, effective date,<br>approver; full audit. |
| --- | --- | --- |

## 16. Delivery, Document Numbering, Reason Codes & Approval

| Domain | Contoh | Control |
| --- | --- | --- |

Can be branch scoped; Delivery workflow Delivery Zone Area/zone, default fee, serviceability consumes snapshot.

| Courier/Driver | Internal driver or external courier | Assignment/availability; no direct stock<br>ownership. |
| --- | --- | --- |

SALE, PAYMENT, AR, TRANSFER, PO, GR, Unique sequence per configured scope; no reuse Document Numbering DELIVERY, RETURN, CASH_SESSION after void.

| Reason Codes | Void, return, stock adjustment, discrepancy, cash<br>variance, merge, deactivate | Structured reason required for audit; free-text note<br>optional. |
| --- | --- | --- |

Versioned and effective-dated; supports multi- Approval Matrix Action + amount/threshold + role + scope + level level and maker-checker.

## 17. Inventory, Credit, Return & Operational Policy Configuration

| Policy | Scope | Examples |
| --- | --- | --- |

BLOCK / APPROVAL / Negative Stock Company/branch/warehouse ALLOW_WITH_ALERT.

| Reservation | Branch/warehouse/item type | Reserve on cart vs confirmed sale; expiry policy. |
| --- | --- | --- |

Min/Max Stock SKU x warehouse Low-stock threshold and replenishment signal.

| Stock Opname | Warehouse | Approval, freeze/count behavior, tolerance. |
| --- | --- | --- |

Credit Policy Customer/segment/branch Limit, terms, overdue block/warn, override role.

| Return Condition | Global reference | Resellable, damaged, quarantine, scrap, supplier-<br>return candidate. |
| --- | --- | --- |

Return-to-stock, quarantine, scrap, purchase Return Disposition Warehouse/policy return.

## 18. System Settings: Language, Theme, Locale, Timezone, Currency

- Language UI minimal Indonesian dan English; semua label, validation messages, menu, status, print labels, dan empty/error states wajib menggunakan translation key, bukan hard-coded mixed language.

- Theme Light/Dark adalah user preference; tidak mengubah semantic color status atau printed document.

- Locale menentukan format tanggal/angka/display currency; canonical stored value tetap locale-independent.

- Timezone default per branch; internal timestamp disimpan konsisten dan report menggunakan business timezone yang jelas.

- Base currency awal IDR; desain data type tidak menghalangi future multi-currency, tetapi P0 tidak wajib multi-currency.

## 19. Notification Configuration

| Notification | Trigger | Recipient rule |
| --- | --- | --- |

Low stock available <= configured threshold Inventory Admin / Branch Manager sesuai scope.

| Overdue AR | invoice melewati due date | Finance / Sales owner / Manager. |
| --- | --- | --- |

Approval pending request dibuat atau mendekati SLA Approver level aktif.

| Transfer discrepancy | receipt != dispatched | Source/Destination warehouse + manager. |
| --- | --- | --- |

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 7 -->

| Notification | Trigger | Recipient rule |
| --- | --- | --- |

Cash variance close variance > threshold Branch Manager / Finance.

| Security change | role/scope/password/MFA critical change | System Admin / Owner / audit channel. |
| --- | --- | --- |

## 20. Master Record State Model

| State | Makna | Action |
| --- | --- | --- |

DRAFT Record belum tersedia untuk transaksi. Edit / submit / discard.

| PENDING_APPROVAL | Menunggu checker jika classified critical. | Approve / reject / return for revision. |
| --- | --- | --- |

ACTIVE Dapat dipilih sesuai scope/effective date. Update via new version / deactivate.

| INACTIVE | Tidak dapat dipakai transaksi baru, tetap tersedia<br>historis. | Reactivate jika dependency/policy<br>memungkinkan. |
| --- | --- | --- |

MERGED Record alias menunjuk canonical survivor. Read-only; lookup diarahkan ke survivor.

| ARCHIVED | Tidak aktif dan hanya historical/search by<br>permission. | No operational selection. |
| --- | --- | --- |

## 21. Maker-Checker dan Critical Change Classification

| Perubahan | Default class | Rekomendasi approval |
| --- | --- | --- |

Rename non-critical description Low Immediate jika tidak mengubah meaning.

| Price/minimum price | High | Pricing/Manager approval sesuai threshold. |
| --- | --- | --- |

Inventory Manager + audit; future-effective only UOM conversion / base stock unit Critical bila sudah dipakai.

| Customer credit limit/term | High | Finance/Credit Approver. |
| --- | --- | --- |

Bank account/payment mapping Critical Finance Admin + Owner/authorized checker.

| Role/permission/scope | Critical | System Admin maker + independent approver for<br>privileged roles. |
| --- | --- | --- |

Branch/warehouse structure Critical Owner/System Admin approval.

| Merge customer/product | Critical | Domain owner + audit reason + preview impact. |
| --- | --- | --- |

## 22. Data Validation, Duplicate Detection & Merge

- Validation berjalan client-side untuk UX dan server-side sebagai authoritative enforcement.

- Normalize phone, email, tax ID, barcode, codes, and names sebelum duplicate check; duplicate score hanya advisory sampai user/approver mengonfirmasi merge.

- Merge harus menampilkan survivor record, loser record, field conflict, open balance/reference count, dan final mapping sebelum commit.

- Merge tidak boleh menghapus audit history dan tidak boleh menghasilkan orphan references.

- Code uniqueness mempertimbangkan scope; contoh branch_code global unique, warehouse_code dapat unique per company atau branch sesuai policy yang dikunci.

## 23. Import / Export / Bulk Update Workflow

### 23.1 Main Workflow - Import Master Data

| Step | Aksi | System control |
| --- | --- | --- |

Template memuat required field, reference code, 1 User download template sesuai entity/version. example, dan format version.

| 2 | Upload file ke staging. | File tidak langsung mengubah production master. |
| --- | --- | --- |

Validate schema, reference, duplicate, permission, 3 Hasil: valid/warning/error per row. scope.

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 8 -->

| Step | Aksi | System control |
| --- | --- | --- |
| 4 | User review preview dan memilih continue/cancel. | Jumlah create/update/skip/error terlihat. |

5 Jika critical change, create approval batch. Maker-checker dan threshold tetap berlaku.

| 6 | Commit transactionally per batch/chunk. | Idempotency key mencegah double import. |
| --- | --- | --- |

7 Generate import result + audit log. Download failure rows dan mapping IDs.

Rule penting import Import bukan jalan pintas untuk melewati validation, RBAC, approval, duplicate policy, atau effective dating. Bulk action harus menghasilkan audit yang sama kuatnya dengan edit satu per satu.

## 24. Migration Mapping RootScripts & Toqoo

| Canonical entity | RootScripts source | Toqoo source | Migration decision |
| --- | --- | --- | --- |

Toko / branch selector (Pusat, SR2, Reconcile by business identity; Branch/Store Master > Toko / profile SR3, SR4, Sarana MU) preserve both legacy IDs.

| User/Employee | Pengguna, Karyawan, Admin | Kasir/user + Sales master | Create employee + user + assignment;<br>dedupe manually for critical users. |
| --- | --- | --- | --- |

Toqoo richer commercial structure; SKU Master Product Induk/Eceran, Product/SKU Barang + code MT + Satuan + min/max RootScripts legacy code retained; category, price reconcile name/UOM/stock behavior.

| Category/Brand/Unit | Limited/legacy barang+satuan | Kategori 1/2/3, Brand, Unit | Use Toqoo structure as seed; convert<br>category levels to tree. |
| --- | --- | --- | --- |

Merge by normalized identity; preserve Customer/Member Member/Klien Relasi/Pelanggan member/customer codes and receivable linkage.

| Supplier | Rekanan/Partner | Any supplier data discovered in<br>purchasing area | RootScripts partner as primary seed;<br>enrich from Toqoo if available. |
| --- | --- | --- | --- |

Master Daftar Rekening + POS Toqoo primary seed; map to canonical Bank/Payment Legacy payment fields payment methods payment channel/account.

| Sales person | Sales names in transactions | Master > Sales | Create sales employee/assignment;<br>preserve historical names. |
| --- | --- | --- | --- |

Create SKU x warehouse policy; do not import negative balance as master - Stock policy Min/max, stock by store Stock settings/opname stock migration handled by inventory cutover.

## 25. Integration Events & API Boundaries

| Event/API | Producer | Consumer/use |
| --- | --- | --- |

POS, Inventory, Purchasing, Reporting cache/read master.product.changed Master Data model.

| master.customer.changed | Master Data | Sales/POS, AR, Reporting. |
| --- | --- | --- |

master.supplier.changed Master Data Purchasing/AP.

| admin.user_scope.changed | Administration | Auth/session service, audit, module permission<br>checks. |
| --- | --- | --- |

admin.approval_policy.changed Administration Workflow engine.

| admin.numbering_policy.changed | Administration | Document service; effective for next generated<br>document only. |
| --- | --- | --- |

master.price.changed Pricing Master POS/catalog; effective timestamp respected.

| master.payment_method.changed | Finance Master | POS/Daily Cash/Payment. |
| --- | --- | --- |

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 9 -->

## 26. Security & Audit Trail

- All privileged admin endpoints require explicit permission and scope check; UI visibility alone is insufficient.

- Privileged changes log actor, impersonation/delegation if any, IP/device/session identifier where available, old/new value, reason, approval reference, and correlation ID.

- Password credential data tidak pernah tampil pada audit; audit menyimpan event metadata, bukan secret.

- Export master sensitif (customer phone, bank details, cost) mengikuti permission dan dicatat sebagai audit event.

- Break-glass/super-admin action jika kelak disediakan harus explicit, time-bound, reason-required, dan alert ke audit channel.

## 27. Error Handling & Exception Scenarios

| Field | Value |
| --- | --- |
| Scenario | Expected behavior |

Duplicate barcode/code Reject commit; tunjukkan conflicting record dan scope.

| Field | Value |
| --- | --- |
| Reference sedang dipakai transaksi open | Deactivate/update field critical dapat diblok atau future-effective; tampilkan<br>dependency. |

Request menyimpan policy/version yang berlaku saat submit atau mengikuti Approval policy berubah saat request pending migration rule yang diputuskan Business Rules.

| Field | Value |
| --- | --- |
| Import sebagian invalid | Jangan silently skip; hasil per row jelas. Commit strategy all-or-nothing atau<br>chunked harus eksplisit. |

Concurrent edit Optimistic locking/version check; user diminta reload/reconcile.

| Field | Value |
| --- | --- |
| User kehilangan scope saat session aktif | Permission/token/session refresh policy mencabut akses sesuai SLA security. |

Wajib impact preview; may require domain-specific approval and controlled Merge record dengan outstanding balance rebinding.

| Field | Value |
| --- | --- |
| Delete requested | Convert to deactivate/archive jika pernah direferensikan; hard delete hanya<br>unreferenced draft by permission. |

## 28. Reporting & Monitoring Master/Admin

| Field | Value |
| --- | --- |
| Report/Monitor | Tujuan |

Master Change Log Siapa mengubah field apa, kapan, before/after, reason, approval.

| Field | Value |
| --- | --- |
| User Access Matrix | User -> role -> scope -> effective date. |

Daftar user dengan admin/override/approval permission untuk periodic Privileged Permission Review review.

| Field | Value |
| --- | --- |
| Inactive / Duplicate Candidate | Membersihkan data tanpa destructive delete. |

Import Job History File, entity, rows success/error, maker, approver, timestamp.

| Master Usage/Dependency | Record dipakai oleh modul/transaksi apa sebelum deactivate/merge. |
| --- | --- |

Configuration Drift Perbedaan branch-scoped policy/price/payment/device dari default global.

## 29. Role Capability Matrix

| Capability | Owner/Admin | Branch Mgr | Product/<br>Inventory | Finance | Sales Admin | Auditor |
| --- | --- | --- | --- | --- | --- | --- |

User/Role/Scope A R limited - - - R

| Branch/Warehouse/<br>Device | A | R/U scoped | R scoped | - | - | R |
| --- | --- | --- | --- | --- | --- | --- |

Product/SKU/UOM A R C/U R sensitive R R

| Customer | A | R/U scoped | R | C credit | C/U | R |
| --- | --- | --- | --- | --- | --- | --- |

Supplier A R R R payment R R

| Price/Min Price | A | R | C | A/C | C | R |
| --- | --- | --- | --- | --- | --- | --- |

Tax/Payment/Bank A R - C/U/A - R

| Approval/<br>Numbering/Policy | A | R | R | R/A domain | R | R |
| --- | --- | --- | --- | --- | --- | --- |

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 10 -->

| Capability | Owner/Admin | Branch Mgr | Product/<br>Inventory | Finance | Sales Admin | Auditor |
| --- | --- | --- | --- | --- | --- | --- |

Import/Bulk Update A Scoped Scoped Scoped Scoped R log

| Audit Log | A | R scoped | R own/domain | R domain | R domain | R |
| --- | --- | --- | --- | --- | --- | --- |

Legend: A = approve/administer; C = create/change; U = update; R = read; "scoped" mengikuti branch/domain assignment.

## 30. Acceptance Checkpoint - Workflow Level

- Satu canonical ID digunakan lintas modul; legacy IDs tetap dapat ditelusuri melalui external mapping.

- Global master tidak diduplikasi hanya karena cabang berbeda; branch override selalu menyimpan scope dan precedence.

- Product/SKU, category, brand, unit, customer, supplier, pricing, payment, dan policy dapat diaktif/nonaktifkan tanpa merusak transaksi historis.

- User permission diverifikasi server-side berdasarkan role + scope + constraint.

- Critical master changes mendukung maker-checker dan audit before/after.

- Effective dating membuat future change tidak mengubah transaksi yang sudah posted.

- Import mempunyai staging, validation, preview, approval bila perlu, result log, dan tidak bypass business rule.

- Duplicate detection/merge menyimpan survivor mapping dan tidak menghasilkan orphan reference.

- Document numbering unik per configured scope dan nomor void tidak digunakan ulang.

- Language switch Indonesia/English mengubah seluruh visible UI string yang memakai translation key; tidak ada campuran hard-coded text pada flow utama.

- Branch timezone/locale/theme tersimpan sebagai configuration yang terpisah dari canonical transaction value.

- Admin audit dapat menunjukkan siapa mengubah role/scope/policy/master kritis, kapan, alasan, dan approval reference.

## 31. Dependency

| Dependency | Mengapa dibutuhkan |
| --- | --- |

Identity/Auth Service User, session, credential, role and permission enforcement.

| Field | Value |
| --- | --- |
| Organization Service | Company/branch/warehouse/counter scope. |

Workflow/Approval Engine Maker-checker dan threshold-based approval.

| Field | Value |
| --- | --- |
| Audit Service | Immutable change history dan correlation across modules. |

Document/Numbering Service Unique document sequence dan printable templates.

| Field | Value |
| --- | --- |
| Inventory/Sales/Purchase/Finance Modules | Consumer utama canonical master; dependency checks. |

Reporting Access review, master changes, import history, configuration drift.

## 32. Open Decisions untuk Tahap Business Rules

| Field | Value |
| --- | --- |
| Decision | Pilihan yang harus dikunci |

Field mana yang boleh override per branch: price, min price, availability, Global vs branch override min/max, payment method, tax?

| Permission model | Final role set, permission catalog, privileged permission, field-level visibility,<br>scope inheritance. |
| --- | --- |

Maker-checker Entity/field/action apa wajib approval dan siapa approver per threshold.

| Field | Value |
| --- | --- |
| Deletion & retention | Draft hard-delete window, inactive/archive retention, merged record<br>handling. |

Effective dating Entity apa mandatory effective-dated; rules untuk backdate/future-date.

| Field | Value |
| --- | --- |
| Duplicate/merge | Matching threshold dan siapa boleh merge customer/supplier/product. |

Pricing precedence Global vs branch vs customer level vs promotional/override ordering.

| Field | Value |
| --- | --- |
| Credit policy | Default term, credit limit, overdue block/warn, temporary override. |

Negative stock/reservation Policy per branch/warehouse/item type dan exception approval.

| Field | Value |
| --- | --- |
| Import policy | All-or-nothing vs chunked; max rows; async threshold; rollback window. |

Security Password/MFA/session timeout, privileged re-authentication, account lock.

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page

<!-- Source PDF page 11 -->

| Field | Value |
| --- | --- |
| Decision | Pilihan yang harus dikunci |
| Localization | Source language, translation ownership, fallback behavior, print language<br>rules. |

## 33. Rekomendasi Lock untuk Tahap Berikutnya

- Lock pemisahan menu Master Data vs Administration seperti struktur pada bagian 6.

- Lock canonical ID + external legacy mapping sebagai foundation migration RootScripts dan Toqoo.

- Lock no-hard-delete untuk referenced master; deactivation/merge/versioning menjadi pola utama.

- Lock authorization = permission x scope x constraint dan seluruh enforcement server-side.

- Lock maker-checker, effective dating, duplicate detection, import staging, dan audit trail sebagai P0 governance untuk critical master.

- Lock category sebagai hierarchy tree dan SKU parent/eceran menggunakan conversion yang versioned.

- Business Rules berikutnya harus mengunci precedence, threshold, approval, lifecycle, duplicate/merge, security, localization, dan migration cutover rules sebelum Database/API final. Status penyelesaian fase Workflow per Modul Dengan dokumen Master Data/Admin ini, rangkaian Workflow per Modul v0.1 dapat dianggap lengkap: Sales/POS, Payment & Piutang, Inventory, Transfer Antar Cabang, Purchasing, Delivery, Return, Daily Cash, Reporting, dan Master Data/Admin. Tahap berikutnya sesuai roadmap adalah Business Rules.

## 34. Handoff ke Tahap Business Rules

| Business Rule Pack | Topik yang akan dikunci | Output yang diharapkan |
| --- | --- | --- |

Role catalog, permission, scope inheritance, Rule matrix per role/action/scope + approval/security BR-01 Identity & Access privileged re-auth, account lifecycle constraints.

| BR-02 Master Governance | Global vs scoped fields, maker-checker, effective<br>dating, deactivate/archive/merge | Lifecycle dan approval rule per entity/field. |
| --- | --- | --- |

Price precedence, minimum price, customer price BR-03 Pricing & Credit Deterministic pricing/credit decision rules. level, credit term/limit, overdue behavior

| BR-04 Inventory Policy | Negative stock, reservation, min/max, opname<br>tolerance, UOM conversion | Stock policy per branch/warehouse/item type. |
| --- | --- | --- |

Numbering, reason code, void/reversal, approval BR-05 Transaction Controls Cross-module invariant dan exception rules. thresholds, period behavior

| BR-06 Localization & Migration | Bahasa/fallback, timezone/locale, legacy mapping,<br>cutover, duplicate resolution | Cutover-safe rules dan UI localization contract. |
| --- | --- | --- |

TB. Putra SR Unified Retail & Distribution System | Workflow Master Data/Admin v0.1 | Page
