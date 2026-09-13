# Workflow per Modul v0.1 - Payment & Piutang

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-B-Workflow_Per_Modul_v0.1_Payment_Piutang_TB_Putra_SR.pdf`
- Source pages: 17
- Source SHA256: `6E592318FC70660F560F6D7C4E0A86759934996E574BE3F7CA21A283498DD904`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Workflow per Modul v0.1 - Payment & Piutang |
| --- | --- |
| Sistem | TB. Putra SR Unified Retail & Distribution System |
| Tahap | Workflow per Modul |
| Dependency utama | Sales/POS, Customer, Daily Cash, Return, Reporting, Audit |
| Sumber requirement | Feature Matrix Detail v0.1 + observasi RootScripts & Toqoo |
| Output berikutnya | Business Rules -> Lock Database -> Lock API -> Wireframe -><br>Acceptance Criteria |

Prinsip desain Payment dan piutang tidak boleh menjadi catatan terpisah dari invoice. Semua pembayaran, saldo piutang, refund, deposit, dan pergerakan kas harus membentuk ledger yang dapat direkonsiliasi serta ditelusuri ke dokumen asal.

## 1. Tujuan dan Ruang Lingkup

- Mendefinisikan alur pembayaran transaksi penjualan, baik tunai maupun non-tunai, sampai status invoice dan kas terbarui secara konsisten.

- Mendefinisikan workflow penjualan kredit/piutang per invoice, jatuh tempo, pembayaran sebagian, pelunasan, overdue, dan riwayat customer ledger.

- Mengatur split payment, deposit customer, refund, dan penerimaan pembayaran piutang tanpa menimbulkan saldo ganda.

- Menentukan titik approval, validasi credit limit, posting ledger, audit trail, dan integrasi ke Daily Cash serta Reporting.

- Menjadi dasar untuk penguncian Business Rules pada tahap berikutnya; angka batas, toleransi, dan SLA masih berstatus open decision.

## 2. Aktor dan Tanggung Jawab

| Role | Tugas utama | Batasan / kontrol |
| --- | --- | --- |
| Kasir | Menerima pembayaran POS, memilih<br>metode bayar, menerima pembayaran<br>piutang sesuai izin, mencetak bukti. | Tidak boleh mengubah nilai<br>invoice/posting historis; override wajib<br>melalui approval. |
| Sales | Memilih customer, term, referensi<br>transaksi, memonitor piutang customer<br>yang menjadi tanggung jawabnya. | Tidak menerima kas kecuali role dan<br>policy mengizinkan. |
| Supervisor | Menyetujui exception operasional: split<br>tertentu, koreksi metode bayar, refund<br>terbatas, over/under payment. | Batas nominal mengikuti Business Rules. |
| Manager Cabang | Menyetujui credit limit override, term<br>khusus, write-off/void finansial sesuai<br>kewenangan. | Scope hanya cabang yang diotorisasi. |

<!-- Source PDF page 2 -->

| Role | Tugas utama | Batasan / kontrol |
| --- | --- | --- |
| Finance / AR | Mengelola ledger piutang, penerimaan<br>piutang, alokasi pembayaran, overdue,<br>rekonsiliasi, adjustment terkontrol. | Tidak boleh mengubah invoice source<br>tanpa dokumen koreksi. |
| Owner / Admin Finance | Akses lintas cabang, konfigurasi metode<br>bayar, limit, policy, approval tingkat tinggi. | Semua aksi sensitif wajib audit. |
| System | Menghitung saldo, due date, posting ledger,<br>idempotency, status invoice, expected cash,<br>dan event integrasi. | Tidak boleh membuat posting parsial<br>tanpa rollback. |

## 3. Preconditions

- Invoice penjualan memiliki nomor unik, branch, customer, total, fulfillment, dan currency yang valid.

- Payment method aktif dan mempunyai mapping ke cash/bank/deposit/receivable.

- Jika transaksi tunai, kas harian user/counter sudah OPEN.

- Customer kredit memiliki payment term dan credit profile bila metode piutang dipilih.

- Sistem mengetahui outstanding piutang customer lintas invoice sesuai scope branch/company.

- Approval matrix, limit nominal, dan policy koreksi telah tersedia meskipun nilainya akan dikunci pada Business Rules.

<!-- Source PDF page 3 -->

## 4. Main Workflow - Pembayaran Langsung

[POS] Invoice siap dibayar

- > pilih payment method

- > input amount/reference bila diperlukan

- > validasi total alokasi pembayaran

- > validasi cash session / account / deposit

- > konfirmasi pembayaran

- > atomic posting: payment + invoice balance + cash/bank/deposit ledger

- > invoice = PAID atau PARTIAL

- > cetak/kirim bukti + publish event ke report/audit

| # | Aktivitas | Actor | Validasi / Output | Status |
| --- | --- | --- | --- | --- |
| 1 | Open payment panel | Kasir | Invoice masih payable,<br>bukan VOID/CANCELLED. | PAYMENT_DRAFT |
| 2 | Pilih metode pembayaran | Kasir | Metode tersedia sesuai<br>branch/counter. | PAYMENT_DRAFT |
| 3 | Input amount | Kasir | Amount > 0; tidak<br>melebihi aturan metode. | PAYMENT_DRAFT |
| 4 | Tambah metode kedua<br>(opsional) | Kasir | Split payment diizinkan. | PAYMENT_DRAFT |
| 5 | Validate allocation | System | Total allocated +<br>receivable = balance<br>invoice. | VALIDATED |
| 6 | Confirm | Kasir | User confirmation +<br>approval jika exception. | CONFIRMED |
| 7 | Post atomically | System | Create payment ledger<br>dan update invoice<br>balance. | POSTED |
| 8 | Close transaction | System | PAID bila balance=0;<br>PARTIAL bila masih ada<br>saldo. | PAID/PARTIAL |
| 9 | Receipt & event | System/Kasir | Bukti bayar, audit,<br>cash/report event. | COMPLETED |

## 5. Metode Pembayaran Final

| Metode | Perlakuan sistem | Dampak ledger | Kontrol utama |
| --- | --- | --- | --- |
| Tunai | Amount diterima dari kasir;<br>kembalian dihitung dari tendered<br>amount. | Cash session: cash in;<br>refund/change sesuai model<br>transaksi. | Kas harian wajib OPEN. |
| Transfer Bank | Wajib pilih/rekam rekening<br>tujuan atau channel dan<br>reference bila policy mewajibkan. | Bank/clearing ledger, tidak<br>menambah physical cash. | Cegah reference duplicate bila<br>reference digunakan. |
| Kredit/Debit | Rekam terminal/channel dan<br>reference. | Card/clearing ledger. | Settlement/reconciliation dapat<br>P1. |
| QRIS | Rekam provider/reference bila<br>integrasi tersedia. | Digital payment/clearing ledger. | Status success wajib tervalidasi<br>jika online. |
| Deposit Customer | Mengurangi saldo deposit<br>customer. | Deposit ledger debit + invoice<br>payment. | Tidak boleh membuat saldo<br>deposit negatif kecuali override. |
| Giro | Rekam nomor, bank, tanggal | Giro receivable/clearing. | Status dapat PENDING sampai |

<!-- Source PDF page 4 -->

| Metode | Perlakuan sistem | Dampak ledger | Kontrol utama |
| --- | --- | --- | --- |
|  | jatuh tempo/status pencairan. |  | cair. |
| Piutang | Tidak menghasilkan cash;<br>membentuk receivable sebesar<br>saldo. | AR ledger debit terhadap<br>customer/invoice. | Credit limit + term + approval. |

## 6. Split Payment

Rule inti Satu invoice dapat memiliki lebih dari satu payment allocation. Namun nilai invoice tidak boleh berubah karena proses pembayaran. Payment adalah child ledger dari invoice, bukan field tunggal pada invoice.

Invoice balance Rp 1.000.000 + Tunai Rp 300.000 + Transfer Rp 400.000 + Deposit Rp 100.000 + Piutang Rp 200.000 = Rp 1.000.000 -> valid

- Setiap allocation memiliki payment_method_id, amount, reference, status, created_by, dan audit metadata.

- Jika satu metode gagal pada saat posting, keseluruhan finalization transaksi harus rollback; tidak boleh setengah terposting.

- Perubahan allocation setelah POSTED dilakukan melalui reversal/correction document, bukan edit langsung.

- Combination matrix antar metode masih dikunci pada Business Rules.

<!-- Source PDF page 5 -->

## 7. Workflow Penjualan Kredit / Pembentukan Piutang

[POS] Customer dipilih

- > pilih metode PIUTANG

- > load credit profile

- > hitung outstanding saat ini + transaksi baru

- > validasi credit limit, overdue policy, customer status

- > tentukan payment term & due date

- > approval bila melampaui rule

- > finalisasi invoice

- > create receivable ledger OPEN

- > publish AR/customer/report event

| Step | Validasi wajib | Jika lolos | Jika gagal |
| --- | --- | --- | --- |
| Customer eligibility | Customer aktif dan diizinkan<br>kredit. | Lanjut credit check. | Block atau request approval. |
| Overdue check | Tidak melanggar overdue<br>policy. | Lanjut limit check. | Block/request approval. |
| Credit limit | Outstanding + new credit <=<br>available limit. | Lanjut term. | Request override atau ubah<br>pembayaran. |
| Payment term | Term valid untuk<br>customer/branch. | Calculate due date. | Gunakan default atau approval. |
| Due date | Tanggal valid terhadap<br>transaction date. | Create receivable. | Block invalid date. |
| Posting | Invoice dan AR dapat dibuat<br>atomically. | OPEN receivable. | Rollback seluruh finalization. |

## 8. Credit Limit, Term, dan Due Date

| Konsep | Definisi final | Catatan |
| --- | --- | --- |
| Credit Limit | Batas maksimal outstanding credit<br>customer yang berlaku pada scope<br>company/branch sesuai policy. | Nilai limit dan scope dikunci di Business<br>Rules. |
| Outstanding | Jumlah semua receivable OPEN + PARTIAL<br>+ OVERDUE yang belum diselesaikan. | Disarankan exclude cancelled/written-off<br>sesuai rule. |
| Available Credit | credit_limit - qualifying_outstanding. | Tidak boleh dihitung dari UI cache saja. |
| Payment Term | Jangka waktu pembayaran yang diizinkan,<br>mis. n hari atau tanggal tertentu. | Customer dapat memiliki default term. |
| Due Date | Tanggal jatuh tempo invoice kredit. | Dihitung konsisten dari transaction date +<br>term. |
| Override | Pengecualian limit/term yang memiliki<br>approver, reason, timestamp. | Tidak mengubah master credit limit<br>kecuali action khusus. |

Catatan penting Credit limit tidak boleh dicek hanya saat membuka POS. Sistem harus re-check saat finalisasi untuk mencegah dua transaksi paralel memakai limit yang sama.

<!-- Source PDF page 6 -->

## 9. Receivable State Machine

OPEN | payment sebagian v PARTIAL ---------> PAID | due date lewat v OVERDUE ---------> PAID | controlled write-off v WRITTEN_OFF

OPEN/PARTIAL -> CANCELLED hanya melalui reversal invoice yang valid

| Status | Makna | Boleh menerima<br>pembayaran? | Masuk outstanding? |
| --- | --- | --- | --- |
| OPEN | Belum ada pembayaran<br>terhadap saldo piutang. | Ya | Ya |
| PARTIAL | Sudah dibayar sebagian, saldo<br>masih > 0. | Ya | Ya |
| OVERDUE | Saldo belum lunas setelah due<br>date. | Ya | Ya |
| PAID | Saldo receivable = 0. | Tidak untuk invoice yang sama | Tidak |
| CANCELLED | Receivable dibatalkan karena<br>invoice/reversal sah. | Tidak | Tidak |
| WRITTEN_OFF | Saldo ditutup melalui write-off<br>berapproval. | Tidak normal | Tidak / sesuai report |

<!-- Source PDF page 7 -->

## 10. Workflow Penerimaan Pembayaran Piutang

[Customer / Finance] pilih customer atau invoice

- > tampilkan outstanding OPEN/PARTIAL/OVERDUE

- > input payment amount

- > pilih metode pembayaran

- > alokasikan ke invoice

- > validate allocation

- > confirm + post

- > update receivable balance/status

- > update cash/bank/deposit ledger

- > receipt + customer ledger + report

| # | Aktivitas | Actor | Kontrol |
| --- | --- | --- | --- |
| 1 | Search customer/invoice | Kasir/Finance | Branch scope dan permission. |
| 2 | Load outstanding | System | Urutkan due date / invoice date;<br>tampilkan balance. |
| 3 | Input received amount | Kasir/Finance | Amount > 0. |
| 4 | Allocate | User/System | Manual atau auto allocation<br>berdasarkan policy. |
| 5 | Validate | System | Total allocation = amount yang<br>diterima. |
| 6 | Post | System | Atomic payment + AR ledger +<br>cash/bank. |
| 7 | Update status | System | PAID bila balance=0; selain itu<br>PARTIAL/OVERDUE. |
| 8 | Issue receipt | System | Nomor receipt unik; link ke<br>invoice terkait. |

## 11. Partial Payment & Allocation Policy

- Payment dapat dialokasikan ke satu atau beberapa invoice customer bila permission dan workflow mendukung.

- Sistem menyimpan payment header dan payment allocations sehingga satu receipt dapat menjelaskan invoice mana yang dibayar.

- Default allocation yang direkomendasikan: invoice paling overdue/paling lama terlebih dahulu, tetapi user dapat mengubah sebelum post jika diizinkan.

- Setelah POSTED, reallocasi tidak dilakukan dengan edit langsung. Gunakan reversal + repost atau allocation adjustment yang diaudit.

- Jika pembayaran kurang dari invoice balance, status menjadi PARTIAL atau tetap OVERDUE jika due date telah lewat.

| Contoh | Invoice A | Invoice B | Payment | Hasil |
| --- | --- | --- | --- | --- |
| Bayar satu invoice<br>sebagian | 500.000 | - | 200.000 | A balance 300.000 -><br>PARTIAL |
| Bayar dua invoice | 300.000 | 400.000 | 500.000 | A PAID; B balance<br>200.000 |
| Pelunasan | 150.000 | - | 150.000 | A -> PAID |

<!-- Source PDF page 8 -->

## 12. Overdue Management

| Capability | Perilaku sistem | Pri |
| --- | --- | --- |
| Overdue scheduler | Menandai receivable menjadi OVERDUE<br>setelah melewati due date dan masih<br>balance > 0. | P0 |
| Customer warning | Menampilkan outstanding/overdue ketika<br>customer dipilih di POS. | P0 |
| Credit block | Dapat memblok transaksi kredit baru<br>menurut policy. | P0 |
| Aging bucket | 0-30, 31-60, 61-90, >90 atau konfigurasi<br>bisnis. | P1 |
| Reminder | Notifikasi internal/WA/email future<br>berdasarkan policy. | P2 |
| Collection note | Catatan follow-up per customer/invoice. | P1 |

## 13. Customer Ledger

Tujuan Customer ledger menjadi histori finansial tunggal untuk invoice kredit, payment allocation, return/refund, deposit movement, write-off, dan adjustment. Saldo pada layar pelanggan harus dapat direkonsiliasi kembali ke ledger.

| Field minimum | Contoh / fungsi |
| --- | --- |
| event_date | Tanggal posting finansial |
| customer_id | Customer canonical |
| document_type | SALE, PAYMENT, RETURN, DEPOSIT, WRITE_OFF, ADJUSTMENT |
| document_id | ID dokumen asal |
| debit | Menambah receivable |
| credit | Mengurangi receivable |
| running_balance | Opsional materialized; sumber kebenaran tetap posting ledger |
| branch_id | Cabang asal |
| created_by / approved_by | Traceability |

<!-- Source PDF page 9 -->

## 14. Workflow Deposit Customer

TOP UP DEPOSIT Customer -> payment received -> deposit ledger CREDIT -> saldo deposit naik

USE DEPOSIT Invoice -> pilih Deposit -> validate saldo -> deposit ledger DEBIT -> invoice payment

WITHDRAW DEPOSIT Request -> approval policy -> payout -> deposit ledger DEBIT -> saldo deposit turun

| Aksi | Validasi | Posting |
| --- | --- | --- |
| Top Up | Customer aktif, amount > 0, payment<br>source valid. | Payment/cash/bank + deposit increase. |
| Use for Invoice | Saldo tersedia >= allocation atau sesuai<br>partial rule. | Deposit decrease + invoice payment. |
| Withdraw | Saldo tersedia, permission, approval jika<br>threshold. | Deposit decrease + cash/bank out. |
| Correction | Tidak edit saldo langsung. | Reversal/adjustment beralasan dan audit. |

## 15. Refund & Return Integration

- Return Penjualan menentukan nilai refund/credit note; modul Payment hanya mengeksekusi cara pengembaliannya.

- Refund tunai mengurangi cash session; refund transfer menghasilkan bank out/clearing; refund ke deposit menambah saldo deposit customer.

- Jika invoice masih memiliki piutang, return dapat mengurangi outstanding lebih dulu sesuai Business Rules sebelum cash refund diberikan.

- Refund yang sudah POSTED tidak diedit langsung; gunakan reversal yang diaudit.

- Refund harus merujuk return document atau dokumen koreksi yang sah untuk mencegah pengeluaran dana tanpa sumber.

| Scenario | Invoice/AR impact | Payment impact |
| --- | --- | --- |
| Return invoice sudah lunas | Invoice tetap historis; return/credit note<br>terhubung. | Refund sesuai metode yang disetujui. |
| Return invoice masih piutang | Receivable dapat dikurangi sebesar nilai<br>return. | Refund tunai hanya bila credit note<br>melebihi outstanding atau rule<br>mengizinkan. |
| Refund ke deposit | Tidak menambah physical cash out. | Deposit balance customer bertambah. |

## 16. Daily Cash Integration

| Event | Dampak kas harian |
| --- | --- |
| Cash sale payment | Kas Masuk - Penjualan Tunai |
| Cash receivable payment | Kas Masuk - Pembayaran Piutang |
| Cash deposit top-up | Kas Masuk - Topup Deposit |

<!-- Source PDF page 10 -->

| Event | Dampak kas harian |
| --- | --- |
| Cash sales refund | Kas Keluar - Retur Penjualan |
| Deposit withdrawal cash | Kas Keluar - Withdraw Deposit |
| Cash correction/reversal | Mutasi koreksi sesuai reversal; selalu audit |

Rekonsiliasi Expected cash pada penutupan kas harus dibentuk dari opening cash + posted cash-in - posted cash-out. Payment non-tunai tidak boleh mengubah expected physical cash.

## 17. Payment State Machine

DRAFT -> VALIDATED -> POSTED | +-> REVERSED

Untuk channel asynchronous: DRAFT -> PENDING -> POSTED / FAILED / EXPIRED

POSTED tidak boleh kembali DRAFT.

<!-- Source PDF page 11 -->

## 18. Approval & Exception Paths

| Exception | Default action | Approver minimum | Audit requirement |
| --- | --- | --- | --- |
| Credit limit terlampaui | Block + request override | Supervisor/Manager sesuai<br>threshold | Old/new exposure, reason,<br>approver. |
| Customer memiliki overdue berat | Block kredit baru | Manager/Owner sesuai policy | Overdue snapshot + reason. |
| Payment term di luar default | Request approval | Supervisor/Manager | Term default vs approved term. |
| Deposit menjadi negatif | Block | Manager jika bisnis memang<br>mengizinkan | Balance before/after. |
| Refund di atas threshold | Request approval | Supervisor/Manager | Return source + amount. |
| Write-off piutang | Request approval | Manager/Owner/Finance | Reason + supporting doc. |
| Reversal payment | Request approval | Supervisor/Finance | Original payment + reversal id. |
| Backdate payment | Request approval | Finance/Manager | Business date vs posted date. |

## 19. Atomic Posting & Ledger Rules

- Posting pembayaran harus transactional: payment header, allocation, invoice balance, receivable ledger, cash/bank/deposit ledger, dan audit event sukses bersama atau rollback bersama.

- Setiap request finalization memiliki idempotency key untuk mencegah double posting akibat double-click, retry jaringan, atau refresh browser.

- Nomor receipt/payment reference internal unik per scope yang ditentukan.

- Saldo invoice tidak dihitung dari field manual; balance = invoice_total - net posted payments - valid credit notes/returns sesuai model final.

- Tidak ada hard delete untuk transaksi finansial yang sudah POSTED. Gunakan REVERSED/CANCELLED dengan relasi dokumen asal. BEGIN TRANSACTION lock/re-check invoice & credit exposure create payment create allocations post cash/bank/deposit/AR entries recalc invoice / receivable status write audit event COMMIT publish async integration event

## 20. Data Objects Minimum

| Field | Value |
| --- | --- |
| Entity | Field minimum / relasi utama |
| payments | id, payment_no, customer_id, branch_id, payment_date, total_amount,<br>status, created_by, approved_by, idempotency_key |
| payment_allocations | payment_id, invoice_id/receivable_id, amount, allocation_type |
| payment_methods | code, name, type, branch availability, cash_effect, async_flag, active |
| receivables | invoice_id, customer_id, original_amount, balance, due_date, status,<br>term_id |
| receivable_ledger | receivable_id, document_type/id, debit, credit, posting_date, branch_id |
| customer_credit_profiles | customer_id, credit_limit, default_term, status, policy flags |

<!-- Source PDF page 12 -->

| Field | Value |
| --- | --- |
| Entity | Field minimum / relasi utama |
| deposits / deposit_ledger | customer_id, document source, debit, credit, balance support |
| cash_sessions / cash_movements | session_id, movement_type, source_document, amount, direction |
| approvals | request_type, source_id, requester, approver, reason, decision,<br>timestamps |
| audit_events | actor, action, entity, entity_id, before/after metadata, timestamp,<br>device/session info where available |

<!-- Source PDF page 13 -->

## 21. Integration & Dependency Map

| Module | Input ke Payment/Piutang | Output dari Payment/Piutang |
| --- | --- | --- |
| Sales/POS | Invoice total, customer, branch, tax,<br>fulfillment. | Payment status, invoice balance, receipt. |
| Customer/Relasi | Credit profile, deposit balance, term. | Outstanding, ledger, last payment, exposure. |
| Daily Cash | Open cash session / cashier context. | Cash in/out movements, expected cash. |
| Return | Return/credit note amount and approval. | Refund/payment reversal posting. |
| Inventory | Tidak mengubah stok secara langsung. | Tidak ada, kecuali via return/sales source. |
| Delivery | Status fulfillment dapat memengaruhi policy<br>penagihan tertentu. | Payment/credit status untuk release order jika<br>rule ada. |
| Reporting | Request period/filter. | Sales payment, AR aging, collection, payment<br>mix. |
| Audit/Approval | Permission & approval config. | Financial audit events, exception decisions. |

## 22. Event Integration

| Event | Triggered when | Consumer utama |
| --- | --- | --- |
| payment.posted | Payment berhasil COMMIT. | Sales history, Daily Cash, Reporting, Audit |
| payment.reversed | Reversal berhasil COMMIT. | Daily Cash, Reporting, Audit |
| receivable.created | Invoice kredit final. | AR dashboard, customer ledger, reporting |
| receivable.partially_paid | Saldo turun tapi > 0. | AR dashboard, reporting |
| receivable.paid | Balance menjadi 0. | AR dashboard, customer, reporting |
| receivable.overdue | Due date terlewati dan balance > 0. | POS warning, manager dashboard, collection |
| deposit.changed | Topup/use/withdraw/correction posted. | Customer ledger, POS, reporting |
| credit_override.approved | Override disetujui. | POS/payment finalization |

## 23. Error Handling & Idempotency

| Field | Value |
| --- | --- |
| Kondisi | Respons sistem |
| Double submit | Kembalikan hasil transaksi pertama berdasarkan idempotency<br>key; jangan buat payment kedua. |
| Invoice berubah saat payment screen terbuka | Re-fetch balance dan minta user review sebelum post. |
| Cash session CLOSED | Block cash payment; tawarkan metode lain atau buka kas sesuai<br>permission. |
| Deposit tidak cukup | Block allocation deposit atau kurangi hingga saldo tersedia. |
| Credit exposure berubah paralel | Re-check pada commit; request approval/block jika limit kini<br>terlampaui. |
| Bank/QR async gagal | Status FAILED/PENDING; jangan tandai invoice PAID sebelum<br>success policy terpenuhi. |
| Network putus setelah submit | Retry menggunakan idempotency key dan tampilkan status final<br>server. |

<!-- Source PDF page 14 -->

| Field | Value |
| --- | --- |
| Kondisi | Respons sistem |
| Posting sebagian gagal | Database rollback dan tidak menerbitkan event success. |

## 24. Security & Audit Trail

- Semua endpoint finansial harus memeriksa role, branch scope, counter/cash session, dan object-level access.

- Field sensitif seperti credit limit, payment term, method configuration, write-off, dan reversal membutuhkan permission terpisah.

- Audit minimal mencatat siapa, kapan, cabang, action, source document, amount, reason, approver, dan reference.

- Perubahan master finansial tidak boleh retroaktif mengubah transaksi historis.

- Export laporan finansial dapat dibatasi oleh role karena memuat data sensitif bisnis.

<!-- Source PDF page 15 -->

## 25. Reporting Requirements

| Report / View | Minimum content | Pri |
| --- | --- | --- |
| Payment Mix | Tunai, transfer, QRIS, card, deposit, giro,<br>piutang per periode/cabang/kasir. | P0 |
| Outstanding Receivable | Customer, invoice, original, paid, balance, due<br>date, status. | P0 |
| AR Aging | Bucket umur piutang + total per<br>customer/cabang. | P1 |
| Collection Report | Payment piutang per<br>hari/user/customer/metode. | P1 |
| Customer Statement | Opening, invoice, return, payment,<br>adjustment, closing balance. | P1 |
| Credit Exposure | Limit, outstanding, available credit, overdue. | P0 |
| Deposit Statement | Topup, use, withdraw, adjustment, closing<br>balance. | P1 |
| Reversal/Exception Report | Payment reversal, write-off, override,<br>backdate. | P1 |

## 26. Role Capability Matrix - Draft

| Capability | Kasir | Sales | Supervisor | Manager | Finance | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| Receive POS<br>payment | Yes | No* | Yes | Yes | Yes | Yes |
| Create credit sale | By permission | Request | Yes | Yes | Yes | Yes |
| Override credit<br>limit | No | No | Limited | Yes | Policy | Yes |
| Receive AR<br>payment | Limited | No* | Yes | Yes | Yes | Yes |
| Topup deposit | Limited | No | Yes | Yes | Yes | Yes |
| Withdraw deposit | No/Request | No | Limited | Yes | Yes | Yes |
| Reverse payment | No | No | Request | Limited | Yes | Yes |
| Write-off | No | No | No | Request | Limited | Yes |
| View AR aging | Limited | Own customers | Branch | Branch | Yes | Yes |

Catatan Tanda * menunjukkan capability dapat diberikan oleh konfigurasi role, bukan default. Matrix ini belum menjadi rule final sampai tahap Business Rules.

## 27. Acceptance Checkpoint - Workflow Level

- Satu invoice dapat dibayar penuh, sebagian, atau split payment tanpa menghasilkan saldo yang tidak konsisten.

- Penjualan kredit membentuk receivable per invoice dengan due date dan status yang dapat ditelusuri.

- Credit limit dan overdue diperiksa ulang pada finalisasi, bukan hanya saat membuka transaksi.

<!-- Source PDF page 16 -->

- Pembayaran piutang dapat dialokasikan dan menghasilkan customer ledger yang dapat direkonsiliasi.

- Cash payment terhubung ke kas harian; non-cash tidak menaikkan expected physical cash.

- Deposit customer memiliki ledger topup/use/withdraw dan tidak dapat diubah langsung tanpa posting koreksi.

- Refund/reversal tidak menghapus payment lama; selalu ada link original -> correction.

- Double submit/retry tidak dapat membuat double payment.

- Semua exception sensitif memiliki approval dan audit trail.

- Report outstanding dan payment dapat ditelusuri hingga invoice/payment source.

## 28. Open Decisions untuk Business Rules

| ID | Keputusan yang belum dikunci | Dampak |
| --- | --- | --- |
| BR-PAY-01 | Metode pembayaran mana yang boleh<br>dikombinasikan dalam split payment. | POS validation |
| BR-PAY-02 | Apakah cash overpayment boleh dan<br>bagaimana perlakuan kembalian. | Cash & receipt |
| BR-AR-01 | Credit limit berlaku company-wide atau per<br>cabang. | Credit exposure |
| BR-AR-02 | Threshold overdue yang memblok penjualan<br>kredit baru. | Sales approval |
| BR-AR-03 | Default payment term per tipe customer dan<br>exception. | Due date |
| BR-AR-04 | Aturan auto allocation pembayaran piutang. | AR collection |
| BR-AR-05 | Siapa yang boleh menerima pembayaran<br>piutang di kasir vs finance. | RBAC |
| BR-DEP-01 | Apakah deposit boleh negatif dan limitnya. | Deposit ledger |
| BR-REF-01 | Prioritas return untuk mengurangi piutang vs<br>cash refund. | Return integration |
| BR-REV-01 | Threshold dan approval<br>reversal/write-off/backdate. | Security/audit |
| BR-GIRO-01 | Kapan giro dianggap melunasi invoice: saat<br>diterima atau saat cair. | Payment status |
| BR-QR-01 | Handling QRIS/online payment<br>pending/timeout. | Async payment |

## 29. Exit Criteria Modul Payment & Piutang

- Workflow happy path, credit path, collection, deposit, refund, reversal, dan exception telah direview stakeholder.

- Status payment dan receivable disetujui sebagai state machine dasar.

- Dependency ke POS, Daily Cash, Return, Customer, Reporting, dan Approval telah diterima.

- Open Decisions di atas dipindahkan ke dokumen Business Rules dan tidak dianggap sudah final.

- Setelah modul ini disetujui, urutan workflow berikutnya: Inventory -> Transfer Antar Cabang -> Purchasing -> Delivery -> Return -> Daily Cash -> Reporting -> Master Data/Admin.

<!-- Source PDF page 17 -->

## 30. Status Dokumen dan Next Step

Status dokumen Draft for Review. Dokumen ini mengunci alur proses pada level workflow, tetapi belum mengunci threshold, nominal, SLA, formula ageing, policy giro/QRIS, atau kewenangan approval detail. Semua itu dibahas pada tahap Business Rules.

| Field | Value |
| --- | --- |
| Review checkpoint | Status saat ini |
| Workflow pembayaran langsung, split payment, dan posting<br>ledger | Defined - menunggu review stakeholder |
| Workflow kredit/piutang, due date, partial payment, overdue | Defined - menunggu Business Rules |
| Deposit, refund, reversal, Daily Cash integration | Defined - policy detail belum dikunci |
| RBAC dan approval threshold | Draft - dikunci pada Business Rules |
| Database/API field detail | Belum dikunci - tahap setelah Business Rules |

- Setelah dokumen ini disetujui, lanjutkan Workflow Inventory sesuai urutan proyek.

- Open Decisions BR-PAY/BR-AR/BR-DEP/BR-REF/BR-REV dipindahkan ke dokumen Business Rules agar tidak hilang.

- Tidak ada perubahan implementasi finansial yang dianggap final sebelum Business Rules disetujui dan Database/API dikunci.
