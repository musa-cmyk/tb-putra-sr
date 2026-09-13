# Workflow per Modul v0.1 - Sales / POS

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `03-A-Workflow_Per_Modul_v0.1_Sales_POS_TB_Putra_SR.pdf`
- Source pages: 10
- Source SHA256: `D33DD9CDDDF5E94CB41BDE7D31AA76BC7A889917DD71CFF3B6FB704A851BE81D`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

TB. Putra SR Unified Retail & Distribution System | Status: Draft for Review

| Dokumen | Workflow per Modul v0.1 - Sales/POS |
| --- | --- |
| Sistem | TB. Putra SR Unified Retail & Distribution System |
| Basis keputusan | Feature Matrix Detail v0.1 |
| Tujuan tahap | Mengunci alur operasional sebelum Business Rules dan<br>Database Lock |
| Status | DRAFT - Belum dianggap locked |

Prinsip desain POS bukan modul yang berdiri sendiri. Satu transaksi penjualan harus konsisten menghubungkan customer, SKU, harga, stok, pembayaran, piutang, kas, delivery, retur, audit, dan laporan.

## 1. Tujuan dan Ruang Lingkup

- Mendefinisikan workflow end-to-end transaksi penjualan dari awal kasir membuka POS sampai transaksi selesai dan dapat dicetak/dilacak.

- Menetapkan titik validasi, approval, perubahan status, pembentukan dokumen, dan dampak stok/keuangan.

- Menggabungkan kekuatan UX POS Toqoo dengan kontrol operasional RootScripts dan arsitektur sistem baru.

- Menjadi input langsung untuk tahap Business Rules, Database Lock, API Lock, Wireframe, Acceptance Criteria, dan PRD Final.

## 2. Aktor dan Tanggung Jawab

| Role | Tugas di workflow Sales/POS | Batasan utama |
| --- | --- | --- |
| Kasir | Membuat transaksi, memilih customer,<br>menambah item, memilih metode bayar,<br>menyelesaikan transaksi, mencetak nota. | Tidak boleh melewati batas harga/discount<br>tanpa approval. |
| Sales | Menjadi pemilik relasi penjualan/customer<br>dan referensi komisi/analitik. | Tidak wajib menjadi pengguna POS aktif<br>pada semua transaksi. |
| Supervisor | Memberi approval operasional: discount<br>tertentu, void, return, override terbatas. | Semua approval tercatat. |
| Manager Toko/Cabang | Mengawasi transaksi cabang, harga khusus,<br>credit override, dan exception stok. | Scope cabang. |
| Owner/Admin Pusat | Akses lintas cabang, konfigurasi kebijakan,<br>audit, dan laporan global. | Tidak digunakan sebagai akun kasir harian. |
| Warehouse/Pengiriman | Menangani fulfillment "Dikirim", picking,<br>delivery, dan konfirmasi. | Tidak mengubah nilai invoice. |
| Finance/AR | Menangani piutang, pembayaran susulan,<br>refund tertentu, rekonsiliasi. | Tidak mengubah item invoice setelah<br>finalized. |

## 3. Preconditions

- User telah login dan memiliki permission untuk cabang serta counter/kasir aktif.

- Kas harian sudah dibuka apabila metode pembayaran tunai digunakan.

<!-- Source PDF page 2 -->

- Master product/SKU, unit, harga, customer, warehouse, sales, dan payment method tersedia.

- Cabang dan warehouse source telah aktif.

- Inventory balance tersedia; sistem mengetahui on-hand, reserved, dan available stock.

- Kebijakan minimum price, discount, credit limit, negative stock, dan approval telah dikonfigurasi.

## 4. Main Workflow - Happy Path

