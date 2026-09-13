# Workflow per Modul v0.1 - Inventory

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-C-Workflow_Per_Modul_v0.1_Inventory_TB_Putra_SR.pdf`
- Source pages: 16
- Source SHA256: `63B8D97B5B0DC889E6F4A4EF679E16E53D1B7020B6B8574003326FDB1301DD20`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Workflow per Modul v0.1 - Inventory |
| --- | --- |
| Sistem | TB. Putra SR Unified Retail & Distribution System |
| Tahap | Workflow per Modul |
| Dependency utama | Product/SKU, Sales/POS, Purchasing, Transfer Antar<br>Cabang, Delivery, Return, Reporting, Audit |
| Sumber requirement | Feature Matrix Detail v0.1 + observasi RootScripts &<br>Toqoo |
| Output berikutnya | Business Rules -> Lock Database -> Lock API -><br>Wireframe -> Acceptance Criteria |

### Prinsip desain

Inventory ledger adalah source of truth. Nilai stok tidak boleh diubah langsung dari halaman master produk. Setiap perubahan stok harus berasal dari dokumen bisnis yang valid, menghasilkan movement yang dapat diaudit, dan memperbarui projection balance secara konsisten.

## 1. Tujuan dan Ruang Lingkup

- Mendefinisikan lifecycle stok dari penerimaan, reservasi, penjualan, mutasi antar cabang, retur, adjustment, hingga stock opname.

- Menentukan source of truth stok per SKU, unit, branch, dan warehouse sehingga RootScripts dan Toqoo tidak lagi menghasilkan saldo yang berbeda.

- Membedakan on-hand, reserved, available, in-transit, dan damaged/quarantine stock agar operasional gudang dan POS memakai angka yang sama.

- Mendefinisikan titik approval, reversal, audit trail, concurrency control, dan atomic posting untuk mencegah double movement atau stok negatif tidak terkendali.

- Menjadi dasar penguncian Business Rules; beberapa angka toleransi, timing reservasi, dan metode costing masih berstatus open decision.

## 2. Aktor dan Tanggung Jawab

| Role | Tugas utama | Batasan / kontrol |
| --- | --- | --- |
| Kasir | Membaca available stock saat POS,<br>membuat transaksi yang memicu<br>reservasi/stock issue sesuai fulfillment. | Tidak dapat melakukan adjustment<br>stok manual. |
| Sales | Memilih warehouse/fulfillment,<br>memastikan ketersediaan barang<br>untuk pesanan customer. | Tidak boleh override stok negatif<br>tanpa approval. |

<!-- Source PDF page 2 -->

| Role | Tugas utama | Batasan / kontrol |
| --- | --- | --- |
| Warehouse Staff | Picking, receiving, transfer out/in,<br>opname, mencatat discrepancy dan<br>kondisi barang. | Movement final mengikuti dokumen<br>sumber dan hak akses warehouse. |
| Supervisor Gudang | Memeriksa mismatch, menyetujui<br>adjustment/opname/exception sesuai<br>limit. | Scope cabang/warehouse yang<br>diotorisasi. |
| Purchasing | Membuat PO dan memastikan receipt<br>mengacu supplier/PO yang valid. | Tidak mengubah stok langsung; stok<br>bertambah saat goods receipt POSTED. |
| Manager Cabang | Approval exception: negative stock,<br>adjustment besar, discrepancy<br>transfer, write-off stok. | Scope cabang. |
| Owner / Admin | Konfigurasi global inventory, cross-<br>branch visibility, approval tingkat<br>tinggi. | Semua perubahan sensitif wajib audit. |
| System | Menghitung balance, locking,<br>idempotency, posting ledger,<br>projection, low-stock signal, dan event<br>integration. | Tidak boleh menghasilkan partial<br>posting. |

## 3. Definisi Stok Final

| Term | Definisi | Digunakan oleh |
| --- | --- | --- |
| On Hand | Kuantitas fisik yang sudah<br>diterima/diakui di warehouse dan<br>belum dikeluarkan secara posted. | Gudang, stock report, opname |
| Reserved | Kuantitas on-hand yang sudah<br>dicadangkan untuk order/fulfillment<br>tetapi belum menjadi stock out. | Sales/POS, picking, delivery |
| Available | On Hand - Reserved. Angka utama<br>untuk keputusan boleh dijual atau<br>dialokasikan. | POS, Sales, e-commerce/catalog bila<br>diaktifkan |
| In Transit | Barang yang sudah keluar dari source<br>warehouse melalui transfer/delivery<br>internal tetapi belum diterima<br>destination. | Transfer antar cabang |
| Damaged / Quarantine | Barang ada secara fisik tetapi tidak<br>boleh dijual sampai disposition<br>ditentukan. | Warehouse, return, write-off |
| Incoming | Barang pada PO/transfer yang belum<br>diterima. Bukan On Hand. | Purchasing planning |

<!-- Source PDF page 3 -->

### Formula inti

available_qty = on_hand_qty - reserved_qty. Incoming dan in-transit tidak boleh dihitung sebagai available destination sebelum proses receive selesai.

## 4. Preconditions

- Setiap SKU aktif mempunyai unit dasar, warehouse ownership, dan mapping conversion yang valid.

- Setiap warehouse terkait ke branch yang aktif dan user memiliki scope akses yang sesuai.

- Movement type, reason code, approval matrix, serta document source telah terdaftar.

- Inventory ledger hanya menerima movement dengan idempotency key dan source document reference yang unik.

- Tidak ada edit langsung terhadap on_hand_qty pada master SKU; stock balance merupakan projection dari ledger.

- Jam transaksi, timezone, dan posting date mengikuti standar perusahaan/cabang yang telah disepakati.

## 5. Main Workflow - Inventory Movement

| Step | Actor | Action / System Result |
| --- | --- | --- |
| 01 | User / Module | Membuat dokumen sumber: sales,<br>receipt, transfer, return, adjustment,<br>atau opname. |
| 02 | System | Validasi SKU, warehouse, unit<br>conversion, status dokumen, permission,<br>dan quantity. |
| 03 | System | Hitung dampak stok: reserve, release,<br>stock in, stock out, damaged, atau in-<br>transit. |
| 04 | Approval | Jika movement termasuk exception,<br>system menahan POST sampai approval<br>terpenuhi. |
| 05 | System | Lock balance SKU+warehouse yang<br>relevan dan cek aturan negative<br>stock/concurrency. |
| 06 | System | POST inventory movement + source<br>reference + audit event secara atomic. |
| 07 | System | Update stock_balances projection dan<br>status dokumen sumber. |
| 08 | System | Publish event ke reporting,<br>replenishment, fulfillment, dan audit. |

<!-- Source PDF page 4 -->

## 6. Movement Type Matrix

| Movement | Qty effect | Source document | Catatan |
| --- | --- | --- | --- |
| OPENING_BALANCE | + On Hand | Migration / opening stock | Hanya saat cutover atau<br>authorized opening. |
| PURCHASE_RECEIPT | + On Hand | Goods Receipt | Terjadi setelah receipt POSTED. |
| SALE_RESERVE | + Reserved | Sales Order / Delivery Order | Tidak mengurangi on-hand. |
| SALE_RELEASE_RESERVATION | - Reserved | Cancel / fulfillment change | Melepas reservasi. |
| SALE_ISSUE | - On Hand dan - Reserved bila<br>ada | POS / Shipment | Stock out final. |
| SALES_RETURN_SELLABLE | + On Hand | Sales Return | Hanya jika kondisi layak jual. |
| SALES_RETURN_DAMAGED | + Damaged/Quarantine | Sales Return | Tidak langsung available. |
| PURCHASE_RETURN | - On Hand | Purchase Return | Barang kembali ke supplier. |
| TRANSFER_OUT | - On Hand, + In Transit | Stock Transfer | Source warehouse. |
| TRANSFER_IN | - In Transit, + On Hand | Transfer Receive | Destination setelah receive. |
| ADJUSTMENT_IN/OUT | +/- On Hand | Adjustment | Wajib reason + approval sesuai<br>limit. |
| OPNAME_VARIANCE | +/- On Hand | Stock Opname | Dibentuk dari counted vs book<br>stock. |
| WRITE_OFF | - On Hand/Damaged | Write-off | Barang rusak/hilang<br>dimusnahkan/diakui. |
| REVERSAL | Inverse movement | Reversal document | Bukan edit ledger lama. |

## 7. Stock Ledger & Balance Posting Rules

- inventory_ledger bersifat append-only setelah POSTED; koreksi memakai reversal atau adjustment baru.

- Setiap ledger row menyimpan branch_id, warehouse_id, sku_id, base_unit_id, qty_effect, movement_type, source_type, source_id, actor, posted_at, dan idempotency_key.

- stock_balances adalah projection cepat untuk on_hand, reserved, available, damaged, dan in_transit. Bila terjadi mismatch, ledger memenangkan rekonsiliasi.

- Movement dalam unit non-base harus dikonversi ke base unit sebelum posting ledger; dokumen tetap menyimpan qty/unit asli untuk audit.

- Tidak boleh ada source document yang menghasilkan movement yang sama dua kali. Unique constraint/idempotency wajib diterapkan.

## 8. Workflow Reservasi dari Sales/POS

| Step | Actor | Action / System Result |
| --- | --- | --- |
| 01 | Kasir/Sales | Memilih SKU, warehouse, qty, customer,<br>dan fulfillment. |
| 02 | System | Membaca available_qty terbaru. |

<!-- Source PDF page 5 -->

| Step | Actor | Action / System Result |
| --- | --- | --- |
| 03 | System | Jika transaksi membutuhkan reservasi,<br>buat reservation PENDING/ACTIVE<br>dengan expiry/policy. |
| 04 | System | reserved_qty naik; available_qty turun;<br>on_hand tetap. |
| 05 | Warehouse | Picking berdasarkan<br>reservation/document. |
| 06 | System | Saat stock issue POSTED, reservation<br>dikonsumsi dan on_hand turun. |
| 07 | System | Jika order dibatalkan/expired sebelum<br>issue, reservation RELEASED dan<br>available kembali. |

### Rekomendasi sementara

Untuk transaksi ambil sendiri di kasir: stock issue dapat terjadi langsung saat sale POSTED. Untuk transaksi dikirim: rekomendasi awal adalah reserve saat order/invoice dikonfirmasi, lalu stock issue saat dispatch. Timing final dikunci di Business Rules.

## 9. Workflow Stock Issue - Ambil Sendiri & Dikirim

| Fulfillment | Trigger stok keluar | Sebelum trigger | Sesudah trigger |
| --- | --- | --- | --- |
| Ambil Sendiri | Sale/POS POSTED setelah<br>payment/final validation | available harus cukup<br>sesuai policy | On-hand berkurang; invoice<br>dapat selesai/siap cetak. |
| Dikirim | Shipment/Delivery<br>DISPATCHED atau status<br>lain yang akan dikunci | Barang reserved dan<br>dipicking | On-hand source berkurang;<br>delivery masuk<br>transit/outbound. |
| Partial Delivery | Setiap dispatch quantity | Reservation tersisa untuk<br>qty belum dikirim | Hanya qty dispatched yang<br>menjadi stock out. |

## 10. Workflow Goods Receipt / Penerimaan Pembelian

| Step | Actor | Action / System Result |
| --- | --- | --- |
| 01 | Purchasing | PO approved atau receipt non-order<br>dibuat sesuai permission. |
| 02 | Warehouse | Menerima barang, input actual qty, unit,<br>batch/condition bila diperlukan. |
| 03 | System | Validasi over/under receipt terhadap PO<br>dan tolerance. |
| 04 | Approval | Jika selisih melewati tolerance/non-<br>order, minta approval. |
| 05 | Warehouse | POST Goods Receipt. |

<!-- Source PDF page 6 -->

| Step | Actor | Action / System Result |
| --- | --- | --- |
| 06 | System | Post PURCHASE_RECEIPT ke ledger dan<br>tambah on-hand destination warehouse. |
| 07 | System | Update PO received qty, purchase<br>cost/history, payable/invoice integration<br>bila relevan. |

## 11. Workflow Transfer Antar Cabang

| Stage | Source Warehouse | Destination Warehouse | Inventory effect |
| --- | --- | --- | --- |
| Draft | Tidak berubah | Tidak berubah | Dokumen belum posted. |
| Approved/Allocated | Dapat membuat reserved<br>transfer | Tidak berubah | Available source dapat<br>berkurang jika reservation<br>transfer dipakai. |
| Shipped | On-hand berkurang | Belum on-hand | Qty masuk In Transit. |
| Received | Sudah keluar | On-hand bertambah | In Transit selesai. |
| Discrepancy | Tetap sesuai shipped | Receive actual qty | Selisih masuk exception<br>workflow. |
| Cancelled sebelum shipped | Reservation dilepas | Tidak berubah | Tidak ada ledger stock out. |

<!-- Source PDF page 7 -->

## 12. Return Integration

| Return type | Condition | Inventory action | Approval |
| --- | --- | --- | --- |
| Sales Return | Sellable | Stock in ke warehouse yang<br>ditentukan | Normal/threshold based |
| Sales Return | Damaged | Masuk<br>damaged/quarantine, bukan<br>available | Supervisor bila diperlukan |
| Purchase Return | Normal | Stock out ke supplier | Mengacu receipt/purchase<br>return |
| Transfer Return / Reversal | Valid exception | Movement inverse melalui<br>dokumen baru | Supervisor/Manager |

- Nilai refund dan inventory disposition adalah dua keputusan berbeda; refund tidak otomatis berarti barang kembali available.

- Return item wajib memiliki source invoice/receipt bila workflow menuntut traceability.

- Condition code minimum: SELLABLE, DAMAGED, QUARANTINE; detail tambahan dikunci pada Business Rules.

## 13. Stock Opname Workflow

| Step | Actor | Action / System Result |
| --- | --- | --- |
| 01 | Supervisor | Membuat opname session untuk<br>branch/warehouse/scope SKU. |
| 02 | System | Snapshot book stock sebagai baseline<br>tanpa membekukan histori ledger. |
| 03 | Warehouse Counter | Menginput counted qty; blind count<br>direkomendasikan untuk kontrol. |
| 04 | System | Hitung variance = counted -<br>book_at_reconciliation. |
| 05 | Supervisor | Review variance, note, recount bila<br>perlu. |
| 06 | Approval | Variance melewati threshold<br>memerlukan manager/owner. |
| 07 | System | POST OPNAME_VARIANCE sebagai<br>ledger movement; tidak mengedit<br>balance langsung. |
| 08 | System | Session status menjadi POSTED/CLOSED<br>dan audit lengkap disimpan. |

<!-- Source PDF page 8 -->

## 14. Adjustment & Discrepancy Workflow

| Case | Action | Wajib dicatat |
| --- | --- | --- |
| Selisih opname | Adjustment dari approved opname | Reason, counted, book, variance,<br>approver |
| Barang rusak/hilang | Move ke damaged atau write-off | Condition, reason, evidence optional |
| Kesalahan input historis | Reversal source movement + repost<br>jika memungkinkan | Reference movement lama, alasan |
| Transfer kurang/lebih | Discrepancy case, receive actual,<br>resolution | Shipped qty, received qty, PIC kedua<br>sisi |
| Migration correction | Authorized adjustment dengan source<br>MIGRATION_FIX | Legacy reference dan sign-off |

## 15. Negative Stock Policy

### Default

Negative stock sebaiknya BLOCKED. Override hanya untuk role tertentu dengan reason dan approval, serta harus menghasilkan audit event khusus.

| Field | Value |
| --- | --- |
| Condition | System behavior |
| available_qty >= requested_qty | Proses normal. |
| available_qty < requested_qty, override tidak diizinkan | Block dan tampilkan shortage + warehouse alternatif bila<br>ada. |
| Override diizinkan | Create approval request; belum posting sampai approved. |
| Approved override | Posting dengan flag negative_override=true dan<br>monitoring exception. |
| Balance negatif ditemukan dari migration/legacy | Masuk exception report dan reconciliation task; bukan<br>dianggap normal. |

## 16. Min/Max Stock & Replenishment Signal

- Min stock dan max stock disimpan per SKU+warehouse, bukan global produk bila kebutuhan tiap cabang berbeda.

- Low Stock signal menggunakan available_qty, bukan hanya on_hand_qty, agar barang yang sudah reserved tidak dianggap bebas dijual.

- Reorder suggestion dapat memakai: max_stock - projected_available, tetapi purchase suggestion automation menjadi P1/P2 sesuai keputusan final.

- Alert wajib membedakan OUT_OF_STOCK, LOW_STOCK, NEGATIVE_STOCK, dan OVERSTOCK bila max stock digunakan.

<!-- Source PDF page 9 -->

## 17. Multi-Branch & Multi-Warehouse Rules

| Rule | Requirement |
| --- | --- |
| Balance isolation | Setiap saldo unik pada combination branch_id +<br>warehouse_id + sku_id. |
| Cross-branch visibility | Owner/manager dapat melihat agregat; user cabang hanya<br>scope yang diizinkan. |
| Cross-warehouse sale | Harus eksplisit memilih sumber stok atau dibuat<br>transfer/fulfillment workflow. |
| No silent sharing | Stok cabang lain tidak boleh otomatis dipakai tanpa<br>dokumen transfer/fulfillment. |
| Warehouse status | Inactive warehouse tidak menerima posting baru kecuali<br>authorized closing/migration. |

## 18. Unit Conversion

| Field | Value |
| --- | --- |
| Scenario | Rule |
| SKU dijual dalam unit base | Qty posting = qty transaksi. |
| Produk eceran / conversion SKU | Qty transaksi dikonversi ke base_qty menggunakan<br>conversion factor yang locked pada saat transaksi. |
| Conversion factor berubah | Tidak mengubah histori; transaksi lama menyimpan factor<br>snapshot. |
| Fractional quantity | Precision/rounding harus ditentukan per unit/SKU di<br>Business Rules. |
| Incompatible unit | Block posting. |

## 19. Inventory Cost & Valuation

| Area | Draft requirement |
| --- | --- |
| Cost source | Purchase receipt dan authorized cost adjustment menjadi<br>sumber nilai cost. |
| Method | Metode final: Moving Average direkomendasikan untuk<br>toko bangunan, tetapi harus dikunci bersama finance. |
| Sales COGS | COGS snapshot terbentuk pada stock issue/sale posting<br>sesuai metode costing. |
| Return cost | Return mengacu cost historis transaksi sumber atau policy<br>yang disepakati. |
| Transfer | Transfer antar warehouse tidak menciptakan profit;<br>carrying cost mengikuti rule company. |
| Valuation report | On-hand qty x unit cost per warehouse dan consolidated<br>company. |

<!-- Source PDF page 10 -->

## 20. Inventory Movement State Machine

| State | Makna | Allowed next |
| --- | --- | --- |
| DRAFT | Dokumen sumber belum final. | PENDING_APPROVAL, POSTED,<br>CANCELLED |
| PENDING_APPROVAL | Menunggu approval exception. | APPROVED, REJECTED, CANCELLED |
| APPROVED | Siap posting. | POSTED, CANCELLED |
| POSTED | Ledger telah terbentuk; immutable. | REVERSED |
| REVERSED | Dampak dikoreksi oleh movement<br>baru. | - |
| CANCELLED | Belum pernah posting stok. | - |

## 21. Reservation State Machine

| State | Makna | Trigger |
| --- | --- | --- |
| PENDING | Reservation disiapkan, belum<br>mengurangi available bila policy<br>demikian. | Order draft/approval |
| ACTIVE | Qty reserved dan available berkurang. | Order confirmed |
| PARTIALLY_CONSUMED | Sebagian qty sudah menjadi stock<br>issue. | Partial fulfillment |
| CONSUMED | Seluruh reserved qty sudah issued. | Fulfillment complete |
| RELEASED | Reservation dilepas manual/cancel. | Cancel/change |
| EXPIRED | Reservation melewati TTL/policy. | Scheduler/event |

<!-- Source PDF page 11 -->

## 22. Opname State Machine

| State | Makna |
| --- | --- |
| DRAFT | Scope opname disiapkan. |
| COUNTING | Counter menginput physical count. |
| REVIEW | Variance dihitung dan ditinjau. |
| PENDING_APPROVAL | Variance menunggu approval. |
| POSTED | Variance movement sudah masuk ledger. |
| CLOSED | Session selesai dan tidak dapat diedit. |
| CANCELLED | Session dibatalkan sebelum posting. |

## 23. Approval & Exception Paths

| Exception | Default action | Approver draft |
| --- | --- | --- |
| Negative stock override | Block + request | Manager Cabang / Owner |
| Large stock adjustment | Pending approval | Supervisor -> Manager berdasarkan<br>threshold |
| Non-order receipt | Pending approval bila policy<br>mewajibkan | Supervisor/Manager |
| Transfer discrepancy | Hold resolution | Supervisor kedua cabang / Manager |
| Opname variance besar | Pending approval | Manager/Owner |
| Write-off damaged/lost | Pending approval | Manager/Owner |
| Backdated inventory posting | Block atau high-level approval | Owner/Admin |

## 24. Concurrency & Idempotency

- Saat posting movement, system melakukan row/advisory lock pada balance SKU+warehouse yang terdampak atau memakai optimistic versioning yang menjamin tidak oversell.

- Semua POST endpoint inventory membawa idempotency key; retry request yang sama harus mengembalikan hasil pertama, bukan membuat movement baru.

- Available stock yang ditampilkan UI bersifat near-real-time; final validation wajib dilakukan lagi di server saat POST.

- Bulk import/opname harus diproses transactionally per logical batch dengan hasil sukses/gagal yang dapat direkonsiliasi.

## 25. Atomic Posting Rules

### Atomic boundary

Source document update + inventory_ledger + stock_balances + reservation consumption/release + audit event harus sukses bersama. Jika salah satu gagal, keseluruhan posting rollback.

<!-- Source PDF page 12 -->

| Field | Value |
| --- | --- |
| Operation | Atomic objects minimum |
| POS stock issue | sale status, reservation, ledger out, balance projection,<br>COGS snapshot, audit |
| Goods receipt | receipt status, ledger in, balance, PO received qty, cost<br>snapshot, audit |
| Transfer ship | transfer status, source ledger out, in-transit, source<br>balance, audit |
| Transfer receive | destination ledger in, in-transit close, destination balance,<br>transfer status, audit |
| Opname post | opname status, variance ledger, balance, approval ref,<br>audit |

## 26. Data Objects Minimum

| Object | Purpose / minimum fields |
| --- | --- |
| inventory_ledger | id, branch_id, warehouse_id, sku_id, movement_type,<br>qty_base, unit_cost, source_type, source_id, reversal_of,<br>posted_at, posted_by, idempotency_key |
| stock_balances | branch_id, warehouse_id, sku_id, on_hand, reserved, available,<br>damaged, in_transit, version, updated_at |
| inventory_reservations | id, source_type/id, warehouse_id, sku_id, qty, consumed_qty,<br>state, expires_at |
| stock_adjustments | header, reason, note, evidence, approval_state, lines<br>old/new/variance |
| stock_opnames | session scope, snapshot time, counter, reviewer, approval,<br>status |
| stock_opname_lines | sku, book_qty, counted_qty, variance, recount_qty, note |
| warehouse_stocks_config | min_stock, max_stock, allow_negative, reorder settings per<br>SKU+warehouse |
| inventory_cost_layers / cost_state | cost method dependent; current average/cost layer/history |

<!-- Source PDF page 13 -->

## 27. Integration & Dependency Map

| Module | Reads Inventory | Writes Inventory | Dependency |
| --- | --- | --- | --- |
| Product/SKU | SKU/unit/status | Tidak langsung | Master data harus valid. |
| Sales/POS | Available, price context | Reserve/issue/release | Final validation saat posting. |
| Purchasing | Current/incoming | Receipt, purchase return | PO/receipt status. |
| Transfer | Source available, destination | Transfer out/in | Branch & warehouse. |
| Delivery | Reserved/picked | Issue saat dispatch sesuai rule | Sales order/reservation. |
| Return | Original qty/cost | Return in/damaged/out | Source invoice/receipt. |
| Reporting | Ledger/balance/cost | Tidak | Read-only projection. |
| Audit | Movement metadata | Audit event | Semua mutation. |

## 28. Event Integration

| Event | Producer | Consumer |
| --- | --- | --- |
| inventory.reserved | Inventory | Sales, Delivery, Reporting |
| inventory.reservation_released | Inventory | Sales, Delivery |
| inventory.stock_issued | Inventory | Sales, Delivery, COGS, Reporting |
| inventory.stock_received | Inventory | Purchasing, Reporting |
| inventory.low_stock | Inventory | Dashboard, Purchasing/Replenishment |
| inventory.negative_detected | Inventory | Manager alert, Audit |
| inventory.transfer_shipped | Transfer/Inventory | Destination warehouse, Reporting |
| inventory.transfer_received | Transfer/Inventory | Source/destination, Reporting |
| inventory.opname_posted | Inventory | Audit, Reporting |

## 29. Error Handling

| Field | Value |
| --- | --- |
| Error | UI/System response |
| Insufficient available stock | Block, tampilkan available terbaru, opsi ganti<br>warehouse/qty. |
| Concurrent update conflict | Refresh balance dan minta user konfirmasi ulang; jangan<br>silent overwrite. |
| Duplicate posting | Return existing result by idempotency key. |
| Invalid unit conversion | Block dan arahkan ke master SKU/unit. |
| Source document already posted/cancelled | Block dengan reference status. |
| Approval expired/rejected | Block posting dan tampilkan reason. |
| Projection mismatch | Flag reconciliation; posting baru mengikuti ledger<br>truth/policy aman. |

<!-- Source PDF page 14 -->

## 30. Security & Audit Trail

- Audit minimum: actor, role, branch, warehouse, timestamp, source IP/session bila tersedia, old/new status, movement id, source document, approval ref, reason.

- User tidak boleh menghapus ledger POSTED. Soft delete juga tidak digunakan untuk ledger finansial/inventory posted.

- Export stok, adjustment, write-off, dan negative override harus dapat dilacak user dan waktunya.

- Permission minimum: inventory.view, inventory.receive, inventory.transfer, inventory.opname, inventory.adjust, inventory.writeoff, inventory.negative_override, inventory.cost.view.

## 31. Reporting Requirements

| Field | Value |
| --- | --- |
| Report | Minimum output |
| Stock Balance | SKU, warehouse, on-hand, reserved, available, damaged,<br>min/max, unit. |
| Stock Card / Ledger | Tanggal, movement, source, qty in/out, running balance,<br>actor. |
| Low/Out/Negative Stock | SKU, available, min/max, branch, warehouse, severity. |
| Transfer In Transit | Transfer code, source, destination, shipped, received,<br>outstanding, aging. |
| Opname Variance | Session, SKU, book, count, variance, value variance,<br>approver. |
| Adjustment & Write-off | Reason, qty, value, user, approval. |
| Inventory Valuation | Qty, unit cost, total value per warehouse/cabang/company. |
| Movement by Period | In/out by movement type with filters. |

<!-- Source PDF page 15 -->

## 32. Role Capability Matrix - Draft

| Capability | Kasir | Warehouse | Supervisor | Manager | Owner/Admin |
| --- | --- | --- | --- | --- | --- |
| View stock own<br>branch | Yes | Yes | Yes | Yes | Yes |
| Reserve from POS | Auto | - | - | - | - |
| Receive goods | No | Yes | Yes | Yes | Yes |
| Create transfer | No | Yes* | Yes | Yes | Yes |
| Receive transfer | No | Yes | Yes | Yes | Yes |
| Count opname | No | Yes | Yes | Yes | Yes |
| Approve opname<br>variance | No | No | Threshold | Yes | Yes |
| Manual adjustment | No | Request | Threshold | Yes | Yes |
| Negative override | No | No | Request | Threshold | Yes |
| View cost/valuation | No | Limited | Limited | Yes | Yes |

- Sesuai permission cabang dan kebijakan final.

## 33. Acceptance Checkpoint - Workflow Level

- Semua perubahan stok berasal dari source document atau authorized adjustment; tidak ada direct edit balance.

- Sistem dapat menjelaskan angka on-hand melalui inventory ledger yang dapat ditelusuri.

- Available stock konsisten dengan formula on-hand - reserved dan digunakan POS pada final validation.

- Retry/double-click tidak dapat membuat movement ganda.

- Ambil sendiri dan dikirim mempunyai trigger stock issue yang eksplisit.

- Goods receipt menambah stok hanya setelah POSTED.

- Transfer shipped membuat in-transit dan destination baru bertambah setelah received.

- Return sellable dan damaged menghasilkan disposition berbeda.

- Stock opname menghasilkan variance movement, bukan mengganti saldo secara diam-diam.

- Negative stock default blocked dan override selalu audited.

- Unit conversion snapshot menjaga histori transaksi tetap valid.

- Reporting balance/stock card dapat direkonsiliasi dengan ledger.

- Hak akses branch/warehouse mencegah user memanipulasi stok di lokasi yang tidak diotorisasi.

## 34. Open Decisions untuk Business Rules

| Field | Value |
| --- | --- |
| Decision | Opsi / pertanyaan yang harus dikunci |
| Timing reservation | Saat order confirmed, invoice posted, atau saat picking?<br>Rekomendasi: delivery reserve saat confirmed. |
| Reservation expiry | Ada TTL otomatis? Berapa lama untuk order unpaid/hold? |
| Delivery stock issue | Saat picking, dispatch, atau delivery complete? Rekomendasi:<br>dispatch. |
| Negative stock | Apakah owner boleh override semua SKU atau hanya kondisi<br>tertentu? |

<!-- Source PDF page 16 -->

| Field | Value |
| --- | --- |
| Decision | Opsi / pertanyaan yang harus dikunci |
| Opname freeze | Full warehouse freeze, per-SKU freeze, atau snapshot +<br>concurrency handling? |
| Adjustment threshold | Batas qty/value untuk approval supervisor/manager/owner. |
| Receipt tolerance | Berapa % over/under PO yang boleh tanpa approval? |
| Transfer discrepancy | Siapa menanggung selisih dan kapan ledger final diselesaikan? |
| Cost method | Moving Average vs FIFO/other; perlu disepakati<br>finance/accounting. |
| Rounding | Precision qty per unit dan rule fractional unit. |
| Min/max stock | Manual per warehouse atau boleh auto-suggestion dari histori? |
| Damaged stock | Warehouse quarantine terpisah atau bucket status dalam<br>warehouse yang sama? |

## 35. Exit Criteria Modul Inventory

- Workflow, state machine, movement types, roles, dan integration points disetujui stakeholder operasional.

- Open decisions telah dipindahkan ke dokumen Business Rules dengan owner keputusan masing-masing.

- Tidak ada konflik dengan workflow Sales/POS dan Payment & Piutang yang sudah disusun.

- Terminologi SKU, warehouse, branch, on-hand, reserved, available, in-transit, damaged digunakan konsisten di seluruh sistem.

- Inventory siap menjadi input untuk Lock Database setelah seluruh Business Rules lintas modul selesai.

## 36. Status Dokumen dan Next Step

| Field | Value |
| --- | --- |
| Versi | v0.1 |
| Status | Draft for Review |
| Tahap saat ini | Workflow per Modul - Inventory |
| Belum dikunci | Timing reservation/issue, negative override,<br>tolerance, costing, rounding, approval threshold |
| Modul berikutnya | Workflow Transfer Antar Cabang |
| Urutan lanjutan | Transfer Antar Cabang -> Purchasing -> Delivery -><br>Return -> Daily Cash -> Reporting -> Master<br>Data/Admin |

### Checkpoint

Dokumen ini mendefinisikan bagaimana stok bergerak. Business Rules berikutnya akan mengunci angka, toleransi, permission detail, dan kebijakan exception. Database/API belum boleh dianggap final sebelum tahap Business Rules selesai.
