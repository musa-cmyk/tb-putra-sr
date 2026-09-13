# Business Rules v0.1

**TB. Putra SR Unified Retail & Distribution System**

**Status:** Draft for Review - Rule structure locked; parameter values marked CONFIG/PENDING require business confirmation

## 1. Tujuan Dokumen
Dokumen ini mengubah seluruh Workflow per Modul v0.1 menjadi aturan bisnis lintas sistem yang deterministic, enforceable, auditable, dan siap dijadikan dasar untuk tahap **Lock Database -> Lock API -> Wireframe -> Acceptance Criteria -> PRD Final**.

Business Rules tidak mendeskripsikan tampilan UI. Ia menentukan apa yang **boleh, wajib, dilarang, kapan membutuhkan approval, kapan ledger berubah, dan data mana yang menjadi source of truth**.

## 2. Legend Status Rule

| Status | Makna |
|---|---|
| **LOCKED** | Rule/arsitektur dapat dijadikan acuan Database, API, dan Acceptance Criteria. |
| **CONFIG** | Perilaku rule dikunci, tetapi angka/nilai harus dapat dikonfigurasi dan tidak di-hard-code. |
| **PENDING** | Keputusan bisnis penting yang masih membutuhkan konfirmasi Owner/Finance/Operasional sebelum Database Lock. |

## 3. Keputusan Arsitektur yang Dibawa dari Workflow

- Sale, payment, inventory, transfer, purchasing, delivery, return, Daily Cash, dan reporting menggunakan canonical transaction/ledger; tidak ada direct balance edit.
- Mutasi Keluar dan Mutasi Masuk adalah dua sisi dari **satu Transfer ID**.
- Purchasing menambah stok hanya pada **Goods Receipt**, bukan PO atau supplier invoice.
- Delivery menahan stok sebagai **reserved** sampai dispatch; failed delivery tidak otomatis mengembalikan stok sampai warehouse menerima fisik.
- Return Request, physical receipt, inventory disposition, dan refund adalah event terpisah di bawah **satu Return ID**.
- Daily Cash adalah sub-ledger per cashier/counter/shift dan close tidak mengubah source transaction.
- Reporting adalah read-only semantic layer.
- Master Data adalah canonical shared configuration; override tertentu dapat scoped per branch/warehouse/counter.

## BR-00 - Cross-Module Governance & Invariants

Aturan lintas modul yang tidak boleh dilanggar oleh implementasi mana pun. Rule ini menjadi kontrak dasar sebelum schema database dan API dikunci.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-00.01 | Setiap transaksi bisnis mempunyai immutable internal ID dan document number yang berbeda fungsi. Internal ID tidak berubah; nomor dokumen dapat mengikuti format konfigurasi tetapi tidak pernah dipakai ulang. | DB constraint + service validation | **LOCKED** |
| BR-00.02 | Transaksi yang sudah POSTED tidak boleh dihapus atau diedit langsung. Koreksi dilakukan dengan void/reversal/return/adjustment yang menghasilkan jejak transaksi baru. | Server-side state guard | **LOCKED** |
| BR-00.03 | Semua posting finansial dan inventory yang berasal dari satu aksi bisnis harus atomic: seluruh efek berhasil atau seluruh efek dibatalkan. | Database transaction / outbox | **LOCKED** |
| BR-00.04 | Tidak ada modul yang boleh menulis saldo akhir secara manual. Saldo stok, piutang, kas, deposit, dan utang dibentuk dari ledger/movement canonical. | Ledger projection | **LOCKED** |
| BR-00.05 | Branch, warehouse, counter, dan user scope wajib tersimpan pada transaksi. Scope tidak boleh hanya bergantung pada dropdown atau state UI. | DB required fields + auth context | **LOCKED** |
| BR-00.06 | Setiap status memiliki state transition eksplisit. Perubahan status di luar transition map harus ditolak walaupun user memiliki akses edit umum. | State machine | **LOCKED** |
| BR-00.07 | Historical snapshot yang memengaruhi nilai transaksi - harga, diskon, tax, unit, conversion, customer term, alamat pengiriman - disimpan pada dokumen transaksi agar perubahan master tidak mengubah sejarah. | Snapshot fields | **LOCKED** |
| BR-00.08 | Idempotency wajib untuk endpoint posting kritis agar double click/retry jaringan tidak menghasilkan transaksi ganda. | Idempotency key | **LOCKED** |
| BR-00.09 | Semua nominal disimpan dengan precision yang cukup; pembulatan hanya pada titik yang ditentukan policy. Tidak memakai floating point biner untuk nilai uang. | Decimal data type | **LOCKED** |
| BR-00.10 | Semua quantity menggunakan precision sesuai UOM/SKU. Sistem harus mampu menangani satuan pecahan untuk meter, kg, kubik, dan sejenisnya. | Decimal quantity | **LOCKED** |
| BR-00.11 | Setiap override terhadap rule normal wajib mencatat actor, reason code, free-text note bila perlu, approver, timestamp, dan policy version. | Approval + audit | **LOCKED** |
| BR-00.12 | Jika transaksi lintas modul gagal setelah sebagian proses eksternal terjadi, sistem harus masuk exception state dan direkonsiliasi; dilarang melakukan silent correction. | Exception queue | **LOCKED** |

## BR-01 - Identity, Role, Permission & Scope