| # | Aktivitas | Actor | Perilaku Sistem / Output | Status |
| --- | --- | --- | --- | --- |
| 1 | Open POS | Kasir | Sistem memuat branch,<br>warehouse, cash session,<br>daftar SKU, kategori, harga<br>dan available stock. | POS_READY |
| 2 | Pilih customer | Kasir | Cash customer dapat<br>dipilih; customer terdaftar<br>membawa term, credit<br>limit, alamat, deposit, sales<br>default. | CUSTOMER_SELECTED |
| 3 | Cari/scan produk | Kasir | SKU dicari berdasarkan<br>nama, SKU, alias atau<br>barcode. | ITEM_SELECTED |
| 4 | Atur item | Kasir | Pilih warehouse/SKU, qty,<br>unit, harga jual, discount<br>item, bonus flag bila<br>diizinkan. | CART_UPDATED |
| 5 | Validasi harga & stok | System | Cek min price, permission<br>discount, available stock,<br>status SKU. Exception<br>menghasilkan<br>approval/block. | CART_VALIDATED |
| 6 | Pilih fulfillment | Kasir | Ambil Sendiri atau<br>Dikirim. Jika Dikirim,<br>minta delivery date dan<br>data penerima/alamat. | FULFILLMENT_SET |
| 7 | Lengkapi transaksi | Kasir | Tanggal, sales, tax/non-tax,<br>PO/SO, catatan transaksi. | CHECKOUT_READY |
| 8 | Pilih payment | Kasir | Cash/Transfer/Card/QRIS/<br>Piutang/Deposit/Giro atau<br>split payment. | PAYMENT_ALLOCATED |
| 9 | Final validation | System | Cek total payment, credit<br>limit, stock reservation,<br>cash session, approval<br>pending, mandatory fields. | READY_TO_POST |
| 10 | Post transaction | System | Generate invoice,<br>payment/AR, stock<br>movement/reservation,<br>cash movement, audit<br>event. | POSTED |
| 11 | Fulfillment | System/Warehouse | Pickup -> selesai; Delivery<br>-> buat delivery order dan<br>picking queue. | FULFILLMENT_PENDING/<br>DONE |
| 12 | Print/Share | Kasir | Thermal 58/80mm, A5,<br>PDF, surat jalan sesuai<br>kebutuhan. | DOCUMENTED |

<!-- Source PDF page 3 -->

## 5. Swimlane Operasional

| Lane | Urutan |
| --- | --- |
| Kasir | Buka POS -> pilih customer -> tambah item -> checkout -> payment<br>-> proses -> cetak |
| System | Load policy -> validasi SKU/harga/stok -> hitung total -> validate<br>payment -> post invoice -> emit events |
| Supervisor/Manager | Menerima approval hanya ketika ada exception: price, discount,<br>stock, credit, void. |
| Inventory | Reserve/consume stok sesuai tahap; tidak boleh update stok<br>melalui field manual tanpa ledger. |
| Finance | Membentuk cash movement/payment/receivable; transaksi<br>piutang membentuk saldo AR. |
| Warehouse/Delivery | Hanya aktif jika fulfillment = Dikirim; buat picking dan delivery<br>document. |

## 6. Subflow A - Customer Selection

1. Default POS menampilkan Customer = Cash/Umum agar transaksi cepat tetap dimungkinkan.

2. Kasir dapat membuka panel Pilih Pelanggan, search berdasarkan nama/telepon/alias, atau menambah customer baru jika memiliki izin.

3. Saat customer dipilih, sistem memuat tipe customer, payment term, credit limit, alamat default, deposit balance, sales terkait, dan status aktif/blokir.

4. Customer blocked atau melebihi credit policy tidak dapat memakai piutang tanpa approval.

5. Perubahan customer setelah item masuk diperbolehkan selama transaksi belum diposting; sistem harus menghitung ulang price policy jika pricing berbeda per customer.

Keputusan desain RootScripts membedakan member/client, sedangkan sistem baru memakai satu entitas Customer dengan tipe customer. Ini mengurangi duplikasi dan memudahkan piutang/deposit.

## 7. Subflow B - Product Search, SKU, Unit & Barcode

| Aspek | Workflow final | Pri |
| --- | --- | --- |
| Search | Nama produk, SKU, alias, barcode. | P0 |
| Kategori | Filter kategori untuk browsing cepat. | P0 |
| Barcode | Scan langsung menambah SKU bila unique.<br>Jika multiple unit/SKU, tampilkan selector. | P0 |
| Produk Induk/Eceran | Product parent tidak ditransaksikan;<br>transaksi selalu pada SKU yang memiliki<br>unit/konversi. | P0 |
| Warehouse | POS membaca warehouse default cabang;<br>override hanya role tertentu. | P0 |
| Stock display | Tampilkan available stock, bukan hanya on-<br>hand. | P0 |
| Out of stock | Default block. Override hanya jika policy<br>mengizinkan pre-order/negative stock. | P0 |

