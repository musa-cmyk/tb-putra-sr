# Workflow per Modul v0.1 - Purchasing

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-D-Workflow_Per_Modul_v0.1_Purchasing_TB_Putra_SR.pdf`
- Source pages: 12
- Source SHA256: `1784F3BE0AFA3C50320BF9D66B72AC7C5CC02037BDE7CD827273AE022D07BCD6`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Workflow per Modul v0.1 - Purchasing |
| --- | --- |
| Sistem | TB. Putra SR Unified Retail & Distribution System |
| Tahap | Workflow per Modul |
| Dependency utama | Inventory, Supplier, Branch & Warehouse, Daily Cash, Return,<br>Reporting, Audit, Approval |
| Sumber requirement | Feature Matrix Detail v0.1 + workflow Inventory + Transfer +<br>Payment & Piutang + observasi RootScripts & Toqoo |
| Output berikutnya | Business Rules -> Lock Database -> Lock API -> Wireframe -><br>Acceptance Criteria |

### Keputusan arsitektur utama

Purchasing menggunakan satu lifecycle end-to-end dari kebutuhan pembelian sampai PO ditutup. Purchase Order, penerimaan barang, invoice supplier, pembayaran/utang supplier, dan retur pembelian harus saling terhubung melalui referensi dokumen yang jelas. Stok hanya bertambah ketika Goods Receipt diposting; pembuatan PO atau invoice supplier tidak boleh langsung mengubah stok. Penerimaan tanpa PO dipertahankan hanya sebagai exception terkontrol dan wajib memiliki alasan, otorisasi, serta audit trail.

- Menyatukan proses pembelian yang saat ini tersebar antara order, receipt, receipt non-order, supplier/partner, stok, kas, dan retur menjadi satu workflow yang dapat ditelusuri.

- Memastikan jumlah yang dipesan, diterima, ditagihkan, dibayar, dan dikembalikan selalu dapat direkonsiliasi per PO, supplier, cabang, warehouse, dan SKU.

- Mendukung pembelian tunai maupun tempo, penerimaan parsial, backorder, price variance, quantity discrepancy, retur ke supplier, dan pembatalan terkontrol.

- Menjaga integritas Inventory Ledger: PO tidak mengubah stok; Goods Receipt yang valid menjadi satu-satunya pemicu stock-in dari purchasing.

- Menjadi dasar Business Rules untuk threshold approval, toleransi selisih harga/jumlah, non-PO receipt, invoice matching, termin supplier, dan aturan close/reopen.

| Capability | Nilai yang dipertahankan | Perbaikan pada sistem baru |
| --- | --- | --- |
| Pesanan / Order Barang | RootScripts sudah memisahkan order sebelum<br>receipt. | Dinaikkan menjadi PO formal dengan status,<br>approval, supplier, branch/warehouse, qty<br>ordered/received/invoiced. |
| Penerimaan Barang | Konsep receipt sudah familiar di gudang. | Receipt menjadi dokumen posting stok yang<br>referensinya wajib ke PO, kecuali controlled<br>non-PO receipt. |
| Penerimaan - N.Order | Berguna untuk kondisi barang datang tanpa<br>order formal. | Tidak dihapus, tetapi dijadikan exception:<br>reason code + approver + audit + limit hak<br>akses. |
| Partner / Supplier | Master rekanan sudah tersedia. | Disatukan sebagai Supplier Master dengan<br>payment term, tax, contact, bank, status, dan<br>purchase history. |
| Retur Pembelian / Pembayaran Utang | Terlihat sebagai komponen kas operasional di<br>sistem baru. | Dihubungkan ke PO/GR/Invoice agar pengaruh<br>stok, payable, dan cash sinkron. |

<!-- Source PDF page 2 -->

## 3. Aktor, Role, dan Tanggung Jawab

| Role | Tugas utama | Batasan / kontrol |
| --- | --- | --- |
| Owner / Super Admin | Melihat seluruh purchasing, menyetujui<br>exception/nominal tinggi, override terkontrol,<br>memantau hutang & supplier. | Tidak seharusnya mengedit transaksi posted<br>secara langsung; gunakan approval/reversal. |
| Purchasing / Admin Pembelian | Membuat PR/PO, memilih supplier, negosiasi<br>harga, follow-up backorder, input invoice<br>supplier. | Tidak boleh menerima barang sendiri jika<br>segregation of duty diaktifkan. |
| Kepala Toko / Branch Manager | Approve pembelian cabang sesuai limit;<br>memastikan kebutuhan pembelian valid. | Hanya scope cabang yang diotorisasi. |
| Warehouse / Gudang | Menerima fisik, menghitung qty, catat<br>kerusakan, buat Goods Receipt, dokumentasi<br>discrepancy. | Tidak boleh mengubah harga PO atau<br>menyetujui own discrepancy di atas limit. |
| Finance / Kasir Keuangan | Verifikasi invoice, jadwalkan pembayaran<br>supplier, posting pembayaran/utang,<br>rekonsiliasi. | Tidak mengubah qty receipt atau stok. |
| Auditor / Viewer | Read-only untuk PO, GR, invoice, payable,<br>approval, retur, dan audit log. | Tidak memiliki aksi mutasi. |

### Prinsip segregation of duty

Minimal untuk transaksi bernilai besar atau exception: pembuat PO, penerima barang, dan approver tidak boleh seluruhnya orang yang sama. Detail threshold dikunci pada tahap Business Rules.

## 4. Capability Scope Purchasing

| Kelompok | Capability final | Prioritas |
| --- | --- | --- |
| Demand | Reorder suggestion, manual request, low-stock<br>trigger, branch requirement | P0/P1 |
| Order | Draft PO, supplier selection, multi-SKU, unit<br>conversion, expected date, tax/discount/fees | P0 |
| Approval | Approval by amount, price exception, supplier<br>exception, non-PO receipt | P0/P1 |
| Receiving | Full/partial receipt, discrepancy, damage,<br>over/short receipt, warehouse receiving | P0 |
| Invoice | Supplier invoice entry, PO/GR matching, due<br>date, payable creation | P0 |
| Payment | Cash/direct payment, supplier payable<br>settlement, partial payment | P0/P1 |
| Return | Purchase return linked to receipt/invoice; stock<br>and payable adjustment | P0 |
| Control | Audit trail, reopen/reprocess, cancellation,<br>document print/export, reports | P0 |

<!-- Source PDF page 3 -->

## 5. Canonical Document Model

| Dokumen | Fungsi | Dampak finansial/stok |
| --- | --- | --- |
| Purchase Request (PR) - opsional | Merekam kebutuhan sebelum PO; dapat berasal<br>dari min-stock atau permintaan cabang. | Tidak mengubah stok/utang. |
| Purchase Order (PO) | Komitmen pembelian ke supplier: SKU, qty,<br>unit, harga, diskon, pajak, expected date. | Tidak mengubah stok/utang. |
| Goods Receipt (GR) | Bukti barang benar-benar diterima di<br>warehouse. | Menaikkan stok setelah POSTED. |
| Supplier Invoice | Tagihan supplier atas barang/biaya yang<br>diterima. | Membentuk payable jika valid. |
| Supplier Payment | Pelunasan/angsuran invoice supplier. | Mengurangi cash/bank/deposit dan payable. |
| Purchase Return | Barang dikembalikan ke supplier. | Mengurangi stok dan menyesuaikan<br>payable/refund. |
| Debit/Credit Adjustment | Penyesuaian nilai tagihan karena retur,<br>discount, selisih, atau koreksi formal. | Menyesuaikan payable tanpa memanipulasi<br>transaksi lama. |

### Source of truth

Untuk kuantitas fisik, source of truth adalah Inventory Ledger yang dipicu oleh Goods Receipt dan Purchase Return. Untuk kewajiban supplier, source of truth adalah supplier invoice/payable ledger. PO hanya menjadi dokumen komitmen dan kontrol.

## 6. Trigger Pembelian

- Reorder otomatis saat available stock <= reorder point atau proyeksi stock-out masuk horizon tertentu.

- Permintaan manual dari branch/warehouse karena kebutuhan proyek, permintaan pelanggan besar, atau kebutuhan seasonal.

- Kebutuhan replenishment pusat berdasarkan penjualan, lead time supplier, dan min/max stock.

- PO pengganti akibat supplier gagal kirim, barang reject, atau backorder melewati SLA.

- Pembelian darurat/direct purchase, tetapi tetap membuat dokumen purchase minimal agar receipt, cost, dan audit dapat dilacak.

<!-- Source PDF page 4 -->

## 7. Main Workflow - End-to-End

| # | Stage | Output |
| --- | --- | --- |
| 1 | Demand / Request | Sistem atau user menghasilkan kebutuhan<br>pembelian. |
| 2 | PO Draft | Purchasing memilih supplier, warehouse<br>tujuan, item, qty, unit, harga, expected date. |
| 3 | Validation | Cek supplier aktif, duplicate PO, unit<br>conversion, min price/cost anomaly,<br>budget/limit jika ada. |
| 4 | Approval | Jika rule memerlukan, PO masuk approval. Jika<br>tidak, langsung Approved. |
| 5 | Order Sent | PO dikirim/ditandai sent ke supplier dan<br>menunggu konfirmasi. |
| 6 | Receiving | Gudang mencatat full/partial receipt dan<br>discrepancy. |
| 7 | Inventory Posting | GR posted menambah stock ledger di<br>warehouse tujuan. |
| 8 | Invoice Matching | Finance cocokkan invoice supplier dengan PO<br>+ receipt. |
| 9 | Payable / Payment | Buat utang supplier atau bayar langsung sesuai<br>metode/termin. |
| 10 | Close | PO ditutup ketika qty/open obligation selesai<br>atau di-close dengan reason. |

## 8. Workflow PO Draft dan Approval

## 8.1 Field minimum PO

| Area | Field minimum |
| --- | --- |
| Header | PO number, branch, warehouse tujuan, supplier, order date, expected<br>date, currency, payment term, buyer/purchasing. |
| Item | SKU, description snapshot, unit order, conversion, ordered qty, unit<br>price, discount, tax, subtotal, expected qty. |
| Commercial | Shipping/other fees, tax mode, total before/after tax, note, supplier<br>quotation reference. |
| Control | Created by, approval status, approved by/time, version/revision, source<br>request/reorder reference. |

## 8.2 Approval decision

| Kondisi | Default decision v0.1 | Catatan Business Rules |
| --- | --- | --- |
| Nilai PO normal di bawah limit | Auto-approve / branch manager sesuai policy | Threshold belum dikunci. |
| Nilai PO di atas limit | Owner/authorized approver | Dapat bertingkat. |
| Harga > referensi / last cost + tolerance | Approval wajib | Tolerance belum dikunci. |
| Supplier baru/inaktif/blocked | Tidak boleh lanjut tanpa override | Supplier risk check. |
| Non-PO receipt | Approval wajib sebelum posting atau maksimal<br>segera setelah receipt darurat | Wajib reason code. |
| Over-receipt di atas tolerance | Approval sebelum GR posted | Tidak boleh diam-diam menaikkan PO qty. |

<!-- Source PDF page 5 -->

## 8.3 PO status state machine

| Status | Makna | Aksi yang diizinkan |
| --- | --- | --- |
| DRAFT | Masih dapat diedit penuh. | Edit, delete draft, submit. |
| PENDING_APPROVAL | Menunggu otorisasi. | Approve/reject/request revision. |
| APPROVED | Sudah sah untuk dipesan. | Send to supplier, revise via controlled version. |
| SENT | PO sudah dikirim ke supplier. | Confirm, receive, cancel remaining with<br>reason. |
| PARTIALLY_RECEIVED | Sebagian qty sudah diterima. | Receive remaining, backorder, close remaining. |
| FULLY_RECEIVED | Seluruh qty net sudah diterima. | Invoice match, return, close. |
| CLOSED | Siklus selesai. | Read-only; adjustment via linked document. |
| CANCELLED | PO dibatalkan. | Read-only; no future receipt except reopen<br>authorization. |

## 9. Supplier Selection dan Price Control

- Supplier dipilih dari Supplier Master aktif dan tersedia untuk branch/company yang bersangkutan.

- Sistem menampilkan last purchase price, average recent cost, lead time, payment term, dan histori ketepatan supply sebagai referensi.

- Harga PO dapat berbeda dari harga historis, tetapi price variance di luar tolerance harus ditandai dan bisa memicu approval.

- Harga pada PO disimpan sebagai snapshot; perubahan master supplier/product tidak boleh mengubah PO historis.

- Opsional P1: perbandingan quotation multi-supplier dan preferred supplier per kategori/SKU.

| Control | Tujuan | Failure yang dicegah |
| --- | --- | --- |
| Duplicate supplier invoice number | Invoice number unik per supplier. | Tagihan dibayar dua kali. |
| PO duplicate detection | Bandingkan supplier + item + period +<br>reference. | PO ganda karena user klik/simpan berulang. |
| Price variance flag | Bandingkan PO price vs last/standard cost. | Kenaikan harga tidak terdeteksi. |
| Inactive/blocked supplier | Block transaksi baru. | Belanja ke supplier bermasalah. |
| Payment term snapshot | Simpan termin saat PO/invoice. | Due date berubah karena master diubah. |

## 10. Goods Receipt (GR)

### Rule utama receiving

Barang dianggap masuk stok hanya setelah GR diposting. Draft GR, scan awal, atau invoice supplier tidak boleh menaikkan on- hand.

| Step | Proses | Validasi |
| --- | --- | --- |
| 1. Select PO | Gudang memilih PO yang masih open. | Supplier, destination branch/warehouse, status<br>PO. |
| 2. Count physical | Input qty received per item/unit. | Tidak negatif; conversion valid. |
| 3. Inspect | Tandai good/damaged/reject/short/over. | Reason & evidence untuk discrepancy. |
| 4. Confirm document | Input surat jalan supplier, received date/time,<br>receiver. | Document number duplicate check. |
| 5. Review discrepancy | Sistem hitung ordered vs prior received vs<br>current vs remaining. | Over receipt & damaged tolerance. |
| 6. Post GR | Posting secara atomic. | Inventory ledger + PO received qty + audit log. |

<!-- Source PDF page 6 -->

## 11. Partial Receipt, Backorder, Over/Short Receipt

| Kasus | Perilaku sistem | Status/impact |
| --- | --- | --- |
| Partial receipt | Terima qty aktual; sisa tetap open. | PO -> PARTIALLY_RECEIVED. |
| Short shipment | Sisa dapat tetap backorder atau di-close dengan<br>reason. | Tidak ada stock-in untuk qty yang tidak datang. |
| Over receipt within tolerance | Boleh diterima jika policy mengizinkan. | PO remaining disesuaikan atau flagged. |
| Over receipt above tolerance | Block POST atau minta approval. | Tidak boleh silent overstock. |
| Damaged but accepted | Pisahkan ke condition/warehouse quarantine<br>bila didukung. | Tidak langsung available untuk sale. |
| Rejected at dock | Tidak masuk stock; catat reject qty. | Dapat memicu supplier replacement. |
| Wrong item | Jangan substitusi SKU tanpa action eksplisit. | Reject atau amend PO. |

## 12. Penerimaan Tanpa PO (Non-Order Receipt)

### Dipertahankan sebagai exception, bukan jalur normal

Fitur RootScripts "Penerimaan - N.Order" berguna secara operasional, tetapi pada sistem baru harus dikunci: supplier wajib, reason code wajib, attachment/reference wajib jika tersedia, approval sesuai threshold, dan sistem otomatis membuat purchase document minimal untuk rekonsiliasi.

- Use case yang diizinkan: barang darurat, replacement supplier, barang titipan yang diputuskan dibeli, atau migrasi operasional yang telah disetujui.

- User gudang tidak boleh menggunakan non-PO receipt untuk menghindari approval PO biasa.

- Setelah diposting, non-PO receipt harus memiliki jalur ke supplier invoice dan payable seperti pembelian normal.

- Laporan exception wajib dapat difilter berdasarkan cabang, user, supplier, reason, nilai, dan approver.

## 13. Supplier Invoice dan Matching

## 13.1 Prinsip 3-way matching

| Sumber | Yang dibandingkan | Tujuan |
| --- | --- | --- |
| Purchase Order | Qty, unit price, discount, tax, supplier. | Apa yang disepakati. |
| Goods Receipt | Qty benar-benar diterima dan accepted. | Apa yang masuk stok. |
| Supplier Invoice | Qty/value yang ditagihkan supplier. | Apa yang harus dibayar. |

### Rule matching

Invoice tidak boleh otomatis membentuk payable untuk kuantitas yang belum diterima, kecuali policy prepayment/deposit supplier secara eksplisit mengizinkan. Tolerance value/qty akan dikunci pada Business Rules.

| Field | Value |
| --- | --- |
| Kondisi | Decision v0.1 |
| Invoice = PO = GR | Auto-match; siap posting payable. |
| Invoice qty > GR qty | Hold / exception; butuh receipt tambahan atau adjustment. |
| Invoice price > PO price | Variance flag; approval sesuai tolerance. |
| Invoice price < PO price | Boleh match; simpan favorable variance. |
| Tax/fee berbeda | Flag dan review finance. |
| Invoice supplier duplicate | Block keras. |
| Invoice hanya sebagian PO | Boleh partial invoice; open balance tetap berjalan. |

<!-- Source PDF page 7 -->

## 13.2 Supplier Invoice status

| Status | Makna | Aksi yang diizinkan |
| --- | --- | --- |
| DRAFT | Invoice sedang diinput. | Edit, validate. |
| MISMATCH | Ada selisih di luar tolerance. | Resolve, approve variance, reject. |
| MATCHED | PO/GR/invoice konsisten. | Post invoice. |
| POSTED | Payable sudah terbentuk. | Pay, credit note, return adjustment. |
| PARTIALLY_PAID | Sebagian dibayar. | Pay remaining. |
| PAID | Lunas. | Read-only. |
| VOID | Dibatalkan dengan reversal. | Read-only. |

## 14. Utang Supplier dan Pembayaran

- Supplier invoice POSTED membentuk payable dengan due date dari payment term snapshot.

- Pembelian tunai/direct payment dapat mem-post supplier invoice dan pembayaran dalam satu orchestration, tetapi tetap menghasilkan dua ledger event: payable creation dan payment settlement.

- Pembayaran boleh full atau partial. Outstanding dihitung dari invoice - payments - credit adjustments.

- Metode pembayaran minimal: cash, bank transfer, giro/cek bila digunakan, dan offset supplier deposit bila nanti diaktifkan.

- Setiap payment harus menyimpan bank/cash account, reference, date, user, approval bila perlu, dan allocation ke invoice.

| Status Payable | Rumus / arti | Aksi |
| --- | --- | --- |
| OPEN | Outstanding = invoice net amount. | Schedule/pay. |
| PARTIALLY_PAID | 0 < outstanding < invoice net amount. | Pay remaining. |
| PAID | Outstanding = 0. | Close. |
| OVERDUE | Due date lewat dan outstanding > 0. | Escalate/report. |
| ON_HOLD | Dispute/mismatch/claim supplier. | Resolve hold. |
| CANCELLED/REVERSED | Invoice dibatalkan secara formal. | No normal payment. |

### Integrasi Daily Cash

Pembayaran supplier tunai/transfer yang diposting harus muncul pada Daily Cash/Finance sesuai account yang digunakan. Tidak boleh ada input manual kedua hanya untuk membuat kas keluar.

## 15. Purchase Return / Retur ke Supplier

| Tahap | Aksi | Impact |
| --- | --- | --- |
| Initiate | Pilih source GR/invoice dan item yang diretur. | Tidak ada impact sampai posted. |
| Reason & condition | Rusak, salah barang, kualitas, excess, claim. | Audit & reporting. |
| Approval | Jika value/qty di atas threshold. | Controlled. |
| Dispatch to supplier | Barang keluar fisik dari warehouse. | Stock decrease pada posting return/shipment<br>sesuai design final. |
| Supplier settlement | Credit note, replacement, cash refund, atau<br>offset invoice. | Payable/receivable supplier disesuaikan. |
| Close return | Semua qty/value terselesaikan. | Status closed. |

<!-- Source PDF page 8 -->

### No destructive edit

Retur tidak boleh mengurangi angka pada GR historis atau mengedit invoice lama. Retur selalu menjadi linked document yang membentuk movement dan adjustment baru.

## 16. Cancellation, Reopen, Reprocess, Reversal

| Dokumen | Boleh dibatalkan kapan? | Setelah posted |
| --- | --- | --- |
| PO | Selama belum ada receipt/invoice, atau cancel<br>remaining qty. | Tidak delete; cancel remaining dengan reason. |
| GR | Draft dapat dibatalkan. | Jika salah, gunakan reversal GR dengan<br>otorisasi dan inventory counter-movement. |
| Supplier Invoice | Draft/mismatch dapat dibatalkan. | Posted harus void/reversal/credit note. |
| Payment | Sebelum posted dapat cancel. | Posted harus reversal, bukan edit nominal. |
| Purchase Return | Draft dapat cancel. | Posted harus reversal/return adjustment. |

## 17. Atomic Posting dan Data Consistency

### Atomicity

Posting GR, invoice, payment, dan return harus all-or-nothing. Jika satu komponen gagal, seluruh perubahan terkait transaksi tersebut harus rollback; tidak boleh ada stok berubah tanpa document state yang valid atau payable tercipta tanpa invoice POSTED.

| Field | Value |
| --- | --- |
| Posting | Wajib terjadi dalam satu transaction boundary |
| GR POSTED | Lock relevant stock rows -> validate PO remaining -> create inventory<br>movement -> update stock balance -> update PO received qty -><br>audit/event. |
| Invoice POSTED | Validate duplicate/matching -> create invoice ledger -> create/update<br>payable -> update PO invoiced qty -> audit/event. |
| Supplier Payment POSTED | Validate outstanding/account -> create payment -> allocate invoice -><br>update payable status -> post cash/bank ledger -> audit/event. |
| Purchase Return POSTED | Validate returnable qty -> stock-out movement -> return document -><br>payable/credit adjustment -> audit/event. |

## 18. Concurrency dan Idempotency

- Dua user tidak boleh menerima qty yang sama secara bersamaan hingga total received melebihi open qty tanpa mekanisme over-receipt approval.

- POST endpoint harus idempotent menggunakan request key / document version untuk mencegah double-click atau retry jaringan menghasilkan double stock/payable.

- Saat posting GR, row inventory dan PO item relevan harus di-lock/checked version.

- Supplier invoice number uniqueness enforced per supplier, bukan hanya validasi UI.

- Payment allocation harus lock outstanding invoice agar tidak double-settle oleh dua user.

## 19. Data Objects Kandidat

| Entity | Field/relasi inti kandidat | Catatan |
| --- | --- | --- |
| purchase_requests | request_no, branch_id, warehouse_id, requested_by,<br>status, source_type | Opsional jika PR diaktifkan. |
| purchase_orders | po_no, supplier_id, branch_id, warehouse_id,<br>order_date, expected_date, term, totals, status,<br>approval_version | Header PO. |

<!-- Source PDF page 9 -->

| Entity | Field/relasi inti kandidat | Catatan |
| --- | --- | --- |
| purchase_order_items | po_id, product_id, sku_id, unit_id, conversion,<br>ordered_qty, received_qty, invoiced_qty, price,<br>discount, tax | Snapshot transaction. |
| goods_receipts | gr_no, po_id nullable, supplier_id, warehouse_id,<br>delivery_ref, received_at, status, posted_at | po_id nullable hanya untuk approved non-PO. |
| goods_receipt_items | gr_id, po_item_id nullable, sku_id, received_qty,<br>accepted_qty, rejected_qty, damaged_qty, unit,<br>condition | Receipt detail. |
| supplier_invoices | invoice_no, supplier_id, po_id, invoice_date,<br>due_date, gross/net/tax, match_status, status | Unique per supplier. |
| supplier_invoice_items | invoice_id, po_item_id/gr_item_id, sku_id, qty,<br>unit_price, tax, amount | Matching trace. |
| supplier_payables | supplier_invoice_id, outstanding, status, due_date | Ledger/projection. |
| supplier_payments | payment_no, supplier_id, payment_date, method,<br>account_id, amount, reference, status | Settlement. |
| supplier_payment_allocations | payment_id, invoice_id, amount | Supports partial/multi-invoice. |
| purchase_returns | return_no, supplier_id, source_gr_id, status,<br>settlement_type | Linked return. |
| purchase_return_items | return_id, source_gr_item_id, sku_id, qty, reason,<br>condition, amount | Detail. |
| purchase_approvals | entity_type/id, rule_code, approver_id, action, reason,<br>timestamp | Generic approval. |
| supplier_price_history | supplier_id, sku_id, effective_date, price,<br>source_po_id | Analytics/reorder aid. |

## 20. Integration Events / API Contract Direction

| Event | Producer | Consumer utama |
| --- | --- | --- |
| purchase.order.approved | Purchasing | Notification, Reporting, Supplier integration<br>future |
| purchase.order.sent | Purchasing | Reporting, SLA monitor |
| purchase.receipt.posted | Purchasing/Receiving | Inventory, Reporting, Audit |
| inventory.stock.increased | Inventory | Sales/POS availability, Dashboard, Reorder<br>engine |
| purchase.receipt.discrepancy | Receiving | Approval, Notification, Supplier performance |
| supplier.invoice.posted | Purchasing/Finance | Payable, Reporting, Daily Cash projection |
| supplier.payable.created | Finance | Aging, Dashboard |
| supplier.payment.posted | Finance | Daily Cash/Bank ledger, Payable, Reporting |
| purchase.return.posted | Purchasing/Return | Inventory, Payable, Supplier claim |
| purchase.closed | Purchasing | Reporting, KPI |

### API design note

Endpoint final belum dikunci pada tahap workflow. Namun semua operasi POST/APPROVE/RECEIVE/PAY/RETURN harus dirancang sebagai command yang eksplisit, bukan update bebas terhadap record transaction.

<!-- Source PDF page 10 -->

## 21. Document Numbering & Print

| Dokumen | Contoh pola kandidat | Output |
| --- | --- | --- |
| PO | PO/{BR}/{YYYYMM}/{SEQ} | Purchase Order supplier. |
| GR | GR/{BR}/{YYYYMM}/{SEQ} | Goods Receipt / bukti penerimaan. |
| Supplier Payment | SPAY/{BR}/{YYYYMM}/{SEQ} | Voucher pembayaran supplier. |
| Purchase Return | PRT/{BR}/{YYYYMM}/{SEQ} | Surat retur supplier. |

## 22. Audit Trail Minimum

| Field | Value |
| --- | --- |
| Audit point | Data minimum |
| Create/Edit Draft | user, timestamp, before/after important fields, device/session if<br>available. |
| Approval | rule code, approver, decision, reason, timestamp. |
| PO Revision | old version/new version, fields changed, reason, reapproval indicator. |
| Receipt | receiver, posted by, delivery ref, physical qty, discrepancy, evidence ref. |
| Invoice | invoice number, matching result, variance, poster. |
| Payment | payer/poster, account, amount, allocation, reference. |
| Return/Reversal | source document, reason, approver, linked counter movement. |

## 23. Error & Exception Handling

| Exception | Expected system behavior |
| --- | --- |
| Supplier inactive | Block PO submit/send; show reason. |
| PO qty already fully received | Block additional normal receipt. |
| Stock posting fails | GR stays unposted; no partial stock movement. |
| Duplicate delivery reference | Warn/block based on supplier/reference policy. |
| Invoice duplicate | Hard block. |
| Invoice mismatch | Set MISMATCH; do not create payable until resolved/approved. |
| Payment > outstanding | Block or require explicit supplier advance feature; not silently overpay. |
| Network retry on POST | Return same transaction result via idempotency key. |
| User lacks scope branch | 403/blocked UI action; audit unauthorized attempt if needed. |

## 24. Reporting & KPI Purchasing

| Report/KPI | Dimensi/filter | Tujuan |
| --- | --- | --- |
| Open PO | branch, supplier, expected date, age, status | Follow-up outstanding order. |
| PO vs Receipt | supplier, SKU, PO, period | Monitor fill rate & partial/backorder. |
| Purchase by Supplier | period, branch, category, supplier | Spend analysis. |
| Price Variance | SKU, supplier, period | Kontrol kenaikan harga. |
| Supplier Lead Time | supplier, category, branch | Evaluasi ketepatan kirim. |
| Receipt Discrepancy | reason, supplier, warehouse | Quality & operational issue. |
| Payable Aging | supplier, due bucket, branch | Cash planning. |

<!-- Source PDF page 11 -->

| Report/KPI | Dimensi/filter | Tujuan |
| --- | --- | --- |
| Purchase Return | supplier, SKU, reason, value | Supplier quality/claim. |
| Non-PO Receipt Exception | user, supplier, branch, reason, approver | Control bypass. |

## 25. Role Capability Matrix

| Capability | Purchasing | Warehouse | Finance | Manager/Owner |
| --- | --- | --- | --- | --- |
| Create/Edit PO | Y | N | View | View/Y |
| Approve PO | N* | N | N* | Y |
| Receive Goods | View | Y | View | View |
| Post Non-PO Receipt | N | Request/limited | N | Approve |
| Post Supplier Invoice | Input/View | View | Y | View/Approve variance |
| Pay Supplier | N | N | Y | Approve if rule |
| Purchase Return | Initiate | Initiate/dispatch | Settle value | Approve if rule |
| Reversal | N | N | N/Request | Authorized only |

## 26. Dependency Map

| Dependency | Data/behavior yang dibutuhkan |
| --- | --- |
| Product/SKU & Unit | SKU aktif, base unit, purchase unit, conversion, tax/category. |
| Supplier Master | Supplier status, terms, contact, bank, tax, branch scope. |
| Branch & Warehouse | Destination, receiving role, inventory location. |
| Inventory | On-hand, reorder data, stock ledger, stock movement posting. |
| Approval Engine | Threshold, exception, approver hierarchy. |
| Daily Cash / Finance | Cash/bank ledger untuk supplier payment. |
| Return | Purchase return and claim settlement. |
| Reporting | PO, GR, spend, payable, supplier performance. |
| Audit & Notification | Immutable events, alerts, SLA. |

## 27. Acceptance Checkpoint - Workflow Stage

- PASS CRITERIA: PO tidak mengubah stok maupun utang supplier.

- PASS CRITERIA: GR posted menambah stok tepat satu kali dan dapat ditelusuri ke PO/non-PO exception.

- PASS CRITERIA: Partial receipt menjaga remaining qty akurat per item.

- PASS CRITERIA: Invoice supplier duplicate diblok berdasarkan supplier + invoice number.

- PASS CRITERIA: Invoice mismatch tidak membentuk payable normal sebelum resolve/approval.

- PASS CRITERIA: Supplier payment mengurangi outstanding dan mem-post kas/bank tanpa input ganda.

- PASS CRITERIA: Purchase return tidak mengedit transaksi lama; membuat linked stock/value adjustment baru.

- PASS CRITERIA: Non-PO receipt selalu tercatat sebagai exception dengan reason + approver.

- PASS CRITERIA: Cancel/reversal tidak menghapus jejak historis.

- PASS CRITERIA: Semua role dan branch scope mematuhi authorization.

<!-- Source PDF page 12 -->

## 28. Open Decisions untuk Tahap Business Rules

| ID | Decision yang harus dikunci | Dampak |
| --- | --- | --- |
| PUR-BR-01 | Apakah Purchase Request wajib atau opsional<br>untuk pembelian normal? | Workflow & role. |
| PUR-BR-02 | Threshold approval PO per cabang/role/nilai. | Approval engine. |
| PUR-BR-03 | Price variance tolerance vs last/standard cost. | Approval & reporting. |
| PUR-BR-04 | Over-receipt tolerance per SKU/unit/category. | Receiving control. |
| PUR-BR-05 | Apakah non-PO receipt boleh post sebelum<br>approval pada keadaan darurat? | Operational exception. |
| PUR-BR-06 | Invoice matching tolerance qty/value/tax/fee. | Finance control. |
| PUR-BR-07 | Aturan prepayment/deposit ke supplier. | Payable/payment design. |
| PUR-BR-08 | Kapan PO boleh auto-close dan kapan remaining<br>harus di-close manual? | Lifecycle. |
| PUR-BR-09 | Handling damaged stock: quarantine warehouse vs<br>direct reject. | Inventory model. |
| PUR-BR-10 | Costing method dan landed cost allocation. | Inventory valuation/reporting. |
| PUR-BR-11 | Termin supplier, overdue handling, payment<br>approval threshold. | Cash planning. |
| PUR-BR-12 | Apakah retur supplier stock-out saat dispatch atau<br>saat supplier acknowledge? | Inventory timing. |

### Rekomendasi untuk v0.1

Untuk fase implementasi pertama, gunakan PO sebagai jalur normal; PR dibuat opsional, non-PO receipt dibatasi, 3-way matching sederhana diaktifkan, partial receipt didukung, dan semua posted transaction bersifat immutable dengan reversal. Fitur quotation multi-supplier, supplier portal, dan landed-cost kompleks dapat ditempatkan di P1/P2.

## 29. Status Dokumen dan Next Step

Status: Draft for Review. Dokumen ini mengunci arah workflow Purchasing, tetapi threshold, tolerance, rule approval, dan beberapa exception tetap menunggu tahap Business Rules.

| Urutan berikutnya | Status |
| --- | --- |
| Workflow Delivery | Next |
| Workflow Return | Pending |
| Workflow Daily Cash | Pending |
| Workflow Reporting | Pending |
| Workflow Master Data/Admin | Pending |
| Business Rules lintas modul | Setelah seluruh workflow selesai |