Mengunci siapa boleh melakukan apa, pada cabang/gudang/counter mana, serta kapan approval atau re-authentication diperlukan.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-01.01 | Authorization = permission x data scope x action constraint. Menyembunyikan tombol di UI tidak dianggap sebagai security control. | Server-side authorization | **LOCKED** |
| BR-01.02 | Role dasar yang didukung: Owner/Super Admin, System Admin, Branch Manager, Cashier, Sales, Warehouse, Purchasing, Finance/AR-AP, Driver/Courier, Auditor. Satu user dapat memiliki lebih dari satu role. | RBAC | **LOCKED** |
| BR-01.03 | POS hanya boleh dijalankan pada satu active branch + counter context per session. Pergantian branch/counter harus menutup atau membatalkan draft aktif terlebih dahulu. | Session context guard | **LOCKED** |
| BR-01.04 | Warehouse operation hanya boleh dilakukan terhadap warehouse yang termasuk scope user. Transfer membutuhkan scope minimal pada source atau destination sesuai aksi. | Scope check | **LOCKED** |
| BR-01.05 | System Admin tidak otomatis memiliki hak price override, financial approval, cash adjustment, atau refund approval. | Separation of duties | **LOCKED** |
| BR-01.06 | Auditor bersifat read-only untuk transaksi, master history, approval, export log, security log, dan reconciliation. | Permission catalog | **LOCKED** |
| BR-01.07 | User yang dinonaktifkan/locked tidak boleh membuat transaksi baru. Transaksi historis tetap mempertahankan user reference. | Account lifecycle | **LOCKED** |
| BR-01.08 | Perubahan role, scope, approval authority, dan sensitive access diklasifikasikan high-risk dan wajib tercatat pada audit log. | Audit policy | **LOCKED** |
| BR-01.09 | MFA/re-authentication diwajibkan untuk aksi sangat sensitif bila policy diaktifkan: user-role change, reopen cash, period unlock, large refund, credit override, dan break-glass. | Security policy | **CONFIG** |
| BR-01.10 | Session timeout, password rule, MFA coverage, dan failed-login lockout merupakan system configuration; nilai awal harus dikunci sebelum go-live. | Security configuration | **PENDING** |

## BR-02 - Master Data Governance

Menjamin seluruh cabang menggunakan canonical master yang sama, dengan scoped override terkontrol dan integritas historis terjaga.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-02.01 | Product/SKU, category, brand, UOM, customer, supplier, payment method, dan reason code memakai satu canonical ID. Legacy code disimpan sebagai external identifier. | Canonical master | **LOCKED** |
| BR-02.02 | Master global tidak diduplikasi per cabang. Cabang hanya membuat availability/override pada field yang diizinkan. | Scoped override | **LOCKED** |
| BR-02.03 | Record master yang pernah direferensikan transaksi tidak boleh hard-delete. Gunakan deactivate, end-date, merge, atau versioning. | Dependency protection | **LOCKED** |
| BR-02.04 | Perubahan critical master memakai maker-checker: base UOM, conversion, tax profile, minimum price, credit limit, branch/warehouse structure, document numbering, dan approval policy. | Maker-checker | **LOCKED** |
| BR-02.05 | Effective dating dipakai untuk price, tax, conversion, credit term/limit, approval matrix, dan policy yang perlu berlaku mulai tanggal tertentu. | Versioning | **LOCKED** |
| BR-02.06 | Duplicate detection customer/supplier memakai normalized name, phone, tax ID, email, dan alias; hasil duplicate score tidak boleh auto-merge. | Duplicate engine | **LOCKED** |
| BR-02.07 | Merge harus memilih survivor ID dan menjaga alias/external mapping dari record yang dilebur. Tidak boleh menghasilkan orphan transaction. | Merge service | **LOCKED** |
| BR-02.08 | Import master wajib melalui staging -> validation -> preview -> commit. Import tidak boleh bypass business rules. | Import pipeline | **LOCKED** |
| BR-02.09 | Barcode unik untuk active SKU kecuali multi-barcode alias dikonfigurasi secara eksplisit. | Unique constraint | **LOCKED** |
| BR-02.10 | Category memakai hierarchy tree; label Kategori 1/2/3 hanyalah tampilan level, bukan tiga struktur master yang terpisah. | Category model | **LOCKED** |
| BR-02.11 | SKU parent/eceran menggunakan conversion versioned. Conversion yang sudah dipakai transaksi tidak boleh diedit in-place. | UOM conversion | **LOCKED** |
| BR-02.12 | New customer default tidak memiliki credit privilege. Credit term/limit harus diberikan secara eksplisit oleh role berwenang. | Credit master | **LOCKED** |

## BR-03 - Pricing, Discount, Tax & Credit Policy