<!-- Source PDF page 4 -->

## 8. Subflow C - Cart, Qty, Price, Discount & Bonus

| Komponen | Rule workflow |
| --- | --- |
| Qty | Tidak boleh 0 atau negatif. Decimal diizinkan berdasarkan<br>unit/SKU. |
| Price | Default harga standar/customer price. Kasir dapat edit hanya<br>sesuai permission. |
| Minimum price | Jika harga efektif < minimum price, transaksi masuk approval;<br>tidak langsung diposting. |
| Item discount | Dapat Rp atau %. Batas mengikuti role/policy. |
| Invoice discount | Diterapkan setelah item discount; tetap mengikuti policy. |
| Bonus item | Item dapat ditandai bonus; nilai jual = 0 atau policy promo,<br>tetapi stok tetap berkurang. |
| Remove item | Sebelum posting boleh; setelah posting harus melalui<br>void/return. |
| Hold cart | Cart dapat disimpan sebagai draft/queue tanpa mengurangi<br>on-hand; reservation policy ditentukan Business Rules. |

## 9. Subflow D - Fulfillment: Ambil Sendiri vs Dikirim

| Field | Value |
| --- | --- |
| Mode | Workflow |
| Ambil Sendiri | Tidak membuat delivery order. Setelah invoice posted dan stok<br>consumed, transaksi fulfillment dianggap selesai. |
| Dikirim | Wajib tanggal pengiriman, nama penerima, telepon, alamat;<br>optional biaya tambahan/driver sesuai tahap berikutnya. |
| Dikirim | Membuat Delivery Order setelah sales posted. Delivery mengambil<br>referensi invoice dan item outstanding. |
| Partial delivery | Dukungan P1; invoice boleh memiliki beberapa delivery sampai<br>qty terpenuhi. |
| Surat jalan | Dicetak dari Delivery Order, bukan dari cart sementara. |
| Stock | Pada model default, stok keluar saat invoice diposting atau saat<br>delivery dispatch - keputusan final dikunci di Business Rules.<br>Sistem harus konsisten hanya memakai satu model. |

## 10. Subflow E - Payment & Piutang

| Field | Value |
| --- | --- |
| Metode | Dampak sistem |
| Tunai | Membuat payment + cash movement. Cash session wajib<br>OPEN. |
| Transfer Bank | Membuat payment dengan bank account/reference optional;<br>tidak masuk physical cash. |
| Card/EDC | Membuat non-cash payment; fee dapat dicatat bila diperlukan. |
| QRIS | Non-cash payment; reference/settlement ID optional pada<br>MVP. |
| Deposit | Mengurangi saldo deposit customer dan membuat deposit<br>ledger entry. |
| Giro | Mencatat instrumen giro; status settlement dapat menjadi<br>workflow lanjutan. |

<!-- Source PDF page 5 -->

| Field | Value |
| --- | --- |
| Metode | Dampak sistem |
| Piutang | Membentuk receivable dengan due date/payment term. Credit<br>limit divalidasi. |
| Split payment | Satu invoice dapat memiliki beberapa payment allocations<br>dan/atau residual receivable. |
| Kembalian | Hanya relevan tunai; refund/change dihitung sistem dan<br>masuk cash movement sesuai desain kas. |
| Invariant pembayaran<br>SUM(payment.amount) + receivable_amount = invoice.grand_total. Transaksi tidak dapat POST bila nilai tidak balance,<br>kecuali explicit rounding rule. |  |

## 11. Final Validation Checklist sebelum POST

| Area | Validasi |
| --- | --- |
| User & Scope | User aktif, branch/warehouse valid, permission create sale. |
| Cash Session | Wajib open jika ada cash component. |
| Customer | Aktif; policy credit valid jika piutang. |
| Item | Semua SKU aktif, qty valid, unit valid. |
| Price | Tidak melanggar minimum price tanpa approval. |
| Discount | Dalam limit atau sudah disetujui. |
| Stock | Available stock cukup atau sudah mendapat approved<br>override. |
| Payment | Allocation balance dengan grand total. |
| Fulfillment | Mandatory field delivery lengkap bila Dikirim. |
| Approval | Tidak ada approval pending. |
| Idempotency | Checkout request memiliki idempotency key untuk mencegah<br>double invoice. |
| Concurrency | Stock/harga/customer credit diperiksa ulang pada saat commit. |

