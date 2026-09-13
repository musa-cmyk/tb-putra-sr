# Workflow per Modul v0.1 - Delivery

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-E-Workflow_Per_Modul_v0.1_Delivery_TB_Putra_SR.pdf`
- Source pages: 12
- Source SHA256: `ABE19B85D6FB85ADF714B436DBBC2CB1D12AB85171F100926BFB37E776FA9087`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Workflow per Modul v0.1 - Delivery |
| --- | --- |
| Sistem | TB. Putra SR Unified Retail & Distribution System |
| Tahap | Workflow per Modul |
| Dependency utama | Sales/POS, Inventory, Payment & Piutang, Customer, Branch &<br>Warehouse, Daily Cash, Return |
| Sumber requirement | Feature Matrix Detail v0.1 + workflow Sales/POS + Inventory +<br>Payment & Piutang + observasi RootScripts & Toqoo |
| Output berikutnya | Business Rules -> Lock Database -> Lock API -> Wireframe -><br>Acceptance Criteria |

### Keputusan arsitektur utama

Delivery diperlakukan sebagai lifecycle fulfillment yang terpisah dari transaksi penjualan, tetapi tetap terhubung oleh referensi Sales/Invoice yang immutable. Satu transaksi dapat menghasilkan satu atau beberapa Delivery Order. Rekomendasi v0.1: stok barang delivery tetap reserved setelah checkout dan baru diposting stock-out saat DISPATCH; bila pengiriman gagal, stok tidak otomatis kembali sampai barang fisik diverifikasi kembali di gudang.

- Menyatukan proses pengiriman dari pilihan fulfillment di POS, penjadwalan, picking, dispatch, delivery, bukti penerimaan, sampai reprocess/return-to-warehouse dalam satu alur yang dapat ditelusuri.

- Mempertahankan kekuatan RootScripts pada Delivery, book number, driver/courier, warehouse, surat jalan, dan reprocess, sambil mengambil UX Toqoo yang mengintegrasikan pilihan Ambil Sendiri/Dikirim, data penerima, tanggal pengiriman, dan biaya tambahan dari checkout.

- Memisahkan status penjualan, pembayaran, stok, dan delivery agar kegagalan salah satu proses tidak merusak lifecycle dokumen lain.

- Mendukung partial delivery, split delivery, reschedule, failed delivery, proof of delivery (POD), COD/tempo, dan audit antar cabang/warehouse.

- Menjadi dasar penguncian Business Rules terkait stock issue timing, delivery fee, SLA, reprocess, POD minimum, cancellation, dan tanggung jawab driver/gudang.

| Capability | Nilai yang dipertahankan | Perbaikan pada sistem baru |
| --- | --- | --- |
| Delivery dari transaksi penjualan | RootScripts memiliki daftar delivery yang<br>terhubung Selling Code dan Delivery Code. | Dijadikan Delivery Order formal dengan link<br>Sales/Invoice, branch, warehouse, customer,<br>fulfillment, dan status end-to-end. |
| Book Number / Surat Jalan | RootScripts menyimpan nomor buku dan<br>menyediakan cetak surat jalan. | Nomor dokumen dibuat otomatis, unik per<br>branch/periode, dan template surat jalan<br>distandardisasi. |
| Driver / Courier & Warehouse | Sudah terlihat assignment driver/courier dan<br>warehouse. | Assignment dibuat eksplisit, berstatus, dapat<br>diubah dengan audit, dan dapat memakai<br>capacity/route pada fase lanjut. |
| Reprocess | RootScripts menyediakan reprocess untuk<br>delivery tertentu. | Dijadikan controlled action dengan reason,<br>approval, idempotency, dan history; bukan<br>mengulang posting tanpa jejak. |
| Ambil Sendiri / Dikirim | Toqoo memilih fulfillment saat checkout. | Dipertahankan sebagai keputusan fulfillment<br>wajib sebelum finalisasi transaksi. |
| Data penerima & tanggal kirim | Toqoo memiliki tanggal pengiriman,<br>nama/HP/alamat penerima. | Disimpan sebagai snapshot di Delivery Order agar<br>perubahan customer master tidak mengubah<br>dokumen historis. |
| Biaya tambahan | Toqoo mendukung biaya tambahan saat transaksi. | Biaya pengiriman dipisahkan sebagai charge type<br>dan terhubung ke invoice/payment/piutang. |

<!-- Source PDF page 2 -->

## 3. Aktor, Role, dan Tanggung Jawab

| Role | Tanggung jawab utama | Batasan kontrol |
| --- | --- | --- |
| Kasir / Sales | Menentukan fulfillment, tanggal kirim awal,<br>customer/penerima, catatan, dan membuat request<br>delivery dari transaksi. | Tidak boleh mem-post dispatch atau mengubah<br>stok gudang. |
| Admin Delivery / Dispatcher | Validasi request, jadwalkan delivery, pilih<br>warehouse, assign driver/courier, release ke<br>gudang. | Tidak boleh mengubah harga jual atau<br>pembayaran tanpa hak terpisah. |
| Gudang / Picker | Picking, packing, confirm qty siap kirim, mencatat<br>shortage/damage sebelum dispatch. | Tidak boleh mengubah qty sales; hanya fulfillable<br>quantity. |
| Driver / Courier | Menerima tugas, membawa surat jalan, update<br>berangkat/terkirim/gagal, capture POD. | Tidak boleh mengubah invoice, harga, atau stock<br>ledger. |
| Supervisor / Branch Manager | Approval exception, reprocess, cancel after<br>release, discrepancy, override SLA tertentu. | Semua override wajib reason + audit. |
| Finance / Kasir Piutang | Rekonsiliasi COD, biaya kirim,<br>pembayaran/piutang terkait delivery. | Status delivery tidak boleh diubah hanya karena<br>pembayaran. |
| Owner / Auditor | Monitoring SLA, exception, loss, reprocess,<br>performance driver/warehouse. | Read/approve sesuai policy; tidak melakukan<br>posting operasional rutin. |

## 4. Capability Scope Delivery

| Capability | Priority | Catatan desain |
| --- | --- | --- |
| Fulfillment: Pickup vs Delivery | P0 | Wajib dipilih pada transaksi bila order dapat<br>dikirim. |
| Delivery Request & Scheduling | P0 | Tanggal, slot, branch, warehouse,<br>customer/recipient snapshot. |
| Driver/Courier Assignment | P0 | Internal driver atau courier eksternal;<br>reassignment audited. |
| Picking/Packing/Handover | P0 | Qty per line, shortage, packed by, handed-over by. |
| Dispatch & Surat Jalan | P0 | Nomor dokumen, cetak, stock issue recommended<br>at dispatch. |
| Delivery Status & POD | P0 | Delivered/failed + receiver/time/evidence. |
| Partial / Split Delivery | P0 | Satu sales line dapat dipenuhi beberapa DO tanpa<br>over-delivery. |
| Reschedule / Failed / RTW | P0 | Tidak membuat stok ganda; return-to-warehouse<br>terkontrol. |
| Delivery Fee | P0 | Charge ke invoice, bisa taxable/non-taxable sesuai<br>rule. |
| COD Integration | P1 | Payment event terpisah; driver accountability<br>diperlukan. |
| Route / Capacity Optimization | P2 | Opsional setelah data delivery stabil. |
| Customer Tracking Link | P2 | Read-only tracking tanpa akses internal. |

## 5. Canonical Document Model

| Dokumen / Object | Fungsi | Relasi kunci |
| --- | --- | --- |
| Sales / Invoice | Sumber komersial: item, qty, harga, customer,<br>payment. | 1 Sales -> 0..n Delivery Request/Order |
| Delivery Request | Permintaan fulfillment yang belum dirilis. | Sales, branch, recipient, requested date |
| Delivery Order (DO) | Dokumen operasional pengiriman yang sudah<br>dirilis. | Sales, request, warehouse, driver, lines |
| Picking / Packing | Bukti persiapan fisik barang. | DO + warehouse + picker |
| Goods Issue / Dispatch | Posting keluar gudang & serah terima ke driver. | DO + inventory movement |
| Proof of Delivery (POD) | Bukti barang diterima/attempt gagal. | DO + receiver + timestamp + evidence |

<!-- Source PDF page 3 -->

| Dokumen / Object | Fungsi | Relasi kunci |
| --- | --- | --- |
| Return-to-Warehouse (RTW) | Pengembalian barang setelah gagal/ditolak. | DO + inventory receipt + reason |
| Delivery Charge | Biaya fulfillment yang ditagihkan. | Sales/Invoice + payment/receivable |

## 6. Trigger dan Eligibility Delivery

- Transaksi Sales/POS dengan fulfillment = DIKIRIM menghasilkan Delivery Request setelah transaksi disimpan/post sesuai lifecycle Sales.

- Item non-stock, jasa, atau bonus tertentu hanya masuk delivery jika flag shippable = true.

- Delivery hanya dapat dirilis bila customer/penerima, alamat, kontak, source branch/warehouse, dan fulfillable quantity valid.

- Untuk transaksi piutang/COD, status pembayaran tidak otomatis menghalangi delivery kecuali Business Rules menetapkan credit hold atau overdue hold.

- Jika available stock belum cukup, request tetap dapat berada pada WAITING_STOCK/PARTIAL_READY; tidak boleh memaksa stock negatif tanpa override yang sah.

- Satu transaksi dapat dipecah menjadi beberapa DO karena warehouse berbeda, jadwal berbeda, kapasitas kendaraan, atau partial stock availability.

## 7. Main Workflow - End-to-End

| 01 | Checkout | Kasir memilih Pickup/Delivery. Jika Delivery,<br>isi requested date, recipient snapshot, alamat,<br>catatan, dan charge. |
| --- | --- | --- |
| 02 | Request | Sistem membuat Delivery Request linked ke<br>Sales/Invoice dan reserved quantity. |
| 03 | Schedule | Dispatcher validasi tanggal/slot, source<br>warehouse, priority, dan kebutuhan split. |
| 04 | Assign | Driver/courier dan warehouse team ditetapkan;<br>DO dirilis. |
| 05 | Pick & Pack | Gudang pick qty, catat shortage/damage, pack,<br>dan confirm READY. |
| 06 | Dispatch | Serah terima ke driver, generate surat jalan,<br>rekomendasi stock-out diposting, status<br>IN_TRANSIT. |
| 07 | Attempt | Driver melakukan delivery dan capture hasil<br>attempt. |
| 08 | POD | Jika sukses: receiver + timestamp + evidence;<br>status DELIVERED/PARTIAL_DELIVERED. |
| 09 | Exception | Jika gagal: reschedule atau RTW; stock<br>kembali hanya setelah physical return verified. |
| 10 | Close | Semua qty selesai delivered/returned/cancelled<br>dan payment/COD terkait direkonsiliasi tanpa<br>mencampur status domain. |

## 8. State Machine Delivery

| Status | Makna | Transisi yang diizinkan |
| --- | --- | --- |
| DRAFT | Request terbentuk tetapi belum tervalidasi. | SCHEDULED / CANCELLED |
| SCHEDULED | Tanggal/warehouse sudah ditetapkan. | ASSIGNED / ON_HOLD / CANCELLED |
| ASSIGNED | Driver/courier dan gudang sudah ditugaskan. | PICKING / RESCHEDULED / CANCELLED |
| PICKING | Barang sedang disiapkan. | READY / PARTIAL_READY / EXCEPTION |
| READY | Barang siap diserahkan. | DISPATCHED /<br>CANCELLED_WITH_REVERSAL |
| DISPATCHED | Barang telah keluar gudang. | IN_TRANSIT / DELIVERY_ATTEMPT |

<!-- Source PDF page 4 -->

| Status | Makna | Transisi yang diizinkan |
| --- | --- | --- |
| IN_TRANSIT | Dalam perjalanan. | DELIVERED / FAILED /<br>PARTIAL_DELIVERED |
| PARTIAL_DELIVERED | Sebagian diterima. | IN_TRANSIT / FAILED / COMPLETED |
| FAILED | Attempt gagal. | RESCHEDULED /<br>RETURN_TO_WAREHOUSE /<br>CANCELLED_AFTER_RETURN |
| RETURN_TO_WAREHOUSE | Barang fisik menuju/menunggu verifikasi gudang. | RETURNED / EXCEPTION |
| RETURNED | Barang gagal kirim sudah diposting kembali ke<br>stok. | RESCHEDULED / CLOSED |
| DELIVERED | Seluruh qty DO diterima customer. | CLOSED |
| CLOSED | Lifecycle DO selesai. | Tidak dapat diubah; reversal via controlled<br>process. |

## 9. Workflow Delivery Request

## 9.1 Field minimum

| Field | Rule v0.1 |
| --- | --- |
| Sales / Invoice reference | Wajib; immutable setelah DO dibuat. |
| Fulfillment type | DELIVERY. Pickup tidak membuat DO kecuali diubah sebelum fulfillment. |
| Requested delivery date | Wajib, tidak boleh sebelum tanggal transaksi tanpa override. |
| Branch / source warehouse | Wajib; default dari transaksi tetapi dapat displit. |
| Recipient name / phone / address | Wajib dan disimpan sebagai snapshot. |
| Delivery notes | Opsional; catatan akses jalan, proyek, jam penerimaan, dll. |
| Priority | Normal/Urgent/Project; policy approval untuk Urgent bila perlu. |
| Delivery charge | Opsional sesuai pricing/zone; terhubung ke invoice. |
| Salesperson / cashier | Snapshot untuk accountability. |
| Requested item lines | SKU, unit, ordered qty, fulfillable qty, remaining qty. |

## 9.2 Validasi sebelum release

- Tidak ada qty delivery <= 0 atau melebihi outstanding fulfillment quantity.

- Alamat dan nomor penerima valid; jika customer berbeda dari recipient, kedua referensi tetap tersimpan.

- Source warehouse memiliki stock reserved/available yang cukup untuk qty yang dirilis, kecuali partial release.

- Tidak ada sales cancellation, return penuh, atau credit hold yang memblokir fulfillment.

- Delivery charge sudah masuk invoice/receivable atau ditandai free delivery dengan reason/promo.

## 10. Scheduling dan Capacity

| Rule | Rekomendasi v0.1 |
| --- | --- |
| Slot | Minimal tanggal + time window; exact time opsional. |
| Capacity | P0 gunakan manual capacity warning; P2 route/vehicle optimization. |
| Priority | Urgent tidak boleh menggeser order lain tanpa reason/approval jika SLA<br>terdampak. |
| Cut-off | Order setelah cut-off otomatis ditawarkan tanggal berikutnya kecuali<br>override. |
| Holiday/closed day | Tidak dapat dipilih kecuali kalender branch mengizinkan. |
| Reschedule | Menyimpan previous schedule, actor, timestamp, reason, dan customer<br>notification status. |

<!-- Source PDF page 5 -->

## 11. Assignment Driver / Courier

- Driver internal dipilih dari employee/driver master aktif; courier eksternal memakai partner/courier master atau free-text controlled reference.

- Satu DO hanya memiliki satu active assignee pada satu waktu, tetapi riwayat reassignment tidak boleh hilang.

- Reassignment setelah dispatch membutuhkan supervisor approval karena menyangkut chain-of-custody.

- Assignment menyimpan vehicle/plate bila digunakan, contact, route/sequence opsional, dan handover timestamp.

- Driver tidak boleh menerima DO yang sudah CANCELLED, CLOSED, atau belum READY kecuali flow khusus pre-assignment.

## 12. Picking, Packing, dan Handover Gudang

| A | Release to Warehouse | DO ASSIGNED dikirim ke queue picking<br>warehouse. |
| --- | --- | --- |
| B | Pick | Picker scan/pilih SKU dan qty; sistem<br>membandingkan dengan reserved qty. |
| C | Exception | Shortage/damage/wrong item dicatat sebelum<br>packing. |
| D | Pack | Qty packed dikunci sebagai candidate dispatch<br>qty. |
| E | Verify | Checker/supervisor opsional memverifikasi<br>untuk nilai/qty tinggi. |
| F | Handover | Gudang serahkan ke driver; driver<br>acknowledge custody. |
| G | Dispatch | Sistem post dispatch dan generate surat jalan<br>final. |

## 12.1 Quantity control

| Quantity | Definisi | Constraint |
| --- | --- | --- |
| ordered_qty | Qty pada Sales line. | Immutable setelah sales posted kecuali<br>amendment terkontrol. |
| reserved_qty | Qty dialokasikan untuk delivery. | Tidak boleh membuat available stock negatif<br>kecuali policy. |
| picked_qty | Qty berhasil dipick. | <= reserved qty. |
| packed_qty | Qty siap kirim. | <= picked qty. |
| dispatched_qty | Qty keluar gudang. | <= packed qty. |
| delivered_qty | Qty diterima customer. | <= dispatched qty. |
| rtw_qty | Qty kembali ke gudang. | <= undelivered dispatched qty. |
| remaining_qty | Outstanding fulfillment. | ordered - delivered - cancelled fulfillment. |

## 13. Surat Jalan dan Print

- Surat Jalan dibuat dari Delivery Order, bukan dari UI print bebas, sehingga nomor dan data selalu konsisten dengan dokumen operasional.

- Konten minimum: Delivery Code, Sales/Invoice, book/reference number, tanggal, customer/recipient, alamat, item, qty/unit, driver/courier, source warehouse, catatan, area tanda tangan pengirim/penerima.

- Template minimum: A5/half-page untuk operasional; opsi A4 dan thermal 80mm dapat disediakan sesuai hardware toko.

- Reprint menyimpan counter, user, timestamp, reason bila melewati batas tertentu; cetakan lama dapat diberi label REPRINT.

- Perubahan data setelah surat jalan final tidak boleh diam-diam mengubah dokumen historis; gunakan revision/reprint controlled.

<!-- Source PDF page 6 -->

## 14. Dispatch dan Stock Impact

### Rekomendasi stock posting v0.1

Untuk transaksi dengan fulfillment DIKIRIM, reserved stock dibuat saat sales/fulfillment dikonfirmasi dan stock-out diposting saat DISPATCH. Ini paling dekat dengan kenyataan fisik: barang baru meninggalkan gudang ketika diserahkan ke driver. Jika keputusan bisnis nanti memilih stock-out saat PICK/PACK, rule tersebut harus dikunci di Business Rules dan konsisten di Inventory Ledger.

| Event | Inventory effect | Delivery effect |
| --- | --- | --- |
| Sales confirmed | Reserve/allocate stock. | Create request; no physical stock-out. |
| Picking | No ledger stock-out; may change operational<br>picked qty. | PICKING/PARTIAL_READY. |
| Dispatch | Post stock OUT; release corresponding<br>reservation. | DISPATCHED -> IN_TRANSIT. |
| Delivered | No additional stock movement. | Capture POD, delivered qty. |
| Failed delivery | No automatic stock-in. | FAILED/RTW pending. |
| RTW verified | Post stock IN to correct warehouse/condition<br>bucket. | RETURNED; may reschedule. |
| Cancelled before dispatch | Release reservation. | CANCELLED. |
| Cancelled after dispatch | Must pass RTW/reversal; no direct delete. | Controlled exception. |

## 15. Partial Delivery dan Split Delivery

- Satu Sales/Invoice dapat memiliki beberapa Delivery Order. Total dispatched/delivered per line tidak boleh melebihi sales fulfillable quantity.

- Partial delivery terjadi ketika hanya sebagian qty pada satu line dapat dikirim. Remaining qty tetap outstanding dan dapat dijadwalkan ulang.

- Split delivery digunakan bila barang berasal dari warehouse berbeda, kendaraan berbeda, tanggal berbeda, atau customer meminta pengiriman bertahap.

- Setiap DO memiliki POD dan status sendiri; Sales fulfillment summary menghitung aggregate seluruh DO.

- Delivery fee untuk split order harus mengikuti rule: one-time, per-trip, per-zone, atau negotiated. Rule final dikunci di Business Rules.

- Cancel satu DO tidak membatalkan Sales/Invoice atau DO lain kecuali user memilih cancellation scope yang lebih luas dan memiliki hak.

## 16. Proof of Delivery (POD)

| POD field | Minimum P0 | Catatan |
| --- | --- | --- |
| Receiver name | Ya | Boleh berbeda dari customer master. |
| Receiver phone | Ya/conditional | Dapat prefill dari snapshot; perubahan disimpan di<br>POD. |
| Delivered timestamp | Ya | Server time menjadi canonical. |
| Delivered quantities | Ya | Per line, tidak boleh > dispatched. |
| Signature | Recommended | Dapat P1 bila device belum mendukung. |
| Photo evidence | Recommended | Minimal 1 foto untuk proyek/high-value atau<br>failed attempt. |
| Geo coordinate | P2 | Perlu consent/privacy policy dan device<br>permission. |
| Delivery note | Ya jika exception | Kerusakan, kurang, titip, diterima sebagian. |
| Recipient identity note | Optional | Jabatan/nama penjaga/proyek; jangan simpan data<br>sensitif berlebihan. |

<!-- Source PDF page 7 -->

## 17. Delivered, Failed, dan Customer Refusal

| Outcome | System action | Stock / financial impact |
| --- | --- | --- |
| Delivered full | Mark lines delivered; POD complete; close when<br>all done. | No stock change; invoice/payment separate. |
| Delivered partial | Record accepted qty; remainder stays in<br>transit/failed/RTW based physical state. | No duplicate stock movement. |
| Customer not available | FAILED + reason; choose reschedule or RTW. | Stock remains out until RTW verified. |
| Address/contact issue | FAILED; update delivery snapshot via controlled<br>correction. | No invoice edit unless charge changes. |
| Customer refuses all | FAILED -> RTW; initiate return/cancellation only<br>after goods back. | Stock-in on RTW; financial return/cancel<br>separate. |
| Customer refuses some | Partial POD + discrepancy/return flow. | Accepted qty delivered, rejected qty RTW. |

## 18. Reschedule, Failed Delivery, dan Reprocess

- Reschedule wajib menyimpan reason code, old schedule, new schedule, actor, dan apakah customer sudah dikonfirmasi.

- Reprocess bukan clone transaksi. Reprocess membuka kembali langkah operasional yang gagal dengan menjaga Delivery ID/attempt history atau membuat Delivery Attempt baru yang terkait DO yang sama.

- Idempotency key diperlukan pada dispatch, POD, dan RTW posting agar retry jaringan tidak membuat stock movement ganda.

- Jika failed karena driver/courier, DO dapat reassigned setelah custody barang jelas; bila barang sudah kembali ke gudang, RTW harus diposting lebih dulu sebelum dispatch baru.

- Sistem harus membedakan retry teknis (API/network) dari reprocess bisnis (attempt pengiriman ulang).

## 19. Return-to-Warehouse (RTW)

| 01 | Initiate RTW | Failed/partial/refused delivery memilih qty<br>yang kembali. |
| --- | --- | --- |
| 02 | Driver handback | Driver menyerahkan barang ke warehouse<br>dengan condition note. |
| 03 | Warehouse verify | SKU, qty, unit, kondisi good/damaged<br>diverifikasi. |
| 04 | Post stock-in | Ledger stock IN hanya untuk qty yang benar-<br>benar diterima kembali. |
| 05 | Disposition | Available, damaged/quarantine, or return-to-<br>supplier/customer-return follow-up. |
| 06 | Next action | Reschedule, cancel fulfillment, create<br>return/refund, atau close. |

## 20. Cancellation dan Reversal

| Saat cancellation | Allowed action | Required control |
| --- | --- | --- |
| DRAFT/SCHEDULED | Cancel request/DO; release reservation. | Reason; approval optional by value. |
| ASSIGNED/PICKING | Cancel with warehouse confirmation;<br>unpick/unreserve. | Reason + ensure no physical dispatch. |
| READY | Cancel with checker/supervisor if packing already<br>sealed. | Reason; reverse operational picked/packed state. |
| DISPATCHED/IN_TRANSIT | No direct cancel. Must route RTW or delivery<br>exception. | Supervisor approval + custody tracking. |
| DELIVERED | Cannot cancel delivery record. Use Sales Return /<br>correction workflow. | Return authorization/audit. |
| CLOSED | Immutable; only formal reversal/correction<br>document. | High-level approval + audit trail. |

<!-- Source PDF page 8 -->

## 21. Delivery Fee, Payment, Piutang, dan COD

- Delivery fee adalah commercial charge yang masuk Sales/Invoice; Delivery module hanya menyimpan reference dan operational breakdown bila diperlukan.

- Jika free delivery, reason/promo/customer agreement harus dapat ditelusuri; jangan menggunakan nominal negatif untuk meniru diskon tersembunyi.

- Untuk transaksi piutang, delivery dapat berjalan selama credit policy mengizinkan. Outstanding receivable tetap dikelola modul Payment & Piutang.

- Untuk COD, delivery status dan payment status tetap dua state machine berbeda. POD tidak otomatis berarti uang diterima.

- Driver COD wajib memiliki cash accountability: amount due, amount collected, payment method, receipt/reference, handover to cashier, reconciliation status.

- Refund akibat return/failed delivery ditangani modul Return/Payment; driver tidak membuat refund langsung dari delivery screen.

## 22. Hubungan Sales, Inventory, Payment, dan Return

| Domain | Source of truth | Apa yang Delivery boleh ubah |
| --- | --- | --- |
| Sales / Invoice | Sales module | Fulfillment status summary/reference; tidak<br>mengubah price line historis. |
| Inventory | Inventory Ledger | Memicu reservation release/stock-out/RTW stock-<br>in melalui posting service, bukan edit saldo<br>langsung. |
| Payment / Piutang | Payment Ledger / AR | Hanya mengirim event COD/fee reconciliation;<br>tidak mengedit ledger langsung. |
| Return | Return module | Memicu return initiation berdasarkan<br>rejected/delivered qty; return menentukan<br>refund/stock disposition. |
| Customer | Customer Master + snapshot | Boleh capture recipient snapshot/POD; tidak<br>overwrite customer master otomatis. |
| Branch / Warehouse | Master Data | Referensi lokasi; perubahan master tidak<br>merombak dokumen historis. |

## 23. Atomic Posting dan Data Consistency

- DISPATCH harus menjadi transaksi atomik: validate status + validate packed qty + post inventory movement + release reservation + save custody handover + update DO. Jika salah satu gagal, seluruh posting rollback.

- RTW VERIFIED juga atomik: validate undelivered qty + post stock-in + condition bucket + update DO/attempt. Tidak boleh status RETURNED tanpa inventory movement yang valid.

- POD completion harus lock DO version untuk mencegah dua device mengirim delivered qty secara bersamaan.

- Setiap mutasi memakai document_reference + line_reference + idempotency_key sehingga duplicate request dapat dideteksi.

- Financial postings (COD/payment/refund) tidak berada dalam DB transaction yang sama bila beda service, tetapi harus memakai reliable event/outbox dan reconciliation state.

## 24. Data Objects Kandidat

| Object | Field penting kandidat |
| --- | --- |
| delivery_requests | id, sales_id, branch_id, requested_date, priority, recipient_snapshot, status,<br>created_by |
| delivery_orders | id, request_id, delivery_code, sales_id, branch_id, warehouse_id, driver_id,<br>schedule, status, version |
| delivery_order_lines | id, do_id, sales_line_id, sku_id, unit_id, ordered_qty, reserved_qty, picked_qty,<br>dispatched_qty, delivered_qty, rtw_qty |
| delivery_assignments | do_id, assignee_type, driver/courier_id, vehicle, assigned_at, unassigned_at,<br>reason |
| delivery_attempts | do_id, attempt_no, started_at, ended_at, outcome, reason_code, note |
| delivery_pod | attempt_id, receiver_name, receiver_phone, timestamp, signature_ref, photo_ref,<br>geo_ref, note |
| delivery_rtw | do_id, attempt_id, warehouse_id, qty, condition, verified_by,<br>posted_movement_id |
| delivery_charges | sales_id/do_id, charge_type, amount, tax, payer, allocation_rule |

<!-- Source PDF page 9 -->

| Object | Field penting kandidat |
| --- | --- |
| delivery_documents | do_id, doc_type, document_no, revision, print_count, generated_at |
| delivery_audit_log | entity, entity_id, action, before_json, after_json, actor, timestamp, reason |

## 25. Events dan Integration Contract Kandidat

| Event | Producer | Consumer utama |
| --- | --- | --- |
| sales.delivery_requested | Sales/POS | Delivery, Inventory reservation |
| delivery.scheduled | Delivery | Notification, Dashboard |
| delivery.assigned | Delivery | Driver/Courier UI, Warehouse |
| delivery.picking_started | Warehouse | Delivery |
| delivery.ready | Warehouse | Delivery/Dispatcher |
| delivery.dispatched | Delivery | Inventory, Notification, Reporting |
| delivery.delivered | Delivery | Sales fulfillment, Payment/COD, Reporting |
| delivery.failed | Delivery | Notification, Dispatcher, Reporting |
| delivery.rtw_requested | Delivery | Warehouse |
| delivery.rtw_posted | Inventory/Delivery | Sales fulfillment, Return, Reporting |
| delivery.cod_collected | Delivery/Payment | Daily Cash, AR/Payment |
| delivery.closed | Delivery | Reporting, Audit |

## 26. Audit Trail dan Security

- Log minimal untuk create, schedule, assign/reassign, pick, ready, dispatch, POD, fail, reschedule, RTW, cancel, reprocess, reprint, dan override.

- Audit menyimpan actor, role, branch, device/session, timestamp, reason, before/after critical fields, dan document reference.

- Driver hanya melihat DO yang ditugaskan kepadanya atau route yang diotorisasi; data harga/financial dapat disembunyikan jika tidak diperlukan.

- POD image/signature menggunakan access control dan retention policy; link publik harus tokenized dan read-only.

- Supervisor override tidak boleh memakai shared account. Setiap user wajib individual identity.

- Data customer/nomor HP/alamat hanya ditampilkan sesuai least privilege.

## 27. Exception Handling

| Exception | Expected handling |
| --- | --- |
| Stock shortage saat picking | Mark shortage; reduce release qty/partial ready; jangan stock negatif<br>otomatis. |
| Wrong item picked | Unpick + audit; re-pick; no ledger if not dispatched. |
| Dispatch API timeout | Retry idempotent; verify movement by reference before retry. |
| Driver offline | Allow queued offline POD only if architecture mendukung; server conflict<br>check saat sync. |
| POD duplicate | Reject duplicate attempt completion using version/idempotency. |
| Barang rusak saat perjalanan | Failed/partial + evidence + RTW damaged bucket; return/refund separate. |
| Customer minta ubah alamat | Allowed before dispatch with audit; after dispatch requires dispatcher<br>confirmation. |
| DO salah branch/warehouse | Before dispatch: cancel/recreate; after dispatch: controlled RTW/transfer, no<br>direct edit. |
| Driver kehilangan barang | Incident + supervisor lock; no automatic stock return; financial/loss process<br>separate. |
| COD kurang setor | Delivery may be delivered, COD reconciliation remains open and escalated. |

<!-- Source PDF page 10 -->

## 28. Reporting dan Dashboard

| Report / KPI | Filter minimum | Tujuan |
| --- | --- | --- |
| Pending Delivery | branch, warehouse, date, status, priority | Work queue operasional. |
| Today Dispatch / Delivery | date, driver, branch | Monitoring harian. |
| On-time Delivery % | period, branch, driver, customer type | SLA fulfillment. |
| Failed Delivery Rate | reason, driver, area, customer | Root cause dan perbaikan. |
| Partial / Split Delivery | period, SKU, customer, warehouse | Stock/service level issue. |
| RTW Aging | status, driver, warehouse, days open | Mencegah stock in-transit terlupakan. |
| Driver Performance | driver, trips, success, failed, COD open | Accountability. |
| Delivery Fee | period, branch, charge type, customer | Revenue/cost control. |
| POD Completeness | driver, status, evidence type | Compliance. |
| Reprocess / Override | actor, reason, branch, period | Audit exception. |
| Unfulfilled Sales Aging | sales date, customer, SKU, branch | Outstanding fulfillment. |
| COD Reconciliation | driver, amount due/collected/deposited/status | Cash risk control. |

## 29. Role Capability Matrix

| Action | Kasir/Sales | Dispatcher | Gudang | Driver | Supervisor | Finance |
| --- | --- | --- | --- | --- | --- | --- |
| Create request | Yes | Yes | No | No | Yes | No |
| Schedule | Limited | Yes | No | No | Yes | No |
| Assign driver | No | Yes | No | No | Yes | No |
| Pick/pack | No | View | Yes | No | Override | No |
| Dispatch | No | Yes* | Confirm | Acknowledge | Yes | No |
| Update attempt | No | View | No | Yes | Override | No |
| POD | No | View | No | Yes | Override | No |
| Reschedule | Limited | Yes | No | Request | Yes | No |
| RTW verify | No | View | Yes | Handover | Yes | No |
| Cancel after release | No | Limited | No | No | Yes | No |
| Reprocess | No | Request | No | No | Yes | No |
| COD reconcile | No | View | No | Input | View | Yes |
| View financial detail | Limited | Limited | No | No | Yes | Yes |

- Dispatch dapat dilakukan Dispatcher atau Gudang sesuai operating model final; satu role harus menjadi accountable poster dan rule akan dikunci di Business Rules.

## 30. Notification dan SLA

- Notifikasi internal: request baru, schedule change, ready, dispatch overdue, failed, RTW overdue, COD unreconciled.

- Notifikasi customer P1: jadwal dibuat, driver berangkat, delivered, failed/reschedule; channel WhatsApp/SMS mengikuti integrasi yang tersedia.

- SLA timers tidak memakai client clock. Gunakan server timestamp dan kalender operasional branch.

- Escalation rule berdasarkan priority, elapsed time, dan status; contoh: READY > X jam tanpa dispatch atau FAILED > Y jam tanpa next action.

## 31. Acceptance Checkpoint - Workflow Delivery v0.1

| # | Acceptance criteria |
| --- | --- |
| 1 | Setiap transaksi DIKIRIM dapat ditelusuri dari Sales/Invoice ke seluruh<br>Delivery Order dan attempt terkait. |

<!-- Source PDF page 11 -->

| # | Acceptance criteria |
| --- | --- |
| 2 | Pickup tidak membuat delivery workflow kecuali fulfillment diubah secara<br>sah. |
| 3 | Satu Sales dapat split menjadi beberapa DO tanpa over-fulfillment. |
| 4 | DO menyimpan recipient snapshot, source branch/warehouse,<br>requested/scheduled date, dan line quantities. |
| 5 | Driver/courier assignment dan reassignment memiliki audit trail. |
| 6 | Picking/packing tidak mengubah stock ledger secara langsung pada<br>rekomendasi v0.1. |
| 7 | Dispatch bersifat atomic dan idempotent serta membuat stock-out tepat satu<br>kali. |
| 8 | Failed delivery tidak otomatis menambah stok. |
| 9 | RTW hanya menambah stok setelah barang diverifikasi gudang. |
| 10 | Partial delivery menyimpan delivered dan remaining qty dengan benar. |
| 11 | POD menyimpan receiver, timestamp, qty, dan evidence sesuai policy. |
| 12 | Cancellation sebelum dispatch melepaskan reservation; setelah dispatch<br>harus melalui RTW/reversal. |
| 13 | Surat jalan memiliki nomor unik dan dapat dicetak ulang secara audited. |
| 14 | Delivery fee terhubung ke Sales/Invoice dan tidak menjadi ledger financial<br>terpisah yang tidak direkonsiliasi. |
| 15 | COD delivery dan COD payment memiliki status terpisah dan dapat<br>direkonsiliasi. |
| 16 | Reprocess tidak menggandakan stock movement atau document number. |
| 17 | User hanya dapat menjalankan action sesuai role/branch/warehouse<br>authorization. |
| 18 | Dashboard dapat menunjukkan pending, failed, RTW aging, on-time rate,<br>dan unfulfilled sales. |
| 19 | Closed delivery immutable kecuali formal correction/reversal. |
| 20 | Semua exception kritis memiliki reason code, actor, timestamp, dan approver<br>bila diperlukan. |

## 32. Open Decisions untuk Business Rules

| ID | Decision yang harus dikunci | Rekomendasi awal v0.1 |
| --- | --- | --- |
| DLV-BR-01 | Kapan stock-out untuk delivery? | DISPATCH, bukan PICK. |
| DLV-BR-02 | Kapan reservation dibuat? | Saat Sales fulfillment dikonfirmasi/posting. |
| DLV-BR-03 | Apakah negative stock boleh dispatch? | Default NO; supervisor override sangat terbatas. |
| DLV-BR-04 | Formula delivery fee? | Config per zone/vehicle/weight/order dengan manual<br>override audited. |
| DLV-BR-05 | POD minimum? | Receiver + timestamp + line qty; photo/signature<br>conditional. |
| DLV-BR-06 | Batas reschedule/reprocess? | Config + escalation, bukan unlimited. |
| DLV-BR-07 | Siapa yang boleh dispatch? | Satu accountable role per branch; rekomendasi<br>Dispatcher/Gudang senior. |
| DLV-BR-08 | COD allowed untuk customer apa? | Based on customer type/credit policy and driver cash<br>limit. |
| DLV-BR-09 | Apakah failed delivery kena biaya ulang? | Policy per reason/customer agreement. |
| DLV-BR-10 | Split delivery charge? | One-time vs per-trip harus eksplisit. |
| DLV-BR-11 | SLA per area/priority? | Configurable per branch + service area. |
| DLV-BR-12 | POD geo tracking? | P2, only after privacy/consent review. |
| DLV-BR-13 | Return item condition buckets? | Available / Damaged / Quarantine minimum. |
| DLV-BR-14 | Surat jalan revision/reprint policy? | Immutable final + audited reprint/revision. |
| DLV-BR-15 | Delivery cancellation scope? | Per DO default; sales-wide requires separate Sales<br>cancellation flow. |

<!-- Source PDF page 12 -->

## 33. Dependency dan Handoff ke Tahap Berikutnya

| Dependency | Yang harus konsisten |
| --- | --- |
| Sales/POS | Fulfillment choice, sales lines, invoice, customer snapshot, delivery charge. |
| Inventory | Reservation, available stock, dispatch stock-out, RTW stock-in, condition<br>bucket. |
| Payment & Piutang | COD, delivery charge, credit hold, receivable status, refund. |
| Return | Customer refusal/return setelah delivered, stock disposition, refund. |
| Daily Cash | COD collection dan setoran driver bila cash. |
| Master Data/Admin | Branch, warehouse, driver, courier, vehicle, reason codes, zone/SLA. |
| Reporting | Unified status dan event timestamps untuk KPI. |

### Status dokumen

Workflow Delivery v0.1 siap direview sebagai baseline. Keputusan yang masih terbuka sengaja dipindahkan ke tahap Business Rules agar workflow, database, API, dan wireframe berikutnya tidak mengunci asumsi yang belum disetujui. Setelah modul Delivery disetujui, urutan workflow proyek berlanjut ke Return -> Daily Cash -> Reporting -> Master Data/Admin.