Membuat penentuan harga dan kelayakan kredit deterministik serta dapat diaudit pada seluruh cabang.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-03.01 | Price resolution harus deterministik. Urutan default: approved manual/contract price -> customer/segment price level -> branch price override -> global standard price. | Pricing engine | **LOCKED** |
| BR-03.02 | Jika lebih dari satu rule harga pada level yang sama berlaku, sistem memilih rule paling spesifik; konflik yang tetap ambigu harus diblok dan masuk configuration error. | Pricing validation | **LOCKED** |
| BR-03.03 | Minimum price adalah floor setelah diskon. Harga efektif di bawah minimum price hanya boleh melalui approval permission khusus. | Approval constraint | **LOCKED** |
| BR-03.04 | Batas diskon per role/user tidak di-hard-code. Default aman adalah 0 sampai administrator menetapkan limit. | Role constraint | **CONFIG** |
| BR-03.05 | Line discount diterapkan sebelum invoice discount. Invoice discount dialokasikan proporsional ke line untuk reporting, return, dan margin. | Calculation engine | **LOCKED** |
| BR-03.06 | Harga, diskon, minimum price, dan approver yang digunakan disnapshot pada sale line. | Transaction snapshot | **LOCKED** |
| BR-03.07 | Tax dihitung memakai tax profile dan effective rate pada transaction date; invoice menyimpan tax snapshot sehingga perubahan rate tidak mengubah invoice lama. | Tax engine | **LOCKED** |
| BR-03.08 | Credit exposure = outstanding receivables + posted credit sale yang belum settled. Draft cart tidak menambah exposure. | AR projection | **LOCKED** |
| BR-03.09 | Jika exposure setelah transaksi melebihi credit limit, transaksi kredit diblok kecuali approved credit override. | Credit validation | **LOCKED** |
| BR-03.10 | Jika customer memiliki invoice overdue melewati grace rule, transaksi kredit baru diblok/warn sesuai policy. Default rekomendasi: BLOCK; grace days configurable. | Credit policy | **CONFIG** |
| BR-03.11 | Temporary credit override wajib mempunyai amount limit, expiry, approver, reason, dan scope customer/branch. | Approval record | **LOCKED** |
| BR-03.12 | Exact discount threshold, overdue grace, dan approval level per nominal harus dikonfirmasi sebelum Database/API lock. | Business parameter | **PENDING** |

## BR-04 - Sales / POS

Mengunci kapan transaksi penjualan sah, kapan stok berubah, dan bagaimana pickup vs delivery dipisahkan.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-04.01 | Cashier wajib memiliki active Daily Cash session sebelum POST sale dari counter, termasuk transaksi non-cash, agar transaksi dapat direkonsiliasi per shift. | POS gate | **LOCKED** |
| BR-04.02 | Item yang hanya berada di cart belum dianggap transaksi dan tidak mengurangi/reserve stock. | Cart rule | **LOCKED** |
| BR-04.03 | POST sale hanya boleh dilakukan jika seluruh line valid: SKU active, branch availability active, UOM valid, harga valid, quantity > 0, payment/credit valid. | Server validation | **LOCKED** |
| BR-04.04 | Pickup/Ambil Sendiri: pada POST sale stok langsung issue dari warehouse yang dipilih dan sale menjadi fulfilled sesuai line yang selesai. | Atomic stock issue | **LOCKED** |
| BR-04.05 | Delivery/Dikirim: pada POST sale stok belum issue; quantity menjadi reserved untuk fulfillment. Stock issue terjadi saat dispatch. | Reservation + delivery | **LOCKED** |
| BR-04.06 | Sale financial document dapat POST sebelum delivery selesai. Reporting wajib membedakan booked sale, fulfilled sale, dan unfulfilled delivery. | Report semantics | **LOCKED** |
| BR-04.07 | COGS/margin inventory diakui saat stock issue (pickup posting atau delivery dispatch), bukan saat barang masih reserved. | Inventory costing event | **LOCKED** |
| BR-04.08 | Sale tidak boleh mengganti branch setelah line item ditambahkan. User harus clear/save draft lalu switch context. | UI + API guard | **LOCKED** |
| BR-04.09 | Manual change price harus menyimpan original resolved price dan reason; perubahan yang menembus minimum price masuk approval. | Price override | **LOCKED** |
| BR-04.10 | Partial fulfillment boleh dilakukan hanya untuk delivery workflow; invoice tetap menyimpan ordered qty dan delivery ledger menyimpan dispatched/delivered qty. | Fulfillment ledger | **LOCKED** |
| BR-04.11 | Void sale hanya boleh sebelum ada dependent irreversible process. Setelah stock issue/payment settlement, koreksi melalui reversal/return sesuai state. | State machine | **LOCKED** |
| BR-04.12 | Nomor invoice dibuat saat POST, bukan saat cart dibuat; nomor yang batal setelah diterbitkan tidak digunakan ulang. | Numbering service | **LOCKED** |

## BR-05 - Payment, Deposit & Piutang

Mengunci metode pembayaran, split tender, allocation, customer ledger, refund path, dan credit collection.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-05.01 | Payment method yang tersedia mengikuti branch/counter scope dan status aktif. Inactive method tidak dapat dipakai transaksi baru. | Payment config | **LOCKED** |
| BR-05.02 | Split payment diperbolehkan. Total allocated payment + authorized receivable harus sama dengan amount due. | Payment allocation | **LOCKED** |
| BR-05.03 | Overpayment non-cash tidak diperbolehkan kecuali metode tersebut secara eksplisit mendukung stored value/deposit. | Validation | **LOCKED** |
| BR-05.04 | Cash tender dapat melebihi amount due; selisih dicatat sebagai change/refund cash pada transaksi yang sama. | Cash calculation | **LOCKED** |
| BR-05.05 | Piutang hanya boleh dipakai bila customer teridentifikasi, memiliki term/limit valid, dan lulus credit policy/approval. | Credit gate | **LOCKED** |
| BR-05.06 | Due date dihitung dari invoice/business date + payment term yang disnapshot saat sale POST. | AR rule | **LOCKED** |
| BR-05.07 | Partial payment piutang diperbolehkan. Payment harus dialokasikan ke invoice; bulk receipt default mengalokasikan oldest-due-first kecuali user memilih invoice tertentu. | Allocation rule | **LOCKED** |
| BR-05.08 | Deposit customer tidak boleh negatif. Withdraw deposit membutuhkan balance cukup dan mengikuti approval threshold. | Deposit ledger | **LOCKED** |
| BR-05.09 | Refund diutamakan kembali ke original payment method. Alternate method membutuhkan reason dan approval bila berbeda materially. | Refund control | **LOCKED** |
| BR-05.10 | Return terhadap invoice piutang mengurangi outstanding terlebih dahulu; cash refund hanya terjadi bila customer memang memiliki net refundable balance. | AR-return integration | **LOCKED** |
| BR-05.11 | Payment yang sudah posted tidak diedit; salah posting dikoreksi dengan reversal dan payment baru. | Ledger integrity | **LOCKED** |
| BR-05.12 | Aging bucket dan overdue status dihitung dari due date dan outstanding, bukan dari status UI manual. | AR projection | **LOCKED** |