## 12. Posting Transaction - Atomic Commit

- Generate sales/invoice header dan item detail.

- Generate payment records untuk setiap metode bayar.

- Generate receivable record jika masih ada saldo piutang.

- Generate cash movement untuk komponen yang memengaruhi kas harian.

- Generate inventory ledger / stock reservation-consumption sesuai policy yang telah dikunci.

- Generate delivery order apabila fulfillment = Dikirim.

- Generate audit event dan link ke approval yang digunakan.

- Generate document number dengan sequence cabang yang tidak boleh duplicate.

- Commit seluruh perubahan dalam satu transaksi database; bila satu bagian gagal, semuanya rollback.

## 13. Status / State Machine

| Status | Makna |
| --- | --- |
| DRAFT | Cart sedang dibuat; belum menjadi transaksi finansial. |

<!-- Source PDF page 6 -->

| Status | Makna |
| --- | --- |
| PENDING_APPROVAL | Ada exception yang membutuhkan approval. |
| READY_TO_POST | Semua validasi lulus. |
| POSTED | Invoice resmi terbentuk. |
| FULFILLMENT_PENDING | Invoice posted dan menunggu delivery/pickup handling. |
| PARTIALLY_DELIVERED | Sebagian qty telah dikirim. |
| COMPLETED | Penjualan dan fulfillment selesai. |
| VOIDED | Transaksi dibatalkan melalui workflow void yang sah. |
| RETURNED_PARTIAL | Sebagian item diretur. |
| RETURNED_FULL | Seluruh transaksi diretur. |
| CANCELLED_DRAFT | Draft dibatalkan sebelum posting. |

## 14. Exception & Approval Paths

| Exception | Workflow |
| --- | --- |
| Harga < Minimum | Block checkout -> request approval -> approver review -><br>approve/reject -> revalidate. |
| Discount > Limit Kasir | Request approval dengan nilai sebelum/sesudah discount. |
| Stok tidak cukup | Default block. Jika negative-stock/preorder policy ada, perlu<br>approval sesuai level. |
| Credit limit terlampaui | Piutang tidak dapat diposting tanpa approval manager/owner. |
| Customer blocked | Block; hanya role tertentu dapat unblock melalui master customer,<br>bukan di POS. |
| Cash session closed | Cash payment tidak dapat diposting; buka kas atau pilih metode<br>non-cash. |
| Price berubah saat checkout | System revalidate; tampilkan perubahan dan minta konfirmasi<br>jika berdampak. |
| Duplicate submit | Idempotency key mengembalikan hasil transaksi pertama, tidak<br>membuat invoice baru. |

## 15. Void, Cancel & Return Handoff

| Aksi | Prinsip |
| --- | --- |
| Cancel Draft | Sebelum POST. Tidak ada dokumen finansial; audit event ringan. |
| Void Sale | Setelah POST. Tidak delete row. Buat void transaction/reversal,<br>restore stock/payment sesuai rule dan wajib approval. |
| Return | Digunakan bila barang dikembalikan setelah transaksi sah;<br>referensi invoice/item, kondisi barang, nilai retur dan refund<br>method. |
| Edit Posted Sale | Dilarang edit langsung. Gunakan void + re-create atau<br>return/adjustment sesuai kasus. |

## 16. Print & Document Output

| Output | Rule |
| --- | --- |
| Thermal 58/80mm | Receipt ringkas untuk kasir. |

<!-- Source PDF page 7 -->

| Output | Rule |
| --- | --- |
| Nota A5 | Nota lengkap dengan customer, item, payment/piutang,<br>sales/kasir. |
| PDF | Dokumen digital/share/arsip. |
| Surat Jalan | Hanya untuk delivery; reference invoice dan delivery order. |
| Dot Matrix / Inkjet | Tetap didukung selama hardware cabang masih digunakan. |
| Reprint | Harus diberi audit trail; document number tidak berubah. |

## 17. Data Objects yang Disentuh

