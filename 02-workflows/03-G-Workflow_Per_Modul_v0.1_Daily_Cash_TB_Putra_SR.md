# Workflow per Modul v0.1 - Daily Cash

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-G-Workflow_Per_Modul_v0.1_Daily_Cash_TB_Putra_SR.pdf`
- Source pages: 11
- Source SHA256: `3A1092217E55A70D4FE1B6E5C6AC32EC9249AD52642FB6EDA8E9DED3A9705159`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Nilai |
| --- | --- |
| Versi | v0.1 |
| Modul | Daily Cash - Cash Session, Drawer Reconciliation & Shift Closing |
| Status | Draft for Review |
| Sumber desain | RootScripts + Toqoo + Unified Workflow Blueprint |
| Owner proses | Cashier / Store Supervisor / Finance / Owner |
| Tahap proyek | Workflow per Modul -> Business Rules |

### Keputusan arsitektur utama

Daily Cash adalah sub-ledger operasional per kasir/counter/shift untuk merekonsiliasi uang fisik dan kanal pembayaran, bukan pengganti General Ledger. Semua cash-in/cash-out harus berasal dari transaksi sumber atau Cash Adjustment yang disetujui. Menutup kas tidak mengubah transaksi sumber; closing hanya mengunci sesi, menghitung expected vs actual, mencatat variance, dan membuat jejak rekonsiliasi yang dapat diaudit.

- Menyatukan pola kas harian modern Toqoo dengan kontrol dokumen, laporan, dan audit dari workflow unified TB. Putra SR.

- Mencatat lifecycle kas per user/counter/shift: Buka Kas -> Posting Movement -> Monitoring -> Rekonsiliasi -> Tutup Kas -> Approval Variance.

- Memisahkan uang fisik di cash drawer dari pembayaran non-tunai, namun tetap merekonsiliasi seluruh metode pembayaran dalam satu shift summary.

- Menghubungkan Daily Cash ke Sales/POS, Payment & Piutang, Purchasing, Return, Deposit, Delivery/COD, dan Reporting melalui source reference yang konsisten.

- Menjadi dasar Business Rules untuk opening float, variance tolerance, approval threshold, cash adjustment, reopen policy, denomination count, dan handover.

| Sumber | Kekuatan yang dipertahankan | Peningkatan pada sistem baru |
| --- | --- | --- |
| RootScripts | Sales report, payment/refund visibility, user/store<br>context, printable operational report. | Tambahkan explicit cash session dan source-linked<br>cash movement agar rekonsiliasi drawer tidak<br>bergantung pada rekap penjualan saja. |
| Toqoo | Buka Kas Harian, Cash Awal, Total Cash, detail Kas<br>Masuk/Keluar, payment-channel summary, report<br>PDF. | Pisahkan expected cash, actual count, variance,<br>approval, non-cash reconciliation, dan immutable<br>source posting. |
| Sistem Baru | Menggabungkan monitoring operasional dan kontrol<br>transaksi. | Daily Cash menjadi canonical shift reconciliation<br>lintas cabang/counter/cashier dengan audit trail dan<br>posting idempotent. |

| Role | Tanggung jawab utama | Batasan kontrol |
| --- | --- | --- |
| Kasir | Buka shift, input opening float, menjalankan POS,<br>menerima/keluarkan cash yang valid, hitung fisik,<br>ajukan tutup kas. | Tidak boleh menghapus cash movement yang sudah<br>POSTED atau approve variance sendiri di atas batas. |
| Sales | Mendukung transaksi/customer; tidak memegang<br>drawer sebagai fungsi utama. | Tidak boleh post cash movement tanpa cash-session<br>permission. |
| Supervisor Toko | Approve opening/adjustment tertentu, review<br>variance, close exception, reopen request. | Tidak mengubah source transaction untuk<br>menyesuaikan selisih kas. |
| Finance | Review pembayaran non-tunai, piutang/utang, cash<br>transfer, bank settlement, dan accounting handoff. | Tidak boleh mengubah actual physical count kasir<br>tanpa audit correction. |
| Owner/Manager | Monitoring multi-cabang, approval high-value | Akses koreksi harus tercatat sebagai approval/reversal, |

<!-- Source PDF page 2 -->

| Role | Tanggung jawab utama | Batasan kontrol |
| --- | --- | --- |
|  | variance/reopen, policy oversight. | bukan edit langsung. |
| System | Generate movement dari source module, hitung<br>expected cash, lock state, enforce<br>concurrency/idempotency. | Tidak boleh membuat balancing movement otomatis<br>untuk menutupi variance. |

## 4. Capability Scope Daily Cash

| Capability | Priority | Catatan desain |
| --- | --- | --- |
| Open Cash Session | P0 | Opening float, cashier, branch, counter, timestamp,<br>device/session context. |
| Cash In / Cash Out Ledger | P0 | Source-linked, immutable after posting; reversal<br>creates opposite movement. |
| Sales Cash & Change | P0 | Auto-post dari Payment/POS; change dicatat sebagai<br>cash out atau net rule yang konsisten. |
| AR Collection / Payable Payment | P0 | Cash impact berasal dari Payment &<br>Piutang/Purchasing, bukan input ulang manual. |
| Deposit Top-up / Withdraw | P0 | Cash movement terhubung ke customer deposit<br>ledger. |
| Return Refund | P0 | Refund hanya dari Return settlement state yang valid. |
| Expected vs Actual Cash | P0 | Expected dihitung sistem; actual diinput dari count<br>fisik. |
| Variance & Approval | P0 | Tolerance dan approval threshold dikunci di Business<br>Rules. |
| Close / Lock Shift | P0 | Setelah CLOSED tidak dapat menerima movement<br>baru kecuali approved reopen/correction. |
| Non-Cash Reconciliation | P0 | Transfer, card, giro, deposit, credit, customer point<br>ditampilkan terpisah. |
| Multi-Cashier / Counter / Shift | P1 | Setiap cash session memiliki unique ownership dan<br>handover policy. |
| Denomination Count | P1 | Count per pecahan rupiah, opsional pada MVP namun<br>direkomendasikan. |
| Cash Transfer Drawer-to-Safe | P1 | Explicit cash transfer object dan dual<br>acknowledgement. |
| Auto Bank Reconciliation | P2 | Integrasi bank/payment gateway di fase lanjutan. |

## 5. Canonical Model dan Definisi

| Istilah | Definisi final v0.1 |
| --- | --- |
| Cash Session | Sesi kas milik satu cashier pada branch/counter/shift dengan lifecycle OPEN<br>sampai CLOSED. |
| Opening Float | Uang fisik awal yang dimasukkan ke drawer pada saat session dibuka. |
| Cash Movement | Event uang masuk/keluar yang memiliki amount, direction, source_type,<br>source_id, timestamp, actor, dan status. |
| Expected Cash | Saldo sistem: Opening Float + Posted Cash In - Posted Cash Out. |
| Actual Cash | Jumlah uang fisik hasil count pada saat closing/checkpoint. |
| Variance | Actual Cash - Expected Cash. Positif = overage, negatif = shortage. |
| Non-Cash Settlement | Pembayaran selain uang fisik: transfer bank, kartu/debit, giro, deposit,<br>piutang, customer point, QRIS bila tersedia. |
| Cash Adjustment | Movement manual exception yang memerlukan reason, evidence, dan<br>approval sesuai policy. |
| Close Snapshot | Snapshot immutable atas expected, actual, variance, payment-channel totals,<br>dan user/approval pada closing. |

<!-- Source PDF page 3 -->

### Prinsip sumber data

Daily Cash tidak menerima input ulang nominal penjualan, refund, pembayaran piutang, pembelian, atau deposit jika source module sudah mem-post transaksi tersebut. UI boleh menampilkan agregat, tetapi nominal canonical berasal dari movement/source posting agar tidak terjadi double entry.

## 6. Scope Cash vs Non-Cash

| Channel / Event | Masuk ke expected physical cash? | Tetap direkonsiliasi di shift? |
| --- | --- | --- |
| Tunai | Ya | Ya |
| Kembalian tunai | Ya, sebagai cash out / net rule | Ya |
| Transfer Bank / QRIS | Tidak | Ya |
| Kredit/Debit Card | Tidak | Ya |
| Giro | Tidak | Ya |
| Customer Deposit | Tidak pada saat dipakai; cash impact terjadi saat top-<br>up/withdraw sesuai channel | Ya |
| Piutang | Tidak saat invoice kredit; cash impact ketika<br>collection cash diterima | Ya |
| Customer Point | Tidak | Ya |
| Cash Adjustment | Ya | Ya |

## 7. Preconditions - Buka Kas Harian

- User harus aktif, memiliki role/permission cashier, terikat ke branch dan counter/location yang valid.

- Tidak boleh ada Cash Session lain berstatus OPEN untuk kombinasi cashier + counter yang sama, kecuali policy multi-drawer eksplisit.

- Opening float diinput dalam Rupiah; sistem menyimpan user, timestamp, branch, counter, device/session, dan optional supervisor approval.

- Jika opening float berbeda dari standard float, sistem dapat meminta reason/approval sesuai Business Rules.

- Transaksi POS cash tidak boleh diposting ke drawer tanpa active cash session; non-cash policy dapat tetap diizinkan atau diblok sesuai rule final.

8. Main Workflow - Open Cash Session

| Step | Stage | Aktivitas | System Effect |
| --- | --- | --- | --- |
| 01 | Initiate | Kasir memilih Buka Kas Harian. | System cek existing open session, role,<br>branch, counter. |
| 02 | Input | Kasir konfirmasi cashier, waktu buka,<br>opening float; optional denomination. | Create cash_session DRAFT. |
| 03 | Validate | Validasi amount, active session,<br>business date, counter/device. | Block duplicate session dan invalid<br>context. |
| 04 | Approve | Jika melewati threshold/exception,<br>kirim approval Supervisor. | Status<br>OPENING_APPROVAL_REQUIRED. |
| 05 | Open | System commit opening float dan<br>session. | cash_session=OPEN; opening<br>movement POSTED. |
| 06 | Enable | POS/Payment source dapat mem-post<br>cash movement ke session. | Drawer ready for transactions. |

## 9. State Machine - Cash Session

| State | Makna | Transisi utama |
| --- | --- | --- |
| DRAFT | Form opening belum committed. | OPEN / CANCELLED |
| OPENING_APPROVAL_REQUIRED | Opening float/exception butuh approval. | OPEN / REJECTED |
| OPEN | Session aktif dan menerima movement. | CLOSING / SUSPENDED |
| CLOSING | Kasir sedang count dan rekonsiliasi; source posting<br>baru dibekukan/queued sesuai policy. | VARIANCE_REVIEW / CLOSED / OPEN |

<!-- Source PDF page 4 -->

| State | Makna | Transisi utama |
| --- | --- | --- |
| VARIANCE_REVIEW | Actual vs expected melewati tolerance. | CLOSED / RECOUNT / OPEN |
| CLOSED | Session locked; snapshot final disimpan. | REOPEN_REQUESTED |
| REOPEN_REQUESTED | Permintaan koreksi setelah close. | REOPENED / REJECTED |
| REOPENED | Session dibuka hanya untuk correction/reversal<br>terkontrol. | CLOSED |
| SUSPENDED | Exception operasional/device/user. | OPEN / CLOSING |

## 10. Penomoran dan Identitas Session

Direkomendasikan format internal seperti CS-{BRANCH}-{YYYYMMDD}-{COUNTER}-{SEQ}. Nomor tidak wajib ditampilkan penuh ke kasir, tetapi harus unik, immutable, dan menjadi foreign key untuk setiap movement, close snapshot, approval, report, serta audit event.

## 11. Cash Movement - Field Minimum

| Field | Required | Catatan |
| --- | --- | --- |
| cash_movement_id | Yes | Unique immutable ID. |
| cash_session_id | Yes | Session drawer tujuan. |
| direction | Yes | IN / OUT. |
| movement_type | Yes | Enum canonical. |
| amount | Yes | > 0; currency IDR. |
| source_type + source_id | Normal flow | Sales payment, AR collection, return refund, purchase<br>payment, deposit, adjustment, etc. |
| occurred_at / posted_at | Yes | Business time + posting time. |
| actor_user_id | Yes | User/system actor. |
| status | Yes | PENDING / POSTED / REVERSED. |
| reason_code | Exception | Mandatory for adjustment/reversal/manual movement. |
| approval_id | Conditional | Required by threshold/policy. |
| idempotency_key | System | Prevent duplicate source posting. |

## 12. Movement Type - Kas Masuk

| Movement Type | Source normal | Impact |
| --- | --- | --- |
| OPENING_FLOAT | Cash Session Open | Tambah expected cash. |
| CASH_SALE | Sales/POS Payment | Tambah expected cash. |
| AR_COLLECTION_CASH | Payment & Piutang | Tambah expected cash. |
| DEPOSIT_TOPUP_CASH | Customer Deposit | Tambah expected cash dan customer deposit ledger. |
| PURCHASE_RETURN_REFUND_CASH | Purchase Return settlement | Tambah expected cash jika supplier refund cash. |
| CASH_ADDITION | Approved cash adjustment / safe transfer in | Tambah expected cash; reason/evidence required. |
| CASH_TRANSFER_IN | Drawer/Safe transfer | Tambah expected cash; paired source transfer<br>required. |
| REVERSAL_IN | Reversal dari prior cash-out | Tambah expected cash, linked to original movement. |

## 13. Movement Type - Kas Keluar

| Movement Type | Source normal | Impact |
| --- | --- | --- |
| CHANGE_GIVEN | Sales/POS | Kurangi expected cash jika model gross cash-in<br>digunakan. |
| SALES_RETURN_REFUND_CASH | Return + Payment settlement | Kurangi expected cash. |

<!-- Source PDF page 5 -->

| Movement Type | Source normal | Impact |
| --- | --- | --- |
| AP_PAYMENT_CASH | Purchasing / Payable Payment | Kurangi expected cash. |
| DEPOSIT_WITHDRAW_CASH | Customer Deposit | Kurangi expected cash dan deposit ledger. |
| PURCHASE_LOCAL_CASH | Purchasing approved cash purchase | Kurangi expected cash. |
| OTHER_PAYMENT | Approved operational cash expense | Kurangi expected cash; category/reason required. |
| VOID/CANCEL_REFUND_CASH | Payment reversal/cancel settlement | Kurangi expected cash bila uang benar-benar keluar. |
| CASH_TRANSFER_OUT | Drawer-to-safe/drawer transfer | Kurangi expected cash; paired transfer required. |
| REVERSAL_OUT | Reversal dari prior cash-in | Kurangi expected cash, linked to original movement. |

## 14. Rule Kembalian Tunai - Pilih Satu Model

### Rekomendasi canonical

Gunakan model GROSS: cash received dari customer dicatat penuh sebagai CASH_SALE_IN dan kembalian dicatat sebagai CHANGE_GIVEN_OUT. Model ini paling mudah direkonsiliasi ke uang fisik, payment tender, dan audit. Alternatif NET hanya menyimpan net cash impact, tetapi mengurangi detail tender. Keputusan final dikunci pada Business Rules.

## 15. Manual Cash Movement / Cash Adjustment

- Manual movement hanya untuk kejadian yang memang tidak memiliki source transaction; bukan untuk memperbaiki bug atau menyeimbangkan variance.

- Wajib direction, amount, category, reason code, note, actor, branch/counter, dan evidence bila policy meminta.

- High-value adjustment harus approval sebelum POSTED.

- Adjustment yang salah tidak diedit/hapus; buat reversal lalu movement baru yang benar.

- Report harus dapat memisahkan system-generated movement dan manual adjustment.

## 16. Payment Channel Reconciliation

| Metode | Source of truth | Data yang direkonsiliasi | Drawer impact |
| --- | --- | --- | --- |
| Tunai | cash_movements | Tender cash, change, refund, collection,<br>expense. | Ya |
| Transfer/QRIS | payments + bank settlement | Transaction amount, reference,<br>settlement status. | Tidak |
| Kredit/Debit | payments / EDC settlement | Gross, fee, settlement batch, variance. | Tidak |
| Giro | payments / giro register | Nominal, due/cleared status. | Tidak |
| Deposit | customer_deposit_ledger | Top-up, usage, withdraw. | Tergantung funding channel |
| Piutang | AR ledger | Credit sale, cash/non-cash collection,<br>outstanding. | Hanya saat collection cash |
| Customer Point | loyalty ledger | Point redeemed/returned. | Tidak |

## 17. Formula Expected Cash

### Formula minimum

Expected Cash = Opening Float + Σ Posted Cash In - Σ Posted Cash Out. Semua movement REVERSED tidak dihitung sebagai event aktif; reversal sendiri diposting sebagai movement lawan yang memiliki original_movement_id. Formula harus dapat direbuild dari ledger, bukan disimpan sebagai angka tanpa detail.

## 18. Cash Count dan Actual Cash

- Kasir memilih Tutup Kas atau checkpoint count; sistem membekukan snapshot expected pada cutoff time.

- Kasir menghitung uang fisik. MVP dapat menerima total amount; P1 direkomendasikan denomination count per pecahan untuk mengurangi salah hitung.

- Jika denomination count digunakan, actual cash dihitung sistem dari qty x nominal dan user tidak mengetik total manual.

<!-- Source PDF page 6 -->

- Supervisor dapat meminta recount tanpa mengubah expected cash.

- Actual count dan recount history disimpan; nilai sebelumnya tidak ditimpa.

## 19. Variance Calculation dan Classification

| Kondisi | Formula | Treatment |
| --- | --- | --- |
| Balanced | Actual = Expected | Dapat close normal. |
| Cash Over | Actual > Expected | Record overage; reason/approval sesuai threshold. |
| Cash Short | Actual < Expected | Record shortage; reason/approval sesuai threshold. |
| Unreconciled Source | Payment/source mismatch | Tahan close atau close with exception sesuai policy. |
| Pending Posting | Ada movement PENDING/queue | System wajib resolve atau block closing. |
| Non-Cash Difference | Bank/EDC amount mismatch | Tidak mengubah physical variance; dicatat<br>reconciliation exception terpisah. |

## 20. Variance Approval

- Tolerance amount/percentage belum dikunci; Business Rules menentukan no-approval, supervisor, manager, dan owner threshold.

- Approver melihat expected, actual, variance, top cash movements, manual adjustments, open source exceptions, dan recount history.

- Approval tidak membuat balancing entry otomatis. Variance tetap tercatat sebagai variance dan dapat menghasilkan separate accounting adjustment setelah review.

- Kasir tidak boleh approve variance miliknya sendiri jika melewati tolerance.

21. Main Workflow - Close Cash Session

| Step | Stage | Aktivitas | System Effect |
| --- | --- | --- | --- |
| 01 | Initiate | Kasir pilih Tutup Kas. | Session -> CLOSING; system membuat<br>cutoff snapshot. |
| 02 | Pre-check | System cek PENDING movement,<br>transaksi POS belum selesai,<br>refund/payment queue, dan source<br>errors. | Block close jika critical unresolved. |
| 03 | Count | Kasir input actual cash / denomination<br>count. | Store cash_count snapshot. |
| 04 | Calculate | System hitung expected, actual,<br>variance, serta totals per payment<br>channel. | Generate reconciliation summary. |
| 05 | Review | Kasir review cash in/out dan non-cash<br>totals. | Can request recount before submit. |
| 06 | Approval | Jika variance/exception melewati rule -><br>Supervisor/Manager review. | Session -> VARIANCE_REVIEW. |
| 07 | Close | Approve/within tolerance -> commit<br>close snapshot. | Session=CLOSED; movement cutoff<br>locked. |
| 08 | Handover | Optional cash handover/safe deposit<br>dibuat sebagai explicit transfer. | Create cash_transfer / next shift<br>evidence. |
| 09 | Report | Generate Daily Cash report/PDF and<br>reporting event. | Available to Finance/Owner. |

## 22. Close Snapshot - Data Minimum

| Field | Value |
| --- | --- |
| Kelompok | Field minimum |
| Identity | cash_session_id, branch, counter, cashier, opened_at, closed_at, business_date. |
| Physical | opening_float, expected_cash, actual_cash, variance, count_method, denomination<br>detail optional. |
| Cash In | sales cash, AR collection, deposit topup, supplier refund, additions/transfers,<br>reversals. |
| Cash Out | change, sales return refund, AP payment, deposit withdraw, purchases/expenses,<br>transfers, reversals. |

<!-- Source PDF page 7 -->

| Field | Value |
| --- | --- |
| Kelompok | Field minimum |
| Non-Cash | transfer/QRIS, card, giro, deposit usage, credit/piutang, customer point, other<br>channels. |
| Transaction Metrics | invoice count, item sold count, return count, cancelled count, cash movement<br>count. |
| Control | recount count, exception flags, approval ids, close actor, device/session, report<br>hash/version. |

## 23. Multi-Cashier, Counter, dan Shift

- Setiap cash movement harus menunjuk cash_session_id, bukan hanya branch atau user.

- Cashier berpindah counter harus menutup/handover session atau membuat transfer resmi; tidak memindahkan expected cash secara implisit.

- Counter yang sama dapat memiliki shift berbeda sepanjang session tidak overlap sesuai policy.

- Owner/Finance report dapat mengagregasi branch-day, tetapi reconciliation tetap drill-down sampai individual session.

- Jika satu drawer dipakai bersama, desain membutuhkan shared-drawer policy dan actor logging per movement; default rekomendasi adalah one accountable cashier per session.

## 24. Cash Transfer / Handover

| Scenario | Dokumen | Control |
| --- | --- | --- |
| Cashier -> Safe | cash_transfer OUT from drawer, IN to safe register | Dual acknowledgement / receiver. |
| Cashier A -> Cashier B | paired transfer between sessions | Both sessions OPEN; sender/receiver confirmation. |
| Opening float from Safe | transfer OUT safe -> opening/transfer IN drawer | Link to cash_session opening. |
| Bank Deposit | cash transfer to bank deposit workflow | Deposit slip/reference; not treated as expense. |
| Unverified handover | PENDING transfer | Tidak dianggap selesai sampai receiver acknowledges. |

## 25. Reopen / Reprocess / Correction

- CLOSED session bersifat locked. Koreksi tidak dilakukan dengan edit langsung.

- User mengajukan REOPEN_REQUEST dengan reason, target issue, evidence, dan approver yang diperlukan.

- Reopen hanya untuk correction/reversal source yang sah; transaksi bisnis tetap diperbaiki di modul asal terlebih dahulu.

- Setelah source correction, system mem-post reversal/new movement ke reopened session atau dedicated correction session sesuai cut-off accounting policy.

- Setiap reopen menyimpan original close snapshot, corrected snapshot, delta, requester, approver, timestamp, dan reason.

- Jika periode accounting sudah locked, gunakan correction session pada current period dengan reference ke session lama; jangan backdate sembarangan.

## 26. Atomic Posting dan Idempotency

| Source Event | Atomic requirement |
| --- | --- |
| POS cash payment | Payment success + cash movement + sales finalization harus konsisten; retry tidak<br>boleh menggandakan movement. |
| AR collection cash | AR allocation + payment receipt + cash movement harus satu unit bisnis yang<br>dapat direconcile. |
| Sales return cash refund | Return settlement + refund payment + cash out linked to same return_id. |
| Deposit top-up/withdraw | Deposit ledger + cash movement harus commit bersama. |
| Purchase/AP cash payment | Payment/AP allocation + cash out linked ke supplier document. |
| Reversal | Original movement reference + opposite movement + source reversal state wajib<br>konsisten. |

## 27. Concurrency dan Cutoff

- Saat session masuk CLOSING, system harus mencegah source module mem-post movement baru ke session tanpa explicit policy.

- Transaksi yang sudah started sebelum cutoff tetapi belum finalized harus diselesaikan atau dipindah ke next session; tidak boleh silent late- posting.

<!-- Source PDF page 8 -->

- Posting menggunakan idempotency key berbasis source event agar network retry tidak menggandakan cash.

- Expected cash direbuild dari movement sampai cutoff timestamp/sequence, bukan query berdasarkan created_at yang mudah berubah.

- Close process harus menggunakan database transaction/locking yang mencegah race antara final payment dan closing.

## 28. Integrasi Antar Modul

| Modul | Integrasi ke Daily Cash |
| --- | --- |
| Sales/POS | Cash sale, tender, change, void/cancel, transaction count. |
| Payment & Piutang | AR collection, payment channel, split payment, settlement status. |
| Return | Cash refund, deposit refund, non-cash refund reference. |
| Purchasing | Cash purchase, AP payment, supplier cash refund. |
| Deposit | Top-up, usage, withdrawal, refund. |
| Delivery/COD | COD cash collection masuk setelah custody/handover rule terpenuhi. |
| Inventory | Tidak mengubah cash langsung; source purchase/return tetap reference. |
| Reporting | Branch/session summaries, variance, audit, exports. |
| Master/Admin | Branch, counter, cashier, payment method, reason code, threshold, permission. |

## 29. COD / Driver Cash Handover

Untuk delivery COD, uang yang diterima driver tidak boleh langsung dianggap berada di drawer kasir. Gunakan custody state terpisah: COLLECTED_BY_DRIVER -> HANDED_OVER -> RECEIVED_BY_CASHIER/FINANCE. Daily Cash hanya bertambah ketika handover diterima ke cash session yang valid, sehingga uang dalam perjalanan dapat direkonsiliasi terpisah.

| State | Meaning | Cash drawer impact |
| --- | --- | --- |
| EXPECTED_COD | Delivery perlu collect cash. | Tidak |
| COLLECTED_BY_DRIVER | Driver menerima uang dari customer. | Tidak |
| HANDOVER_PENDING | Driver menyerahkan/akan menyerahkan. | Tidak |
| RECEIVED_IN_CASH_SESSION | Kasir/finance acknowledge. | Ya - cash in |
| DISPUTED | Nominal/handover mismatch. | Tidak sampai resolved |

## 30. Data Objects Kandidat

| Object | Fungsi | Relasi kunci |
| --- | --- | --- |
| cash_sessions | Header sesi kas dan lifecycle. | branch, counter, cashier, business_date |
| cash_movements | Ledger cash in/out immutable. | cash_session, source document, payment |
| cash_counts | Actual count/recount snapshot. | cash_session, denominations |
| cash_close_snapshots | Expected/actual/variance and payment channel<br>snapshot. | cash_session, approvals |
| cash_transfers | Drawer/safe/cashier handover. | source_session, destination_session/register |
| cash_adjustments | Approved exception metadata. | cash_movement, reason, approval |
| cash_approvals | Approval history for<br>opening/variance/reopen/adjustment. | cash_session/cash_movement |
| payment_reconciliation | Non-cash per channel/settlement references. | payments, bank/EDC batch |
| cash_audit_events | Immutable event trail. | actor, object, before/after ref |

## 31. Event / Integration Contract Kandidat

| Event | Producer | Consumer / Effect |
| --- | --- | --- |
| cash.session.opened | Daily Cash | POS, Reporting, Audit |
| payment.cash.posted | Payment/POS | Daily Cash movement ledger |

<!-- Source PDF page 9 -->

| Event | Producer | Consumer / Effect |
| --- | --- | --- |
| ar.collection.cash.posted | Payment & Piutang | Daily Cash + Reporting |
| return.refund.cash.posted | Return/Payment | Daily Cash |
| purchase.payment.cash.posted | Purchasing/Payment | Daily Cash |
| deposit.cash.changed | Deposit | Daily Cash |
| cash.transfer.completed | Daily Cash | Source & destination register |
| cash.variance.detected | Daily Cash | Supervisor/Owner notification |
| cash.session.closed | Daily Cash | Reporting/Finance/Audit |
| cash.session.reopened | Daily Cash | Audit/Finance alert |

## 32. Audit Trail dan Security

- Log OPEN, movement posting, adjustment, reversal, count, recount, submit close, approval, reject, close, reopen, dan export report.

- Jangan izinkan DELETE movement finansial; gunakan reversal dengan immutable reference.

- Role-based access plus branch/counter scope wajib; owner cross-branch, cashier branch/counter scoped.

- Nominal, reason, approval, dan source reference harus masuk audit payload; hindari menyimpan data sensitif yang tidak perlu.

- Export/PDF memiliki report generated_at, session id, close status, dan version untuk memastikan file dapat ditelusuri.

## 33. Reporting dan Dashboard

| Report / KPI | Isi minimum | Drill-down |
| --- | --- | --- |
| Daily Cash Summary | Opening, cash in, cash out, expected, actual, variance,<br>status. | Branch -> counter -> cashier -> session |
| Cash In Detail | Movement type, source, amount, user, time. | Source transaction |
| Cash Out Detail | Refund, payment, expense, transfer, reversal. | Source/approval |
| Payment Method Summary | Cash, transfer, card, giro, deposit, piutang, point. | Transactions/payment refs |
| Variance Report | Short/over, tolerance, reason, approval, repeated<br>patterns. | Session/count history |
| Manual Adjustment Report | All manual/additional movements and approvals. | Movement/audit |
| Reopen Report | Closed session reopened/corrected and delta. | Old vs corrected snapshot |
| COD Custody | Collected, pending handover, received, disputed. | Delivery/driver/session |
| Cashier Performance Control | Session count, variance frequency/amount, close<br>timeliness. | Cashier/period |

## 34. Error Handling dan Exception Scenarios

| Field | Value |
| --- | --- |
| Scenario | Expected behavior |
| Tidak ada active cash session | Block cash posting; arahkan user buka kas atau pilih session valid. |
| Duplicate payment retry | Idempotency key mengembalikan existing movement; tidak membuat double cash. |
| Source transaction reversed | Post linked reversal; jangan delete original cash movement. |
| Closing dengan pending payment | Block atau mark exception sesuai severity; default P0 block critical. |
| Variance besar | Require recount + approval; cash session belum CLOSED. |
| Wrong opening float | Jika masih DRAFT edit; jika OPEN gunakan approved adjustment/reopen policy. |
| Network offline saat payment | Transaction tetap PENDING/queue; closing dilarang sampai sync resolved. |
| Cash drawer berpindah user | Require formal transfer/handover or close/open new session. |
| Late transaction after close | Tidak back-post diam-diam; route to current session/correction workflow. |
| Printer/PDF gagal | Closing tetap valid; report dapat regenerate dari close snapshot. |

<!-- Source PDF page 10 -->

## 35. Role Capability Matrix

| Action | Cashier | Supervisor | Finance | Owner |
| --- | --- | --- | --- | --- |
| Open own cash session | Y | Y | Optional | Optional |
| Post source-generated movement | Via source flow | Y | Y | - |
| Manual cash adjustment | Request | Approve/limited | Approve | Approve high-value |
| Count / recount | Y | Request/verify | View | View |
| Submit close | Y | Y | View | View |
| Approve variance | N | Threshold | Finance scope | High-value |
| Reopen request | Request | Approve limited | Approve | Approve |
| Cross-branch view | N | Own branch | Finance scope | Y |
| Edit/delete posted movement | N | N | N | N |
| Export report | Own session | Own branch | Y | Y |

## 36. Acceptance Checkpoint - Workflow Level

- Satu cash movement hanya dapat memengaruhi satu cash session dan memiliki unique idempotency/source reference.

- Expected cash dapat direbuild 100% dari opening + posted movement tanpa menggunakan manual total summary.

- Non-cash payment tidak mengubah physical expected cash tetapi tetap muncul dalam session reconciliation.

- CLOSED session tidak menerima posting baru tanpa controlled reopen/correction.

- Variance tidak pernah ditutup dengan balancing movement otomatis.

- Reversal mempertahankan original movement dan menghasilkan opposite linked movement.

- Report summary dapat drill-down sampai source transaction dan approval.

- Multi-cashier/counter tidak mencampur movement antar session.

- COD cash hanya masuk drawer setelah handover diterima.

- Retry/network error tidak menghasilkan duplicate cash movement.

## 37. Dependency

| Dependency | Mengapa diperlukan |
| --- | --- |
| Sales/POS | Tender, cash sale, change, void/cancel source. |
| Payment & Piutang | Payment method, split payment, AR collection, settlement. |
| Return | Cash refund dan refund reversal. |
| Purchasing/AP | Cash purchase/payment dan supplier refund. |
| Deposit | Top-up/withdraw/use ledger. |
| Delivery | COD custody/handover. |
| Master Data | Branch, counter, cashier, payment method, reason, threshold. |
| Audit/Approval Engine | Variance, adjustment, reopen control. |
| Reporting | Operational and owner reconciliation outputs. |

## 38. Open Decisions untuk Tahap Business Rules

| Decision | Pilihan yang perlu dikunci | Rekomendasi awal |
| --- | --- | --- |
| Opening float standard | Fixed / user input / branch-counter default. | Default per counter; deviation requires reason. |
| Cash transaction without open session | Block / allow temporary holding. | Block cash; non-cash policy evaluated separately. |
| Change model | Gross cash-in + change-out / net cash. | Gross for auditability. |
| Variance tolerance | Amount / % / both. | Amount threshold per branch/counter, with escalation. |
| Denomination count | Required / optional. | Required at closing for production rollout if<br>operationally feasible. |
| Shared drawer | Allow / prohibit. | Prohibit by default; one accountable cashier per<br>session. |
| Reopen window | Same day / N days / accounting period. | Same day supervisor; later Finance/Owner approval. |

<!-- Source PDF page 11 -->

| Decision | Pilihan yang perlu dikunci | Rekomendasi awal |
| --- | --- | --- |
| Manual adjustment limit | Role/amount threshold. | Low threshold and mandatory reason/evidence. |
| COD handover timing | Per delivery / batch / end shift. | Support batch but retain per-delivery references. |
| Bank/EDC settlement | Shift-based / settlement-date based. | Operational shift summary + separate settlement<br>reconciliation. |
| Late posting after close | Backpost / current correction session. | Current correction unless accounting period still open<br>and approved. |
| Cash transfer to safe | Mandatory at close / optional. | Configurable by branch, paired transfer with<br>acknowledgement. |

## 39. Rekomendasi Lock untuk Tahap Berikutnya

- Lock Daily Cash sebagai sub-ledger shift/counter, bukan tabel rekap yang dapat diedit.

- Lock source-generated cash movement dan idempotency sebagai P0.

- Lock expected-vs-actual plus variance approval sebelum Database/API design.

- Lock one-session accountability default dan cash transfer/handover model.

- Business Rules berikutnya harus menetapkan tolerance, threshold, opening policy, denomination, manual adjustment, reopen, dan COD handover.

### Status dokumen

Workflow Daily Cash v0.1 siap direview dan digunakan sebagai input tahap Business Rules. Field database, endpoint API, dan acceptance criteria detail belum dianggap final sampai keputusan open rules di atas dikunci.