## BR-06 - Inventory

Menjamin stok per SKU-warehouse benar, traceable, dan tidak berubah tanpa inventory movement canonical.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-06.01 | Stock on hand hanya berubah melalui inventory movement posted: receipt, sale issue, transfer dispatch/receipt, return-to-stock, adjustment, stock opname, dan controlled reversal. | Inventory ledger | **LOCKED** |
| BR-06.02 | Available stock = on_hand - reserved yang masih aktif. In-transit tidak termasuk available di source maupun destination. | Stock projection | **LOCKED** |
| BR-06.03 | Negative available/on-hand default BLOCK untuk transaksi baru. Temporary transition override hanya melalui policy + permission + reason. | Inventory policy | **LOCKED** |
| BR-06.04 | Legacy negative stock boleh dimigrasikan sebagai opening exception, tetapi setelah cutover transaksi baru tidak boleh memperburuk saldo tanpa approved override. | Migration exception | **LOCKED** |
| BR-06.05 | Reservation dibuat untuk confirmed delivery order/allocated transfer, bukan sekadar cart browsing. | Reservation rule | **LOCKED** |
| BR-06.06 | Reservation memiliki release/expiry rule untuk order yang dibatalkan atau tidak dilanjutkan. Expiry duration adalah configuration. | Reservation service | **CONFIG** |
| BR-06.07 | Min/max stock ditetapkan per SKU-warehouse dan hanya menghasilkan alert/replenishment signal; tidak mengubah stok otomatis. | Inventory policy | **LOCKED** |
| BR-06.08 | Stock opname menghitung physical count terhadap snapshot/system balance. Difference menghasilkan adjustment setelah approval sesuai tolerance. | Opname workflow | **LOCKED** |
| BR-06.09 | User yang melakukan count tidak boleh menjadi satu-satunya approver adjustment high variance bila maker-checker diaktifkan. | Separation of duties | **LOCKED** |
| BR-06.10 | UOM conversion menggunakan version yang berlaku saat transaction. Base stock unit tetap menjadi basis ledger quantity. | UOM engine | **LOCKED** |
| BR-06.11 | Inventory costing method harus satu policy company-level untuk P0. Rekomendasi: weighted average; final method membutuhkan konfirmasi Finance/Owner. | Costing policy | **PENDING** |
| BR-06.12 | Stock adjustment wajib reason code; direct edit balance dari UI dilarang. | Audit control | **LOCKED** |

## BR-07 - Transfer Antar Cabang / Warehouse

Menggabungkan Mutasi Keluar dan Mutasi Masuk menjadi satu Transfer ID end-to-end dengan in-transit accountability.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-07.01 | Satu transfer memiliki satu Transfer ID yang menghubungkan request, approval, allocation, dispatch, in-transit, receipt, discrepancy, dan return. | Canonical transfer | **LOCKED** |
| BR-07.02 | Source dan destination warehouse tidak boleh sama. Keduanya harus active dan berada dalam organization scope yang valid. | Validation | **LOCKED** |
| BR-07.03 | Approval/alokasi transfer membuat reservation di source; belum mengurangi on-hand. | Reservation | **LOCKED** |
| BR-07.04 | Dispatch mengurangi source on-hand dan menambah in-transit quantity secara atomic. | Inventory movement | **LOCKED** |
| BR-07.05 | Receipt menurunkan in-transit dan menambah destination on-hand hanya sebesar quantity yang benar-benar diterima. | Inventory movement | **LOCKED** |
| BR-07.06 | Partial dispatch dan partial receipt diperbolehkan; remaining quantity tetap open sampai complete/cancelled according to state. | State machine | **LOCKED** |
| BR-07.07 | Destination tidak boleh menerima quantity lebih besar dari dispatched quantity tanpa discrepancy resolution yang eksplisit. | Validation | **LOCKED** |
| BR-07.08 | Shortage, damage, wrong item, dan missing shipment tidak boleh auto-balance. Wajib discrepancy record dan ownership resolution. | Exception workflow | **LOCKED** |
| BR-07.09 | Transfer hanya dapat cancel sebelum dispatch. Setelah dispatch, koreksi melalui return/reversal shipment flow. | State guard | **LOCKED** |
| BR-07.10 | Reprocess tidak membuat transfer baru secara diam-diam; ia membuat linked retry/reversal event pada transfer yang sama atau replacement yang eksplisit. | Auditability | **LOCKED** |
| BR-07.11 | Surat jalan dicetak dari dispatch snapshot dan memuat source, destination, item, qty, unit, driver/courier, dan document linkage. | Document service | **LOCKED** |
| BR-07.12 | Transfer aging report menghitung waktu sejak dispatch sampai final receipt/closure. | Reporting | **LOCKED** |