| Field | Value |
| --- | --- |
| Entitas | Peran |
| users / roles / permissions | validasi actor & authority |
| branches / warehouses | scope transaksi & stok |
| customers | customer, term, credit, deposit, alamat |
| products / product_skus / units | item transaksi |
| prices / price_history | harga jual & minimum price |
| sales / sale_items | invoice utama |
| payments | alokasi pembayaran |
| receivables | piutang invoice |
| cash_sessions / cash_movements | kas harian |
| inventory_ledger / stock_balances | dampak stok |
| delivery_orders / delivery_items | fulfillment dikirim |
| approvals | approval exception |
| audit_events | jejak tindakan |
| print_logs | reprint dan jenis dokumen |

## 18. Event / Integration Contract Awal

| Event | Trigger |
| --- | --- |
| sale.draft.created | Cart disimpan sebagai draft. |
| sale.approval.requested | POS meminta approval. |
| sale.posted | Invoice resmi dibuat. |
| payment.recorded | Payment berhasil direkam. |
| receivable.created | Saldo piutang terbentuk. |
| inventory.stock.changed | Stok/reservation berubah. |
| delivery.created | Delivery order dibuat. |
| sale.voided | Sale direversal. |
| sale.returned | Return berhasil diposting. |
| document.printed | Dokumen dicetak/reprint. |

<!-- Source PDF page 8 -->

## 19. Audit Requirements

- Catat user, role, branch, device/session, timestamp, action, entity ID, nilai sebelum/sesudah, dan reason bila tersedia.

- Approval menyimpan requester, approver, policy yang dilanggar, nilai threshold, komentar, waktu, hasil.

- Reprint, void, return, price override, discount override, negative stock override, dan credit override wajib audit.

- Audit event tidak boleh dapat dihapus melalui UI operasional.

## 20. Role Capability Matrix - Sales/POS

| Capability | Kasir | Supervisor | Manager | Owner/Admin |
| --- | --- | --- | --- | --- |
| Open POS | ✅ | ✅ | ✅ | ✅ |
| Create Sale | ✅ | ✅ | ✅ | ✅ |
| Edit Price dalam limit | ⚠️ | ✅ | ✅ | ✅ |
| Below minimum price | Request | Approve | Approve | Approve |
| Discount override | Request | Approve | Approve | Approve |
| Use Piutang | Sesuai policy | ✅ | ✅ | ✅ |
| Credit override | ❌ | Request | Approve | Approve |
| Negative stock override | ❌ | Request | Approve | Approve |
| Void posted sale | Request | Approve | Approve | Approve |
| Reprint receipt | ✅ + audit | ✅ + audit | ✅ + audit | ✅ + audit |
| Cross-branch sale | ❌ | ❌/policy | Sesuai scope | ✅ |

## 21. Error Handling & Recovery

| Field | Value |
| --- | --- |
| Kasus | Respons Sistem |
| Network lost before POST | Cart disimpan lokal/session bila memungkinkan; belum ada<br>invoice. |
| Timeout saat POST | Client tidak retry buta; query by idempotency key untuk<br>mengetahui apakah invoice sudah tercipta. |
| Printer gagal | Transaction tetap posted; user dapat reprint. Kegagalan printer<br>tidak rollback sale. |
| Payment gateway/QRIS gagal | Sale belum posted atau payment status pending sesuai integration<br>rule. |
| Stock conflict | Revalidate quantity; tampilkan available terbaru. |
| Approval expired | Minta approval ulang; jangan reuse approval yang tidak sesuai<br>nilai terbaru. |
| Database partial failure | Atomic rollback; tidak boleh ada invoice tanpa ledger/payment<br>terkait. |

## 22. Non-Functional Requirements khusus POS

| Area | Target |
| --- | --- |
| Performance | Search/filter item terasa instan; target API umum < 1 detik pada<br>LAN/internet normal. |
| Reliability | POST transaksi idempotent dan transactional. |
| Usability | Keyboard/barcode friendly; minim klik untuk transaksi tunai<br>sederhana. |

<!-- Source PDF page 9 -->

| Area | Target |
| --- | --- |
| Responsive | Optimal desktop kasir; tablet usable; mobile bukan prioritas utama<br>POS. |
| Security | RBAC, branch scope, approval, session timeout, audit. |
| Offline | Belum diwajibkan v0.1; bila dibutuhkan harus menjadi desain<br>khusus, bukan cache sederhana. |
| Localization | Bahasa Indonesia/English menggunakan i18n menyeluruh; bukan<br>hanya label sebagian. |

