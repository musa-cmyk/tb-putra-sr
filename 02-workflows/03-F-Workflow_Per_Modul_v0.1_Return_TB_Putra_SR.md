# Workflow per Modul v0.1 - Return

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-F-Workflow_Per_Modul_v0.1_Return_TB_Putra_SR.pdf`
- Source pages: 13
- Source SHA256: `1FB39DC5EF36C7056416C693CB9ACC99134354A6C25E03C049C1E3D41EF6AF8B`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Nilai |
| --- | --- |
| Versi | v0.1 |
| Modul | Return - Sales Return & Purchase Return |
| Status | Draft for Review |
| Sumber desain | RootScripts + Toqoo + Unified Workflow Blueprint |
| Owner proses | Operations / Store Supervisor / Finance / Warehouse |
| Tahap proyek | Workflow per Modul -> Business Rules |

Keputusan arsitektur utama Return Request, penerimaan fisik barang, inventory disposition, dan financial settlement harus saling terhubung tetapi tidak disamakan. Membuat Return tidak otomatis menambah stok available dan tidak otomatis mengeluarkan refund. Semua perubahan stok dan uang harus berasal dari dokumen return yang sama, memiliki link ke transaksi sumber, serta audit trail yang dapat direkonsiliasi.

- Menyatukan proses retur dari RootScripts dan Toqoo menjadi workflow yang konsisten untuk retur penjualan maupun retur pembelian.

- Menjamin kuantitas, nilai retur, kondisi barang, pergerakan stok, refund/credit note, piutang/utang, dan kas tidak dapat berubah sendiri- sendiri tanpa referensi dokumen.

- Mempertahankan traceability ke Sales/Invoice, Delivery, Purchase/Receipt, customer/supplier, cabang, warehouse, user, dan metode settlement.

- Mendukung partial return, multi-item return, damaged return, replacement/exchange, return-to-warehouse dari delivery gagal, dan purchase return ke supplier.

- Menjadi dasar tahap Business Rules untuk window retur, approval threshold, no-receipt return, refund priority, condition disposition, restocking fee, dan exception policy.

| Sumber | Kekuatan yang dipertahankan | Peningkatan pada sistem baru |
| --- | --- | --- |
| RootScripts | Menu Retur terpisah, aktivitas retur, integrasi<br>branch/store, dokumen/print, dan pola reprocess. | Retur tidak berdiri sendiri; seluruh event<br>stok/keuangan ditautkan ke satu Return ID dan<br>source transaction line. |
| Toqoo | Return dari Riwayat Transaksi, form qty return<br>per item, kondisi barang, nilai retur, metode<br>refund, Sales Return dan Purchase Return<br>terpisah. | Validasi eligibility, approval, inventory<br>disposition, AR/AP impact, refund orchestration,<br>state machine, dan audit diperjelas. |
| Sistem Baru | Mengambil UX Toqoo yang lebih modern dan<br>kontrol operasional RootScripts. | Return menjadi canonical workflow lintas Sales,<br>Inventory, Payment, Delivery, Purchasing, Daily<br>Cash, Reporting. |

| Role | Tanggung jawab utama | Batasan kontrol |
| --- | --- | --- |
| Kasir | Memulai sales return dari invoice/receipt; input<br>qty, reason, customer; menerima barang counter<br>return bila diizinkan. | Tidak boleh override nilai refund, condition, atau<br>approval limit di luar kewenangan. |
| Sales | Verifikasi konteks customer/project, alasan retur,<br>replacement/exchange, dan komersial bila<br>diperlukan. | Tidak mem-post stok atau refund secara langsung. |

<!-- Source PDF page 2 -->

| Warehouse | Menerima fisik, menghitung qty, inspeksi kondisi,<br>menentukan bucket awal, dan memproses return-<br>to-stock/quarantine. | Tidak mengubah nilai refund/credit note. |
| --- | --- | --- |
| Supervisor/Manager | Approve exception: lewat window, no-receipt,<br>high-value, damaged disputed, refund non-<br>standard, manual price/discount. | Approval sendiri tidak boleh mem-post cash<br>keluar tanpa Finance/Cashier action. |
| Finance/Cashier Lead | Eksekusi refund, credit note, offset piutang,<br>deposit credit, dan rekonsiliasi kas/bank. | Tidak mengubah qty/kondisi fisik tanpa<br>adjustment workflow. |
| Purchasing | Membuat/menyetujui purchase return ke supplier<br>dan menindaklanjuti supplier credit/replacement. | Tidak mengurangi stok hanya dengan membuat<br>request. |
| Admin/Auditor | Konfigurasi reason/condition codes, akses<br>laporan, audit, dan reconciliation. | Tidak boleh menghapus posted return atau ledger<br>movement. |

## 4. Capability Scope Return

| Capability | Priority | Catatan desain |
| --- | --- | --- |
| Sales Return from Invoice/POS | P0 | Source invoice/transaction line wajib untuk<br>normal flow. |
| Partial / Multi-item Return | P0 | Qty eligible dihitung per line setelah return<br>sebelumnya. |
| Condition & Disposition | P0 | SELLABLE / DAMAGED / QUARANTINE<br>minimum. |
| Refund / Credit Note / AR Offset | P0 | Settlement dilakukan Payment & Piutang. |
| Purchase Return to Supplier | P0 | Source receipt/PO/supplier invoice bila tersedia. |
| Return-to-Warehouse from Delivery | P0 | Terhubung ke failed delivery/RTW; bukan<br>duplikasi sales return. |
| Print Return Receipt / Return Note | P1 | Thermal/A5/A4 sesuai kebutuhan toko. |
| Exchange / Replacement | P1 | Return lama + transaksi pengganti baru; tidak edit<br>invoice lama. |
| No-receipt / Manual Return Exception | P1 | Wajib approval dan evidence/reason. |
| Customer Pickup Return | P2 | Jika toko mengambil barang retur dari lokasi<br>customer. |
| Supplier RMA / Claim | P2 | Claim, replacement, credit memo, dan tracking<br>supplier. |

<!-- Source PDF page 3 -->

## 5. Return Taxonomy dan Canonical Document Model

| Return Type | Source utama | Tujuan |
| --- | --- | --- |
| SALES_RETURN | Sales Invoice / POS Transaction | Barang kembali dari customer; menghasilkan<br>inventory receipt/disposition dan settlement<br>customer. |
| DELIVERY_RTW | Delivery Order / Delivery Attempt | Barang tidak terkirim kembali ke gudang;<br>biasanya bukan refund otomatis. |
| PURCHASE_RETURN | Goods Receipt / Purchase / Supplier Invoice | Barang dikembalikan ke supplier; menghasilkan<br>inventory issue dan supplier credit/replacement. |
| ADJUSTMENT_RETURN_EXCEPTION | Approved exception | Kasus legacy/no-receipt yang tetap harus<br>memiliki dokumen, approval, dan audit. |

| Dokumen / Object | Fungsi | Relasi kunci |
| --- | --- | --- |
| return_header | Identitas Return ID, type, branch,<br>customer/supplier, source document, status, totals. | sales_invoice / delivery / purchase_receipt |
| return_line | SKU, source line, sold/received qty, eligible qty,<br>return qty, reason, pricing snapshot. | product, unit, warehouse |
| return_receipt | Penerimaan fisik barang customer/RTW. | return_line, warehouse, receiver |
| return_inspection | Condition, evidence, accepted/rejected qty,<br>disposition recommendation. | return_receipt |
| return_disposition | Keputusan<br>SELLABLE/DAMAGED/QUARANTINE/REJE<br>CT/RETURN_TO_VENDOR. | inventory movement |
| return_settlement | Refund/credit note/AR offset/deposit/replacement<br>settlement. | payment/refund/customer ledger |
| purchase_return_shipment | Pengeluaran dan pengiriman barang ke supplier. | inventory issue, supplier, purchase |
| return_approval | Approval threshold/exception history. | user/role/reason |
| return_audit_event | Immutable operational audit stream. | all return objects |

## 6. Eligibility dan Guardrails Dasar

- Normal sales return harus memilih transaksi sumber dan line sumber; sistem menghitung eligible_qty = sold_qty - valid_returned_qty - nonreturnable_qty.

- Return qty tidak boleh melebihi eligible qty, termasuk ketika dua user memproses invoice yang sama secara paralel.

- Harga refund menggunakan pricing snapshot transaksi sumber setelah diskon/credit yang relevan, bukan harga jual hari ini.

- Return window, kategori non-returnable, minimum evidence, dan threshold approval belum dikunci di v0.1; semuanya menjadi Business Rules.

- Invoice CANCELLED/VOIDED tidak dapat dibuat return normal; gunakan reversal/correction flow sesuai source state.

- Barang yang belum pernah delivered/picked-up tidak diproses sebagai customer return; gunakan cancellation/fulfillment correction.

- Purchase return tidak boleh melebihi qty yang benar-benar diterima dikurangi purchase return terdahulu.

## 7. Main Workflow - Sales Return End-to-End

| Step | Stage | Aktivitas / System Effect |
| --- | --- | --- |
| 01 | Initiate | User membuka invoice/transaction -> Return;<br>system memuat eligible lines dan snapshot<br>komersial. |
| 02 | Input | Pilih item, qty, reason, customer, return channel,<br>dan kondisi awal bila diketahui. |
| 03 | Validate | Cek source status, return window, qty, prior<br>return, payment/AR state, dan approval trigger. |
| 04 | Approval | Jika exception/high value/damaged dispute -><br>APPROVAL_REQUIRED; selain itu lanjut<br>approved. |

<!-- Source PDF page 4 -->

| 05 | Physical Receipt | Barang diterima di counter/warehouse atau<br>melalui RTW. Receipt qty dicatat aktual. |
| --- | --- | --- |
| 06 | Inspection | Warehouse menentukan accepted/rejected qty,<br>condition, evidence, dan disposition. |
| 07 | Inventory Posting | Accepted goods diposting ke bucket yang tepat;<br>sellable baru available setelah disposition valid. |
| 08 | Valuation | System finalisasi return value dari accepted qty +<br>pricing snapshot + approved adjustments. |
| 09 | Settlement | Refund / AR offset / deposit credit / replacement<br>handoff dieksekusi oleh Payment. |
| 10 | Close | Return COMPLETED jika inventory dan<br>financial/settlement obligations selesai atau<br>intentionally N/A. |

## 8. State Machine - Sales Return

| Status | Makna | Transisi umum |
| --- | --- | --- |
| DRAFT | Return belum diajukan. | SUBMITTED / CANCELLED |
| SUBMITTED | Data minimum lengkap dan menunggu validasi. | APPROVAL_REQUIRED / APPROVED /<br>REJECTED |
| APPROVAL_REQUIRED | Butuh approval exception/threshold. | APPROVED / REJECTED / CANCELLED |
| APPROVED | Return diizinkan; barang boleh diterima. | WAITING_GOODS / RECEIVING /<br>CANCELLED |
| WAITING_GOODS | Menunggu barang fisik dari customer/driver. | RECEIVING / CANCELLED |
| RECEIVING | Penerimaan fisik sedang berlangsung. | INSPECTION / PARTIAL_RECEIVED |
| PARTIAL_RECEIVED | Sebagian qty diterima. | RECEIVING / INSPECTION /<br>CLOSE_PARTIAL |
| INSPECTION | Qty/kondisi sedang diverifikasi. | ACCEPTED / REJECTED_ITEM /<br>DISPOSITION_PENDING |
| DISPOSITION_PENDING | Menunggu keputusan bucket stok. | SETTLEMENT_PENDING |
| SETTLEMENT_PENDING | Nilai return final; menunggu refund/credit/offset. | COMPLETED / SETTLEMENT_EXCEPTION |
| COMPLETED | Return selesai dan ter-reconcile. | REVERSED hanya via controlled correction |
| REJECTED | Return/line ditolak. | Tidak ada posting finansial/stok kecuali return of<br>rejected goods to customer. |
| CANCELLED | Return dibatalkan sebelum irreversible posting. | Tidak dapat diedit menjadi aktif kembali tanpa<br>new/reprocess flow. |
| REVERSED | Posting terdahulu dibalik melalui dokumen<br>koreksi. | Closed historical state. |

<!-- Source PDF page 5 -->

## 9. Sales Return Request - Field Minimum

| Field | Rule v0.1 |
| --- | --- |
| Return ID | Auto-generated, immutable, branch-aware. |
| Source Invoice/Transaction | Wajib untuk normal return. |
| Customer | Diambil dari source; CASH customer tetap dapat diretur. |
| Return Date | System date; backdate controlled. |
| Return Channel | COUNTER / WAREHOUSE / DELIVERY_RTW / PICKUP_RETURN. |
| Reason Code | Wajib per line atau header sesuai taxonomy. |
| SKU / Source Line | Immutable reference. |
| Sold Qty / Eligible Qty | Read-only calculated. |
| Return Qty | >0 dan <= eligible qty. |
| Unit | Snapshot source + conversion reference. |
| Original Price/Discount | Read-only snapshot. |
| Condition Initial | Optional sebelum inspeksi; final di inspection. |
| Evidence | Opsional/wajib sesuai Business Rules. |
| Note | User note + internal note terpisah jika diperlukan. |

## 10. Reason Code dan Condition Code

| Group | Contoh code | Treatment |
| --- | --- | --- |
| Customer/Commercial | WRONG_ITEM, OVERBUY,<br>PROJECT_CANCELLED | Refund eligibility sesuai policy; tidak otomatis<br>menentukan stok condition. |
| Product Quality | DEFECTIVE, BROKEN, LEAKING, EXPIRED | Inspection wajib; default quarantine/damaged<br>sampai diverifikasi. |
| Fulfillment | WRONG_QTY, DELIVERY_DAMAGE,<br>DELIVERY_REFUSED | Link ke Delivery/warehouse accountability bila<br>relevan. |
| System/Correction | DUPLICATE_BILLING,<br>WRONG_PRICE_APPROVED | Dapat menghasilkan financial correction tanpa<br>physical return jika Business Rule mengizinkan. |

| Condition | Makna | Inventory default |
| --- | --- | --- |
| SELLABLE | Layak jual dan kemasan/kondisi memenuhi<br>standard. | Masuk available setelah inspection/disposition<br>POSTED. |
| DAMAGED | Rusak/tidak layak jual normal. | Masuk damaged/non-sellable bucket. |
| QUARANTINE | Butuh inspeksi lanjutan/vendor claim. | Tidak available untuk POS. |
| REJECTED | Barang tidak diterima sebagai return. | Tidak ada stock-in; harus dikembalikan ke<br>customer/driver. |
| RETURN_TO_VENDOR | Barang akan diklaim/dikembalikan supplier. | Tetap non-sellable sampai Purchase Return<br>dispatch. |

<!-- Source PDF page 6 -->

## 11. Inventory Impact - Sales Return

Rule inti inventory Membuat atau menyetujui Return tidak menambah on-hand. Stock-in hanya terjadi ketika barang fisik diterima dan return receipt diposting. Barang SELLABLE tidak menjadi available sebelum inspection/disposition selesai. Barang DAMAGED/QUARANTINE tidak boleh muncul sebagai stok jual.

| Event | On Hand | Available | Audit reference |
| --- | --- | --- | --- |
| Return Request Created | Tidak berubah | Tidak berubah | Return ID |
| Physical Receipt Posted | Bertambah ke receiving/condition<br>bucket sesuai model | Belum tentu bertambah | Return Receipt + Line |
| Disposition SELLABLE Posted | Tetap | Bertambah sesuai accepted qty | Disposition movement |
| Disposition<br>DAMAGED/QUARANTINE | Tetap pada bucket non-sellable | Tidak bertambah | Condition movement |
| Rejected Item | Tidak berubah | Tidak berubah | Inspection rejection |
| Return Reversal | Movement lawan sesuai original<br>posting | Dihitung ulang | Reversal document |

## 12. Valuation dan Nilai Retur

- Base return value berasal dari net line value transaksi sumber, termasuk line discount dan invoice-level allocation yang disimpan sebagai snapshot.

- Refund tidak boleh dihitung dari current selling price atau current minimum price.

- Jika hanya sebagian qty dikembalikan, value dialokasikan secara proporsional dengan rounding rule yang konsisten dan dapat direkonsiliasi ke invoice.

- Restocking fee, deduction, atau manual adjustment hanya boleh melalui rule/approval eksplisit; tidak boleh disamarkan sebagai perubahan harga source.

- Tax/VAT treatment, jika digunakan, mengikuti original tax document dan Business Rules fiskal yang dikunci kemudian.

- Total refund/credit tidak boleh melebihi eligible return value setelah memperhitungkan return terdahulu, promo/bonus, dan settlement yang sudah diberikan.

## 13. Financial Settlement, Piutang, Deposit, dan Refund

| Kondisi invoice | Settlement default | Catatan |
| --- | --- | --- |
| Lunas Tunai | Refund tunai / original method / deposit sesuai<br>policy. | Cash refund masuk Daily Cash sebagai cash-out. |
| Lunas Transfer/Bank | Refund bank atau deposit; cash hanya dengan<br>approval jika berbeda dari original method. | Butuh bank clearing/reference. |
| Belum Lunas / Piutang | Credit note/return value mengurangi outstanding<br>lebih dulu. | Cash refund hanya jika return value > outstanding<br>atau rule mengizinkan. |
| Split Payment | Settlement dialokasikan terhadap outstanding per<br>method/ledger. | Tidak perlu memaksa refund persis per method<br>bila policy berbeda, tetapi audit wajib. |
| Deposit Customer | Refund dapat menambah deposit bila<br>dipilih/diizinkan. | Customer ledger harus menunjukkan source<br>Return ID. |
| Exchange/Replacement | Return menghasilkan credit yang diaplikasikan ke<br>transaksi pengganti. | Transaksi pengganti tetap invoice baru. |

Separation of concerns Modul Return menentukan eligible quantity, accepted quantity, return value, dan settlement instruction. Modul Payment & Piutang mengeksekusi refund/AR offset/deposit serta posting kas/bank. Refund yang POSTED tidak boleh diedit; koreksi memakai reversal linked ke Return ID.

<!-- Source PDF page 7 -->

## 14. Exchange / Replacement Workflow

- Exchange tidak dilakukan dengan mengubah item pada invoice lama.

- Return lama diproses sampai accepted/value confirmed, kemudian sistem membuat reference credit yang dapat dipakai pada transaksi Sales/POS baru.

- Jika harga replacement lebih tinggi, customer membayar selisih; jika lebih rendah, selisih mengikuti refund/deposit policy.

- Inventory barang replacement mengikuti workflow Sales/POS biasa; inventory barang return mengikuti Return workflow.

- Link return_id <-> replacement_sales_id wajib disimpan untuk audit dan customer service.

## 15. Return dari Delivery / Failed Delivery

| Skenario | Workflow | Financial effect |
| --- | --- | --- |
| Customer menolak sebelum POD | Delivery -> RTW verification. | Tidak otomatis refund; invoice/payment state<br>dievaluasi setelah RTW. |
| Barang rusak saat delivery | Delivery exception -> Return/claim jika<br>ownership sudah dianggap delivered; atau RTW<br>jika belum. | Refund/credit sesuai acceptance dan liability rule. |
| Partial delivery + partial refusal | Delivered qty tetap fulfillment; refused qty RTW. | Hanya refused/eligible qty masuk return<br>settlement bila sudah billed. |
| COD tidak tertagih dan barang kembali | RTW stock verification + payment reconciliation. | Tidak ada refund karena payment belum diterima;<br>receivable/COD state dikoreksi. |

- Driver tidak boleh membuat cash refund dari screen Delivery.

- RTW VERIFIED wajib memiliki inventory movement dan condition bucket yang valid sebelum stok dianggap kembali.

- Jika barang sudah memiliki POD delivered lalu kemudian customer mengajukan retur, gunakan SALES_RETURN biasa, bukan RTW.

## 16. No-Receipt / Manual Return Exception

- Default sistem: no-receipt return diblok untuk menjaga valuation dan fraud control.

- Jika bisnis membutuhkan pengecualian, wajib customer identification minimum, SKU, evidence, reason, estimated source period, supervisor approval, dan manual valuation rule yang jelas.

- No-receipt return harus memiliki flag EXCEPTION dan terpisah dalam reporting/audit.

- Refund cash dari no-receipt return sebaiknya memiliki threshold lebih ketat daripada deposit/store credit.

- Exception tidak boleh digunakan untuk memperbaiki stock discrepancy; stock adjustment memiliki workflow sendiri.

## 17. Purchase Return - Tujuan dan Trigger

- Purchase Return digunakan untuk mengembalikan barang yang sebelumnya diterima dari supplier karena defect, wrong item, over- delivery, commercial agreement, atau vendor claim.

- Source normal adalah Goods Receipt line; PO dan supplier invoice menjadi reference tambahan bila tersedia.

- Qty eligible = received qty - prior purchase return dispatched/accepted, disesuaikan dengan unit conversion snapshot.

- Request Purchase Return tidak mengurangi stok. Stock-out terjadi saat barang benar-benar DISPATCH ke supplier atau handover yang setara.

- Supplier credit/replacement dan physical stock movement adalah dua state terpisah yang harus direkonsiliasi.

## 18. Main Workflow - Purchase Return

| Step | Stage | Aktivitas / System Effect |
| --- | --- | --- |
| 01 | Initiate | Purchasing/Warehouse memilih receipt/supplier<br>dan item eligible. |
| 02 | Validate | Qty, condition, supplier, cost snapshot,<br>outstanding AP/credit, dan approval trigger dicek. |
| 03 | Approval | High-value/manual/no-receipt purchase return<br>membutuhkan approval. |
| 04 | Pick & Hold | Barang dipindah ke return-to-vendor/quarantine<br>location; belum stock-out eksternal. |
| 05 | Dispatch | Barang diserahkan/dikirim supplier; inventory<br>issue PURCHASE_RETURN diposting atomik. |
| 06 | Supplier Ack | Supplier menerima/menolak/partial acknowledge;<br>evidence disimpan. |

<!-- Source PDF page 8 -->

| 07 | Settlement | Credit memo, AP offset, refund supplier, atau<br>replacement ditautkan. |
| --- | --- | --- |
| 08 | Close | Completed saat stock dan supplier<br>settlement/replacement sudah resolved. |

## 19. State Machine - Purchase Return

| Status | Makna | Transisi umum |
| --- | --- | --- |
| DRAFT | Request belum diajukan. | SUBMITTED / CANCELLED |
| SUBMITTED | Menunggu validasi/approval. | APPROVAL_REQUIRED / APPROVED /<br>REJECTED |
| APPROVED | Barang boleh dipersiapkan. | PICKING / CANCELLED |
| PICKING | Barang disiapkan untuk supplier. | READY_TO_DISPATCH / PARTIAL_READY |
| READY_TO_DISPATCH | Handover siap. | DISPATCHED |
| DISPATCHED | Stock-out telah diposting; barang custody<br>supplier/courier. | SUPPLIER_RECEIVED / DISPUTED |
| SUPPLIER_RECEIVED | Supplier mengakui barang. | CREDIT_PENDING /<br>REPLACEMENT_PENDING / COMPLETED |
| CREDIT_PENDING | Menunggu credit memo/refund/AP offset. | COMPLETED / DISPUTED |
| REPLACEMENT_PENDING | Menunggu barang pengganti. | COMPLETED / DISPUTED |
| DISPUTED | Selisih qty/value/condition dengan supplier. | RESOLVED / CREDIT_PENDING /<br>REPLACEMENT_PENDING |
| COMPLETED | Fisik dan settlement resolved. | REVERSED hanya via correction |
| CANCELLED | Dibatalkan sebelum dispatch irreversible. | Closed |
| REVERSED | Posting dispatch/settlement dibalik terkontrol. | Closed historical state |

<!-- Source PDF page 9 -->

## 20. Purchase Return - Inventory dan AP Impact

| Event | Inventory | Accounts Payable / Supplier Ledger |
| --- | --- | --- |
| Request/Approval | Tidak berubah. | Tidak berubah. |
| Move to RTV Hold | Location/bucket internal berubah; total on-hand<br>tetap. | Tidak berubah. |
| Dispatch to Supplier | Stock-out PURCHASE_RETURN. | Tidak otomatis mengurangi AP jika supplier<br>belum issue credit. |
| Supplier Credit Memo Posted | Tidak berubah. | Mengurangi AP / menciptakan supplier credit<br>sesuai reference. |
| Supplier Refund | Tidak berubah. | Bank/cash-in + settlement supplier. |
| Replacement Received | Goods Receipt baru/replacement receipt. | Value treatment sesuai Business Rules dan<br>supplier document. |

## 21. Approval Matrix - Draft Recommendation

| Trigger | Default approver | Reason |
| --- | --- | --- |
| Return normal, within policy, low value | Auto/operational role sesuai limit | Kecepatan counter operation. |
| Nilai tinggi | Supervisor/Manager | Fraud dan margin control. |
| No-receipt / source tidak ditemukan | Manager | Valuation dan fraud risk tinggi. |
| Lewat return window | Manager | Policy exception. |
| Refund method berbeda dari original | Finance/Supervisor | Cash leakage risk. |
| Manual deduction/restocking fee | Supervisor | Customer dispute dan pricing integrity. |
| Damaged liability disputed | Supervisor/Warehouse lead | Condition evidence. |
| Purchase return high value / no source receipt | Purchasing Manager/Owner | Supplier/AP control. |
| Reversal setelah posting | Manager + role pemilik ledger | Irreversible financial/inventory impact. |

## 22. Segregation of Duties (SoD)

- User yang membuat return bernilai tinggi tidak seharusnya menjadi satu-satunya approver dan executor refund.

- Warehouse menentukan kondisi fisik; Finance menentukan settlement finansial; keduanya tersambung lewat Return ID.

- Purchasing dapat membuat purchase return, tetapi stock-out dispatch harus diposting user warehouse/authorized operator.

- Admin tidak dapat mengubah posted ledger row; hanya konfigurasi master/reason/role dan controlled correction.

- Owner/Manager memiliki visibility lintas cabang tanpa berarti seluruh action operasional menjadi unrestricted.

## 23. Cancellation, Reopen, Reprocess, Reversal

| Action | Kapan boleh | Rule |
| --- | --- | --- |
| Cancel | Sebelum irreversible stock/financial posting. | Status -> CANCELLED; reason mandatory. |
| Reopen | Sebaiknya tidak digunakan untuk posted return. | Untuk draft/approval exception saja; history tetap. |
| Reprocess | Retry langkah gagal (print, settlement, sync) tanpa<br>clone transaction. | Gunakan idempotency key dan attempt log. |
| Reversal | Setelah stock/refund/AP posting salah. | Membuat correction document + opposite ledger<br>movements; tidak delete original. |

## 24. Atomic Posting dan Data Consistency

- Sales return receipt posting harus atomik: validate return version + accepted qty + inventory movement + update received_qty. Gagal satu

- > rollback.

- Disposition posting harus atomik: validate current condition bucket + movement + update disposition status.

<!-- Source PDF page 10 -->

- Purchase return dispatch harus atomik: validate picked qty + stock availability in RTV hold + inventory issue + custody/handover + status update.

- Financial settlement yang berada di service berbeda memakai outbox/event + reconciliation state; Return tidak boleh menganggap refund berhasil hanya karena request dikirim.

- Setiap ledger movement menyimpan return_id, return_line_id, source_document_id, idempotency_key, branch_id, warehouse_id, actor, timestamp.

## 25. Concurrency dan Idempotency

- Optimistic locking/version diperlukan pada return header/line agar dua user tidak mengembalikan qty yang sama melebihi eligible qty.

- POST receipt, disposition, refund request, purchase-return dispatch, dan reversal harus idempotent.

- Duplicate scan/submit dari device atau retry jaringan tidak boleh menghasilkan stock-in/refund/stock-out ganda.

- Eligibility harus dihitung ulang saat final posting, bukan hanya saat halaman pertama dibuka.

- Sistem harus menunjukkan conflict message yang bisa ditindaklanjuti, bukan silently overwrite.

## 26. Data Objects Kandidat untuk Tahap Lock Database

| Object | Field penting (ringkas) | Catatan |
| --- | --- | --- |
| returns | id, code, type, branch_id, source_type/id,<br>party_id, status, return_date, totals, version | Header canonical. |
| return_lines | return_id, source_line_id, sku_id, unit_id,<br>eligible_qty, requested_qty, accepted_qty,<br>rejected_qty, net_unit_value | Line traceability. |
| return_reasons | code, group, description, active, approval_flag | Master. |
| return_receipts | return_id, warehouse_id, received_by,<br>received_at, channel, reference | Physical receipt. |
| return_inspections | line_id, condition_code, accepted/rejected,<br>evidence, inspected_by | Quality control. |
| return_dispositions | line_id, disposition_code, qty,<br>warehouse/location, posted_at | Inventory decision. |
| return_settlements | return_id, type, amount, status, payment_ref,<br>ledger_ref | Refund/credit/offset handoff. |
| purchase_return_shipments | return_id, supplier_id, dispatch_at, courier,<br>tracking, ack_status | RTV custody. |
| return_approvals | return_id, rule_code, approver, decision, reason,<br>timestamp | Approval audit. |
| return_events | return_id, event_type, payload_hash/ref, actor,<br>timestamp | Immutable audit/integration stream. |

## 27. Integration Events

| Event | Producer | Consumer utama |
| --- | --- | --- |
| ReturnSubmitted | Return | Approval, Notification |
| ReturnApproved | Return/Approval | Warehouse, Payment |
| ReturnGoodsReceived | Return | Inventory, Reporting |
| ReturnDispositionPosted | Return/Inventory | POS Stock, Reporting |
| ReturnValueFinalized | Return | Payment & Piutang |
| ReturnSettlementRequested | Return | Payment |
| ReturnSettlementPosted | Payment | Return, Daily Cash, Reporting |
| ReturnCompleted | Return | Sales, Customer Ledger, Reporting |
| PurchaseReturnDispatched | Return/Purchasing | Inventory, Supplier/AP |
| SupplierCreditPosted | Purchasing/Finance | Return, AP, Reporting |
| ReturnReversed | Return | Inventory, Payment, Reporting, Audit |

<!-- Source PDF page 11 -->

## 28. Numbering, Documents, dan Printing

- Return Code harus unik dan branch-aware, contoh konseptual: RET-SR1-202609-000123; pola final dikunci Business Rules/Database.

- Sales Return Receipt minimal: return code, source invoice, date, customer, item, qty, value, reason, settlement/refund reference, cashier/approver.

- Purchase Return Note minimal: return code, supplier, source receipt/PO, item, qty, cost/value reference, courier/handover, receiver/acknowledgement.

- Template cetak dapat mendukung thermal 80mm, A5, A4 sesuai kebutuhan; data historis harus berasal dari snapshot dokumen, bukan current master.

- Reprint counter, user, timestamp, dan optional reason disimpan untuk dokumen sensitif.

## 29. Exception dan Error Handling

| Exception | System behavior |
| --- | --- |
| Source invoice tidak ditemukan | Block normal return; arahkan ke exception/no-receipt flow dengan approval. |
| Eligible qty = 0 | Block line; tampilkan prior returns/void/cancel reason. |
| Inventory receipt sukses, refund gagal | Return tetap SETTLEMENT_PENDING; jangan rollback stok fisik yang<br>sudah diterima. |
| Refund sukses, event acknowledgement gagal | Idempotent reconciliation; jangan refund ulang. |
| Condition disagreement | Masuk QUARANTINE/DISPUTED; settlement sesuai policy, bukan silently<br>available. |
| Purchase return dispatched, supplier menolak | Status DISPUTED; custody/stock tidak otomatis dipulihkan sampai barang<br>benar-benar kembali. |
| Network timeout saat POST | Client retry dengan idempotency key; status dapat diperiksa ulang. |
| User kehilangan akses branch | Block posting; draft historis tetap terlihat sesuai permission/audit. |

## 30. Audit Trail dan Security

- Audit minimum: create, submit, approval, qty edit, reason change, inspection, disposition, refund instruction, settlement, dispatch to supplier, cancellation, reversal, reprint.

- Log menyimpan before/after untuk field sensitif, actor, role, branch, device/session, timestamp, reason/approval reference.

- Posted return, stock movement, refund, credit note, dan AP offset tidak boleh hard-delete.

- Attachment/evidence mengikuti access control dan retention policy; jangan expose dokumen customer ke role yang tidak perlu.

- Branch scope dan role capability harus diterapkan di backend/API, bukan hanya menyembunyikan tombol UI.

<!-- Source PDF page 12 -->

## 31. Reporting dan Reconciliation

| Field | Value |
| --- | --- |
| Report/KPI | Tujuan |
| Sales Return by Period/Branch | Nilai dan qty retur per cabang/periode. |
| Return Rate by SKU/Category/Brand | Deteksi kualitas produk atau masalah operasional. |
| Return Reason Analysis | Top reason, delivery damage, wrong item, defective. |
| Refund Reconciliation | Return value vs refund/AR offset/deposit/credit outstanding. |
| Inventory Return Reconciliation | Accepted qty vs inventory movement/disposition. |
| Pending Settlement | Return sudah diterima tapi refund/credit belum selesai. |
| Pending Inspection/Quarantine | Barang fisik ada tetapi belum available/disposition. |
| Purchase Return & Supplier Credit | Stock-out ke supplier vs supplier credit/replacement. |
| Exception/No-Receipt Returns | Fraud/control monitoring. |
| Return Aging | Umur return dari submit sampai completed. |

## 32. Role Capability Matrix

| Capability | Kasir | Sales | Warehouse | Supervisor | Finance | Purchasing |
| --- | --- | --- | --- | --- | --- | --- |
| Create Sales Return | Y | Y | - | Y | - | - |
| Approve Exception | - | - | - | Y | Conditional | Conditional |
| Receive Returned<br>Goods | Conditional | - | Y | Y | - | - |
| Inspect / Disposition | - | - | Y | Y | - | - |
| Execute Refund | Conditional | - | - | Override | Y | - |
| AR Offset / Deposit<br>Credit | - | - | - | View | Y | - |
| Create Purchase<br>Return | - | - | Y request | Y | - | Y |
| Dispatch Supplier<br>Return | - | - | Y | Y | - | Y view |
| Post Supplier Credit | - | - | - | View | Y/AP | Y request |
| Reverse Posted<br>Return | - | - | - | Approve | Execute financial | Execute operational<br>with approval |

## 33. Acceptance Checkpoint - Workflow v0.1

- Sales return selalu traceable ke invoice/transaction line untuk normal flow.

- Return qty tidak dapat melebihi eligible qty meskipun ada concurrent user/retry.

- Barang return tidak langsung menjadi available hanya karena return dibuat atau disetujui.

- Condition SELLABLE/DAMAGED/QUARANTINE menghasilkan inventory treatment yang berbeda.

- Return value menggunakan snapshot transaksi sumber dan return sebelumnya diperhitungkan.

- Refund/AR offset/deposit settlement terpisah dari inventory receipt tetapi terikat Return ID yang sama.

- Purchase return tidak mengurangi stok sebelum dispatch/handover ke supplier.

- Cancellation/reversal tidak menghapus histori; semua correction memiliki opposite posting/reference.

- RTW Delivery dan customer Sales Return tidak tercampur sehingga ownership/financial impact tetap jelas.

- Role/approval/audit controls dapat menjelaskan siapa membuat, menyetujui, menerima barang, mem-post stok, dan mem-post uang.

<!-- Source PDF page 13 -->

## 34. Dependency Antar Modul

| Modul | Dependency Return |
| --- | --- |
| Sales/POS | Source transaction, pricing snapshot, fulfillment status, replacement<br>transaction. |
| Payment & Piutang | Refund, credit note, AR offset, deposit, reversal, customer ledger. |
| Inventory | Receipt, condition bucket, disposition, purchase return stock-out. |
| Delivery | RTW, failed delivery, delivery damage, POD/custody. |
| Purchasing | Supplier, goods receipt, supplier invoice/AP, purchase return, replacement. |
| Daily Cash | Cash refund/cash-in from supplier and cashier reconciliation. |
| Reporting | Return KPIs, reconciliation, exception monitoring. |
| Master Data/Admin | Reason codes, condition codes, return policy, roles, approval threshold. |

## 35. Open Decisions untuk Business Rules

| ID | Open Decision |
| --- | --- |
| BR-RET-01 | Berapa hari return window per kategori/customer type? |
| BR-RET-02 | Kategori/item apa yang non-returnable atau butuh condition khusus? |
| BR-RET-03 | Threshold nilai/qty untuk auto-approval vs supervisor approval? |
| BR-RET-04 | Apakah no-receipt return diizinkan? Jika ya, settlement apa yang boleh? |
| BR-RET-05 | Urutan settlement untuk invoice piutang: AR offset dulu atau refund? |
| BR-RET-06 | Apakah refund wajib kembali ke metode pembayaran asal? Exception apa<br>yang boleh? |
| BR-RET-07 | Apakah restocking fee/deduction digunakan, dan kapan? |
| BR-RET-08 | Standard SELLABLE/DAMAGED/QUARANTINE per kategori dan<br>evidence minimum? |
| BR-RET-09 | Kapan delivery refusal menjadi RTW saja vs Sales Return? |
| BR-RET-10 | SLA inspection, refund, supplier credit, dan aging escalation? |
| BR-RET-11 | Treatment pajak/faktur pada return/credit note? |
| BR-RET-12 | Purchase return: stock-out pada handover internal courier atau supplier<br>acknowledgement? Rekomendasi v0.1: dispatch/handover keluar gudang. |
| BR-RET-13 | Policy exchange/replacement dan penggunaan credit return ke invoice baru? |
| BR-RET-14 | Format nomor Return dan retention/reprint policy dokumen? |

## 36. Exit Criteria dan Next Step

- Stakeholder menyetujui taxonomy Sales Return, Delivery RTW, dan Purchase Return.

- State machine, inventory timing, settlement handoff, roles, approval boundaries, dan exception flow diterima.

- Open Decisions BR-RET-01 s.d. BR-RET-14 dipindahkan ke dokumen Business Rules dan tidak dianggap final pada workflow v0.1.

- Tidak ada implementasi database/API yang dikunci sebelum Business Rules terkait Return diselesaikan.

- Setelah dokumen Return disetujui, roadmap workflow berikutnya: Daily Cash -> Reporting -> Master Data/Admin.

Status dokumen Draft for Review. Dokumen ini mengunci bentuk workflow dan batas tanggung jawab antar modul, tetapi belum mengunci seluruh angka threshold/policy. Keputusan numerik dan exception final masuk tahap Business Rules.