## BR-08 - Purchasing & Supplier Payable

Mengunci lifecycle PO, goods receipt, supplier invoice, non-order receipt, payable, dan purchase return.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-08.01 | Purchase Order tidak menambah stock dan tidak membuat utang. Ia adalah commitment document. | PO state | **LOCKED** |
| BR-08.02 | Goods Receipt adalah event yang menambah stock. Receipt harus mereferensikan PO kecuali jalur Non-Order Receipt yang terkontrol. | Inventory integration | **LOCKED** |
| BR-08.03 | Non-Order Receipt wajib reason code dan approval; tidak boleh menjadi shortcut normal untuk melewati PO. | Exception control | **LOCKED** |
| BR-08.04 | Partial receipt diperbolehkan. Remaining PO quantity tetap open/backorder sampai closed/cancelled. | PO line state | **LOCKED** |
| BR-08.05 | Over-receipt terhadap PO default tidak diizinkan; tolerance jika digunakan harus configurable dan approval-based. | Receiving tolerance | **CONFIG** |
| BR-08.06 | Supplier invoice membuat AP setelah validasi. Stock tidak berubah karena supplier invoice. | AP rule | **LOCKED** |
| BR-08.07 | 3-way match membandingkan PO, Goods Receipt, dan Supplier Invoice. Mismatch di atas tolerance masuk exception/approval. | Matching engine | **LOCKED** |
| BR-08.08 | Supplier invoice duplicate check minimal memakai supplier + invoice number + date/amount signal. | Duplicate control | **LOCKED** |
| BR-08.09 | Purchase return mengurangi stock saat goods physically dispatched/posted keluar, dan credit/debit note supplier ditangani terpisah tetapi linked. | Return integration | **LOCKED** |
| BR-08.10 | PO cancellation hanya untuk unreceived quantity. Received quantity tidak boleh dihapus dari history. | State guard | **LOCKED** |
| BR-08.11 | Approval amount bands untuk PO, non-order receipt, invoice mismatch, dan purchase return harus configurable per branch/company. | Approval policy | **CONFIG** |
| BR-08.12 | Exact approval bands dan match tolerances membutuhkan konfirmasi Purchasing/Owner sebelum final lock. | Business parameter | **PENDING** |

## BR-09 - Delivery

Mengunci scheduling, dispatch, proof-of-delivery, failed delivery, COD custody, dan hubungan dengan inventory/sale.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-09.01 | Delivery Request hanya dibuat dari sale/fulfillment yang memiliki quantity untuk dikirim dan alamat penerima valid. | Validation | **LOCKED** |
| BR-09.02 | Scheduling menyimpan planned date/time, source warehouse, driver/courier, receiver, phone, address, dan fee snapshot. | Delivery snapshot | **LOCKED** |
| BR-09.03 | Picking tidak mengurangi on-hand; barang tetap reserved sampai dispatch. | Inventory integration | **LOCKED** |
| BR-09.04 | Dispatch adalah titik stock issue untuk order delivery. Setelah dispatch barang menjadi custody delivery, bukan available warehouse stock. | Inventory movement | **LOCKED** |
| BR-09.05 | Delivery dapat split/partial bila business policy mengizinkan; setiap shipment mempunyai shipment/delivery line quantity sendiri. | Fulfillment ledger | **LOCKED** |
| BR-09.06 | Status DELIVERED membutuhkan proof of delivery minimum: receiver name/confirmation, timestamp, dan actor/driver; foto/signature optional sesuai policy. | POD rule | **LOCKED** |
| BR-09.07 | Failed delivery tidak otomatis menambah stock kembali. Barang masuk RTW/in-driver-custody sampai warehouse menerima fisik. | Return-to-warehouse | **LOCKED** |
| BR-09.08 | Reschedule mempertahankan linkage ke shipment dan alasan; tidak membuat seolah-olah delivery pertama tidak pernah terjadi. | Auditability | **LOCKED** |
| BR-09.09 | COD yang diterima driver dicatat sebagai cash custody driver. Cash baru masuk Daily Cash setelah handover diterima kasir/finance. | Cash custody | **LOCKED** |
| BR-09.10 | Delivery fee yang sudah disnapshot pada sale tidak berubah hanya karena master zone berubah kemudian. | Historical snapshot | **LOCKED** |
| BR-09.11 | Cancellation sebelum dispatch me-release reservation. Setelah dispatch harus menggunakan failed/RTW/reversal process. | State guard | **LOCKED** |
| BR-09.12 | Exact POD requirement, delivery fee policy, dan partial-delivery customer consent perlu dikonfirmasi sebagai konfigurasi operasional. | Business parameter | **PENDING** |

## BR-10 - Return