## 23. Acceptance Checkpoints untuk Tahap Workflow

- Transaksi tunai sederhana dapat selesai tanpa approval dalam satu alur yang pendek.

- Transaksi piutang membentuk AR dan mematuhi term/credit limit.

- Split payment dapat menutup invoice secara balance.

- Harga di bawah minimum/discount di atas limit tidak dapat lolos tanpa approval.

- Stok tidak berubah melalui operasi langsung di POS; semua dampak melalui ledger/state yang konsisten.

- Fulfillment Dikirim otomatis membuat workflow delivery tanpa input ulang customer/item.

- Void dan return tidak menghapus histori transaksi.

- Semua action berisiko memiliki audit trail.

- Duplicate submit tidak menghasilkan invoice ganda.

- Output thermal/A5/PDF/surat jalan memiliki sumber data yang sama.

## 24. Open Decisions untuk Tahap Business Rules

| ID | Keputusan yang Harus Dikunci | Status |
| --- | --- | --- |
| BR-SAL-01 | Batas discount kasir/supervisor/manager<br>per % atau nominal. | Belum locked |
| BR-SAL-02 | Siapa boleh edit harga dan berapa batas<br>deviasi. | Belum locked |
| BR-SAL-03 | Apakah stok berkurang saat invoice POST<br>atau saat delivery dispatch untuk transaksi<br>Dikirim. | Critical |
| BR-SAL-04 | Apakah hold cart melakukan stock<br>reservation dan berapa lama expiry. | Belum locked |
| BR-SAL-05 | Negative stock: selalu block atau allow pada<br>tipe item/customer tertentu. | Critical |
| BR-SAL-06 | Credit limit/overdue policy customer. | Critical |
| BR-SAL-07 | Pembulatan nominal invoice/payment. | Belum locked |
| BR-SAL-08 | Tax/non-tax implementation dan<br>kebutuhan faktur pajak. | Belum locked |
| BR-SAL-09 | Split payment kombinasi yang diizinkan. | Belum locked |
| BR-SAL-10 | Void window dan level approval<br>berdasarkan waktu/nominal. | Belum locked |
| BR-SAL-11 | Nomor invoice per cabang: format dan<br>reset sequence. | Belum locked |
| BR-SAL-12 | Offline POS diperlukan atau tidak. | Decision needed |

<!-- Source PDF page 10 -->

## 25. Workflow Scenarios untuk Uji Desain

| Kode | Skenario | Fokus Uji |
| --- | --- | --- |
| S01 | Cash customer, 1 item, tunai, ambil sendiri | Happy path minimum clicks. |
| S02 | Customer terdaftar, 5 item, transfer + cash | Split payment. |
| S03 | Customer proyek, piutang 30 hari | Credit/AR. |
| S04 | Harga di bawah minimum | Approval. |
| S05 | Discount besar | Approval. |
| S06 | Stok tidak cukup | Block/override. |
| S07 | Dikirim sebagian | Delivery + partial delivery. |
| S08 | Void setelah bayar tunai | Reversal cash + stock. |
| S09 | Return sebagian | Return + refund + stock disposition. |
| S10 | Double-click Proses / timeout | Idempotency. |
| S11 | Printer gagal setelah POST | Reprint without duplicate sale. |
| S12 | Customer melebihi credit limit | Approval/block. |

## 26. Definition of Done - Workflow Sales/POS v0.1

- Semua actor, trigger, happy path, exception path, approval point, status dan side-effect telah didefinisikan.

- Tidak ada fitur utama pada Feature Matrix Sales/POS yang kehilangan tempat di workflow.

- Open decision sudah dipisahkan jelas ke Business Rules, sehingga workflow tidak mencampur keputusan yang belum disepakati.

- Dokumen ini dapat digunakan langsung untuk menyusun Business Rules Sales/POS v0.1.

Tahap berikutnya Setelah Workflow Sales/POS disetujui, lanjutkan Workflow Payment & Piutang, kemudian Inventory, Transfer Antar Cabang, Purchasing, Delivery, Return, Daily Cash, Reporting, dan Master Data/Admin. Setelah workflow seluruh modul selesai, baru masuk Business Rules. End of Document - Workflow per Modul v0.1 / Sales-POS