Memisahkan request, physical receipt, inventory disposition, financial settlement, dan refund namun tetap dalam satu Return ID.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-10.01 | Return Request tidak otomatis menambah stock dan tidak otomatis membayar refund. | Lifecycle separation | **LOCKED** |
| BR-10.02 | Sales return P0 wajib mereferensikan original invoice/delivery line. Return tanpa invoice tidak diizinkan kecuali future controlled exception. | Traceability | **LOCKED** |
| BR-10.03 | Returnable quantity <= quantity delivered/issued - prior accepted returns. | Quantity validation | **LOCKED** |
| BR-10.04 | Physical receiving mencatat condition per line. Condition menentukan disposition: return-to-stock, quarantine, scrap, supplier-return candidate. | Disposition engine | **LOCKED** |
| BR-10.05 | Hanya quantity yang disposition-nya Return-to-Stock yang menambah available inventory; quarantine/scrap tidak boleh masuk sellable stock. | Inventory rule | **LOCKED** |
| BR-10.06 | Nilai return dihitung dari original net selling price setelah allocated discounts/tax rule, bukan dari current price. | Refund calculation | **LOCKED** |
| BR-10.07 | Untuk invoice piutang, return mengurangi outstanding terlebih dahulu. Refund tunai hanya jika net credit customer setelah offset memang positif. | AR integration | **LOCKED** |
| BR-10.08 | Purchase return mengurangi stock saat physical issue ke supplier dan financial supplier credit diproses sebagai linked event. | Purchase integration | **LOCKED** |
| BR-10.09 | Exchange/replacement diperlakukan sebagai return + sale/replacement document yang linked, bukan edit invoice lama. | Document linkage | **LOCKED** |
| BR-10.10 | Return yang sudah financially settled tidak dapat dihapus; koreksi melalui reversal return dengan approval. | State guard | **LOCKED** |
| BR-10.11 | Return window, category exclusions, restocking fee, dan siapa yang menanggung delivery fee retur harus configurable. | Return policy | **CONFIG** |
| BR-10.12 | Exact return window per kategori dan refund approval threshold perlu keputusan Owner/Operasional. | Business parameter | **PENDING** |

## BR-11 - Daily Cash & Reconciliation

Menjadikan Kas Harian sebagai sub-ledger per cashier/counter/shift, bukan sekadar summary screen.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-11.01 | Satu cash session terikat ke user/cashier, branch, counter, opening time, dan opening cash. | Cash session | **LOCKED** |
| BR-11.02 | Cashier tidak boleh memiliki dua active cash sessions pada counter yang sama. Multi-counter hanya jika assignment dan policy mengizinkan. | Session validation | **LOCKED** |
| BR-11.03 | Cash transaction dari POS otomatis masuk ke active session yang melakukan transaksi; user tidak boleh memilih session secara bebas. | Automatic linkage | **LOCKED** |
| BR-11.04 | Non-cash payment tetap direkap pada session untuk reconciliation, tetapi tidak menambah expected physical cash. | Reconciliation rule | **LOCKED** |
| BR-11.05 | Expected Cash = opening cash + eligible cash-in - eligible cash-out. Nilai berasal dari source transactions/adjustments, bukan input manual. | Cash projection | **LOCKED** |
| BR-11.06 | Close session mewajibkan actual cash count. Variance = actual - expected dan tidak boleh disembunyikan. | Closing rule | **LOCKED** |
| BR-11.07 | Setiap variance memerlukan reason. Variance melebihi configurable threshold membutuhkan approval. | Variance policy | **CONFIG** |
| BR-11.08 | Closing session mengunci session, bukan mengedit source sale/payment/refund. Koreksi source dilakukan pada modul sumber. | Ledger integrity | **LOCKED** |
| BR-11.09 | Reopen cash session hanya role berwenang, reason-required, dan menghasilkan audit event; historical close snapshot tetap dipertahankan. | Reopen control | **LOCKED** |
| BR-11.10 | COD driver cash hanya masuk expected cash setelah handover/receipt event ke cashier/finance. | Custody integration | **LOCKED** |
| BR-11.11 | Cash transfer antar counter/cashier harus memakai handover document agar sumber dan penerima berimbang. | Cash transfer | **LOCKED** |
| BR-11.12 | Variance approval threshold dan maximum reopen/backdate window harus dikonfirmasi sebelum go-live. | Business parameter | **PENDING** |

## BR-12 - Reporting & KPI Semantics

Menjamin satu angka berarti satu hal, dapat ditelusuri sampai transaksi sumber, dan tidak berubah karena definisi report yang berbeda.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-12.01 | Reporting bersifat read-only. Report tidak boleh mengedit atau memperbaiki transaksi. | Read model | **LOCKED** |
| BR-12.02 | Setiap report mendeklarasikan date basis: transaction, posting, due, dispatch, delivery, receipt, payment, atau cash close. | Filter contract | **LOCKED** |
| BR-12.03 | Default report mengecualikan cancelled/reversed records dari KPI canonical; opsi include dapat tersedia dengan warning visual. | Metric semantics | **LOCKED** |
| BR-12.04 | Setiap KPI penting dapat drill-down sampai document -> line -> ledger/movement -> approval/audit. | Data lineage | **LOCKED** |
| BR-12.05 | Sales report membedakan booked sales, fulfilled sales, collected payment, receivable, return, COGS, dan margin. | Metric catalog | **LOCKED** |
| BR-12.06 | Inventory balance berasal dari ledger projection per SKU-warehouse dan harus dapat direkonsiliasi ke movement history. | Inventory reporting | **LOCKED** |
| BR-12.07 | Multi-branch report default mengikuti user scope. Owner/authorized role dapat memilih All Branches. | Data security | **LOCKED** |
| BR-12.08 | Export PDF/XLSX/CSV membawa metadata filter, generated_at, user, branch scope, dan metric version. | Export audit | **LOCKED** |
| BR-12.09 | Large export diproses async; retry tidak boleh menghasilkan duplicate job yang tidak terkontrol. | Export job | **LOCKED** |
| BR-12.10 | Metric definition/version disimpan sehingga perubahan formula dapat ditelusuri terhadap report historis. | Semantic version | **LOCKED** |
| BR-12.11 | Dashboard adalah monitoring; formal export dan transaction document adalah output berbeda dan tidak boleh disamakan. | Output classification | **LOCKED** |
| BR-12.12 | Final COGS/profit formula mengikuti inventory cost method yang dikunci pada BR-06.11. | Dependency | **PENDING** |

## BR-13 - Numbering, Approval, Audit, Period Lock & Exception

Aturan kontrol yang menjaga legal/audit trace dan mencegah bypass proses melalui backdate, duplicate number, atau direct edit.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-13.01 | Document numbering unik per doc_type + configured scope. Number yang sudah issued tidak digunakan ulang walau dokumen void. | Number service | **LOCKED** |
| BR-13.02 | Format nomor dapat berbeda per doc type dan branch, tetapi sequence generator harus concurrency-safe. | Number service | **LOCKED** |
| BR-13.03 | Reason code wajib untuk void, reversal, return, stock adjustment, cash variance, discrepancy, merge, deactivate, dan override critical. | Audit control | **LOCKED** |
| BR-13.04 | Approval request menyimpan policy version yang berlaku saat submit. Perubahan approval matrix tidak mengubah request lama secara diam-diam. | Policy snapshot | **LOCKED** |
| BR-13.05 | Maker tidak boleh menjadi satu-satunya checker pada high-risk action bila maker-checker diwajibkan. | Separation of duties | **LOCKED** |
| BR-13.06 | Audit log untuk event kritis bersifat append-only/immutable dari aplikasi operasional. | Audit store | **LOCKED** |
| BR-13.07 | Posted transaction setelah accounting/operational period locked tidak dapat dibackdate atau diedit; koreksi memakai next-open-period reversal/adjustment sesuai policy. | Period lock | **LOCKED** |
| BR-13.08 | Period unlock/reopen hanya Owner/Finance-authorized role, reason + approval + audit wajib. | Period control | **LOCKED** |
| BR-13.09 | Backdate window untuk transaksi sebelum period lock harus configurable dan divalidasi terhadap branch business date. | Date policy | **CONFIG** |
| BR-13.10 | Approval engine harus mendukung amount threshold, percentage threshold, below-min-price, credit override, variance tolerance, mismatch tolerance, dan multi-level approval. | Approval engine | **LOCKED** |
| BR-13.11 | Notification tidak menggantikan approval. Approval dianggap sah hanya jika recorded state transition terjadi di sistem. | Workflow integrity | **LOCKED** |
| BR-13.12 | Exact numbering templates, approval bands, dan period-close cadence merupakan parameter yang harus ditetapkan sebelum go-live. | Business parameter | **PENDING** |

## BR-14 - Localization, Time, Migration & Cutover

Mengunci bilingual UI, timezone/business date, integrasi legacy IDs, dan transisi bertahap RootScripts + Toqoo ke sistem baru.

| Rule ID | Business Rule | Enforcement | Status |
|---|---|---|---|
| BR-14.01 | UI minimal mendukung Bahasa Indonesia dan English. Semua menu, label, validation, status, dialog, empty/error state, dan print label memakai translation key; hard-coded mixed language dilarang. | i18n contract | **LOCKED** |
| BR-14.02 | Jika translation key tidak tersedia, fallback hanya ke Bahasa Indonesia dan missing-key harus tercatat pada development QA, bukan menampilkan key mentah ke user production. | i18n fallback | **LOCKED** |
| BR-14.03 | Light/Dark theme adalah user preference. Semantic color status dan printed document tidak berubah karena theme. | Theme rule | **LOCKED** |
| BR-14.04 | Timestamp internal disimpan konsisten (UTC recommended); business date/report ditampilkan menggunakan branch timezone. | Time contract | **LOCKED** |
| BR-14.05 | Locale memengaruhi display date/number/currency, bukan canonical stored value. | Locale rule | **LOCKED** |
| BR-14.06 | Setiap migrated entity menyimpan source_system + external_id/code agar rekonsiliasi RootScripts/Toqoo dapat dilakukan. | Migration mapping | **LOCKED** |
| BR-14.07 | Cutover dilakukan per branch dengan status minimal LEGACY_ACTIVE -> DUAL_RUN/RECONCILE -> NEW_SYSTEM_ACTIVE -> LEGACY_READ_ONLY. | Cutover state | **LOCKED** |
| BR-14.08 | Pada DUAL_RUN, import transaksi legacy harus idempotent berdasarkan source_system + source_transaction_id. Tidak boleh menghasilkan duplicate transaction. | Migration ingestion | **LOCKED** |
| BR-14.09 | Setelah branch NEW_SYSTEM_ACTIVE, transaksi baru dibuat di sistem baru. Legacy dipertahankan read-only kecuali emergency procedure yang tercatat. | System of record | **LOCKED** |
| BR-14.10 | Opening balances stock, AR, AP, deposit, dan cash harus memiliki reconciliation snapshot, source file/reference, approver, dan cutover timestamp. | Cutover control | **LOCKED** |
| BR-14.11 | Legacy negative stock atau dirty master tidak boleh disembunyikan saat migration; import dengan exception flag dan cleanup queue. | Migration quality | **LOCKED** |
| BR-14.12 | Branch cutover schedule, depth of historical transaction migration, dan emergency rollback window membutuhkan keputusan proyek sebelum deployment. | Cutover parameter | **PENDING** |

## 4. Canonical Source of Truth per Domain

| Domain | Source of Truth | Catatan |
|---|---|---|
| Sales / POS | Sale + sale_items + pricing snapshot | Sale POST is financial source; fulfillment status separate. |
| Payment | Payment ledger + allocation | Payment source, reversal chain, settlement metadata. |
| Piutang | Receivable/customer ledger projection | Derived from posted sales, returns, payments, adjustments. |
| Inventory | Inventory ledger / stock movements | Never direct balance edit. |
| Transfer | Transfer header/lines/events | One Transfer ID from request to receipt. |
| Purchasing | PO + GR + supplier invoice + AP ledger | Stock at GR; AP at invoice. |
| Delivery | Delivery/shipment header/lines/events/POD | Stock issue at dispatch. |
| Return | Return header/lines/condition/disposition/refund | Request, physical, stock, finance are separate events. |
| Daily Cash | Cash session + cash movements + close snapshot | Per cashier/counter/shift. |
| Reporting | Read models / metric catalog | Read-only semantic layer. |
| Master/Admin | Canonical master + policy version + audit | Global master with explicit scoped override. |

## 5. Baseline Approval Matrix

| Action | Maker | Approver | Rule |
|---|---|---|---|
| Below minimum selling price | Cashier/Sales | Manager/authorized Pricing Approver | Always approval; threshold not bypassed by discount permission. |
| Credit limit exceeded / overdue override | Sales/Cashier | Finance/Branch Manager per policy | Temporary amount + expiry + reason. |
| Non-Order Receipt | Warehouse/Purchasing | Purchasing Manager/Branch Manager | Exception only. |
| Purchase over-receipt / invoice mismatch | Warehouse/Purchasing | Purchasing/Finance based on mismatch type | Tolerance configurable. |
| Stock adjustment/opname variance | Warehouse | Inventory/Branch Manager | Threshold configurable; high variance maker-checker. |
| Transfer discrepancy | Destination Warehouse | Source/Destination Manager | Short/damage/wrong item recorded. |
| Refund alternate method / high refund | Cashier/Finance | Manager/Finance Approver | Original method preferred. |
| Cash variance / reopen | Cashier | Branch Manager/Finance | Any variance reason; threshold approval. |
| Critical master change | Functional Admin | Data Owner/System Admin | Effective-dated when applicable. |
| Period unlock/backdate exception | Finance/Admin | Owner/Finance Approver | High risk + audit mandatory. |

## 6. Rule Precedence

Jika dua aturan tampak bertentangan, sistem menggunakan urutan prioritas berikut:

1. Security / legal / period lock.
2. Explicit approved override dengan policy version yang sah.
3. Customer / contract / transaction-specific rule.
4. Branch / warehouse / counter scoped policy.
5. Company/global policy.
6. System safe default.

Rule yang lebih spesifik tidak boleh melewati hard invariant seperti no-hard-delete historical transaction, stock ledger integrity, immutable audit, atau server-side authorization.

## 7. Parameter yang Wajib Dikonfirmasi Sebelum Database Lock

1. Discount limit per role dan nominal/percentage approval bands.
2. Credit limit default per customer type, overdue grace days, dan siapa yang boleh override.
3. Inventory costing method final (recommended: Weighted Average).
4. Reservation expiry untuk delivery/transfer yang belum diproses.
5. Stock opname tolerance per SKU/category/warehouse.
6. PO approval bands, receiving over-tolerance, dan 3-way match tolerance.
7. Return window per category, non-returnable items, restocking fee, dan return delivery fee.
8. POD minimum: receiver name only vs signature/photo/OTP untuk jenis delivery tertentu.
9. Cash variance threshold, reopen window, dan backdate transaction window.
10. Document numbering template per document type dan branch.
11. Tax/VAT profile dan aturan rounding resmi.
12. MFA/re-authentication coverage untuk privileged actions.
13. Branch-by-branch migration/cutover schedule dan historical data depth.
14. Offline POS policy: disallow (recommended P0) atau controlled offline queue.

## 8. Exit Criteria Business Rules v0.1

- Seluruh rule LOCKED diterima sebagai invariant sistem.
- Seluruh CONFIG mempunyai configuration key, scope, default value strategy, permission owner, dan audit requirement.
- Seluruh PENDING memiliki owner keputusan dan tanggal target sebelum Database Lock.
- State transition setiap modul konsisten dengan rule di dokumen ini.
- Approval baseline disetujui dan tidak ada role yang memiliki bypass tanpa audit.
- Source of truth per domain diterima agar schema ledger/projection tidak ambigu.
- Migration/cutover rule diterima untuk seluruh cabang RootScripts dan toko pusat Toqoo.
- Setelah approval dokumen ini, tahap berikutnya adalah Lock Database lalu Lock API.

## 9. Handoff Tahap Berikutnya

Setelah Business Rules ini disetujui, tahap berikutnya adalah **Lock Database**. Database design harus menerjemahkan rule di atas menjadi canonical entities, ledger tables, immutable IDs, state fields, policy version references, approval/audit objects, scopes, constraints, indexes, dan migration mapping tanpa menciptakan source of truth kedua.

_End of Business Rules v0.1_
