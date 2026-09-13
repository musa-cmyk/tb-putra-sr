# PRD Final v0.1

## TB Putra SR Unified Retail & Distribution System

**Status:** IMPLEMENTATION-READY BASELINE — nilai `CONFIG` wajib disahkan sebelum pilot  
**Tanggal:** 11 September 2026  
**Pemilik produk:** TB Putra SR  
**Cakupan:** Sistem operasional terpadu multi-cabang untuk retail dan distribusi bahan bangunan  
**Dokumen ini menggantikan:** Tidak ada; dokumen ini mengikat dan mengarahkan artefak v0.1 yang telah dikunci  

---

## 1. Document Control

| Field | Nilai |
|---|---|
| Document ID | PRD-TBPSR-001 |
| Versi | v0.1 Final Baseline |
| Klasifikasi | Product and implementation specification |
| Bahasa utama | Bahasa Indonesia; istilah kontrak teknis mengikuti dokumen Lock |
| Status keputusan | `LOCKED`, `CONFIG`, `OUT OF SCOPE`, atau `TBD-TECH` |
| Perubahan setelah lock | Wajib melalui change request dan impact analysis |
| Dokumen pendamping AI | `AI_CONTEXT.md` |

### 1.1 Makna status

| Status | Arti |
|---|---|
| `LOCKED` | Wajib diimplementasikan sesuai kontrak dan tidak boleh diubah diam-diam. |
| `CONFIG` | Perilaku dan struktur sudah dikunci, tetapi nilainya harus disimpan sebagai konfigurasi efektif bertanggal. |
| `OUT OF SCOPE` | Tidak termasuk release v0.1. Tidak boleh ditambahkan tanpa change request. |
| `TBD-TECH` | Keputusan teknologi belum ditetapkan; tidak boleh mengubah kontrak produk, data, API, atau acceptance. |

## 2. Ringkasan Eksekutif

TB Putra SR membutuhkan satu sistem operasional yang menyatukan penjualan, pembayaran, piutang, persediaan, transfer antar cabang, pembelian, pengiriman, retur, kas harian, pelaporan, serta administrasi. Sistem baru menggabungkan kedalaman proses RootScripts dengan pola transaksi Toqoo yang lebih mudah digunakan, tetapi tidak menyalin menu kedua aplikasi secara mentah.

Produk ini dibangun sebagai satu sumber data lintas cabang. Setiap perubahan stok dan nilai finansial harus berasal dari transaksi canonical yang dapat ditelusuri. Transaksi yang telah diposting tidak diedit atau dihapus; koreksi memakai void, reversal, return, adjustment, atau compensating transaction. Akses selalu merupakan irisan permission, company, branch, warehouse, counter, assignment, state, dan approval policy.

Baseline v0.1 terdiri dari:

- 119 kemampuan pada Feature Matrix: 85 `P0`, 31 `P1`, dan 3 `P2`.
- 10 domain operasional utama, termasuk Transfer Antar Cabang sebagai domain tersendiri.
- 91 tabel PostgreSQL-compatible yang telah didefinisikan pada Lock Database.
- 116 endpoint eksplisit ditambah pola CRUD master pada `/api/v1`.
- 47 layar terinventarisasi; 25 layar mempunyai wireframe detail.
- 242 acceptance criteria executable dan 18 release gates.

PRD ini tidak menyalin seluruh field, payload, atau skenario pengujian. Ia menentukan tujuan, batas produk, kebutuhan fungsional, dependency, kualitas, dan release gate; detail implementasi tetap berada pada artefak lock yang dirujuk.

## 3. Source of Truth dan Aturan Konflik

### 3.1 Otoritas berdasarkan jenis keputusan

| Jenis keputusan | Sumber authoritative |
|---|---|
| Scope produk, tujuan, prioritas, release gate | `08-prd/PRD_FINAL.md` |
| Hasil yang harus lulus dan bukti pengujian | `07-acceptance-criteria/08-Acceptance Criteria v0.1 TB Putra SR.md` |
| Layar, route, responsivitas, state UI, dan screen-action mapping | `06-wireframe/07-Wireframe v0.1 TB Putra SR.md` |
| Endpoint, payload, permission, error, event, idempotency | `05-api/06-Lock API v0.1 TB Putra SR.md` |
| Tabel, field, relasi, constraint, index, ledger, dan state catalog | `04-database/05-Lock Database v0.1 TB Putra SR.md` |
| Perilaku bisnis, invariant, approval, dan rule precedence | `03-business-rules/04-Business_Rules_v0.1_TB_Putra_SR.md` |
| Urutan operasional dan handoff antaraktor | `02-workflows/*.md` |
| Keberadaan fitur, prioritas asal, dan dependency | `01-feature-matrix/02-Feature Matrix and System Blueprint v0.1 TB Putra SR.md` |
| Alasan keputusan awal | `00-decision/01-Decision_Draft_v0.1_TB_Putra_SR.md` |

### 3.2 Protokol konflik

1. Gunakan dokumen yang paling spesifik dan sudah `LOCKED` untuk jenis keputusan tersebut.
2. Security, legal/period lock, server authorization, ledger integrity, dan immutable audit tidak dapat dikalahkan oleh konfigurasi atau desain UI.
3. `CONFIG` tidak boleh diubah menjadi konstanta tersembunyi atau asumsi developer.
4. Jika dua artefak locked benar-benar bertentangan, hentikan bagian implementasi yang terdampak, buat conflict record, dan ajukan change request.
5. Tidak ada screenshot, mock, komentar kode, atau prompt yang boleh mengubah kontrak locked tanpa pembaruan dokumen.

## 4. Latar Belakang dan Masalah

Kondisi awal memperlihatkan kemampuan operasional tersebar antara RootScripts dan Toqoo. RootScripts lebih kuat pada cabang, gudang, mutasi, penerimaan, dan pengiriman; Toqoo lebih kuat pada POS, customer, produk, pembayaran, retur, kas, dan kemudahan interaksi. Pemisahan tersebut menimbulkan risiko data ganda, status yang tidak sinkron, stok yang sulit direkonsiliasi, transaksi finansial tanpa rantai bukti lengkap, serta menu yang mengikuti struktur aplikasi lama alih-alih workflow bisnis.

Masalah yang harus diselesaikan:

- Tidak ada satu sumber kebenaran lintas POS, stok, harga, customer, pembayaran, dan laporan.
- Stok berisiko berubah tanpa movement canonical atau menjadi negatif tanpa kontrol.
- Penjualan, pembayaran, fulfillment, dan delivery dapat dianggap sebagai satu status padahal lifecycle-nya berbeda.
- Mutasi keluar dan masuk dapat tidak berpasangan.
- Receipt, supplier invoice, payable, dan pembayaran supplier dapat bercampur.
- Return request, penerimaan fisik, disposition, dan refund dapat terjadi tanpa pemisahan yang dapat diaudit.
- Kas harian dan kanal non-tunai sulit direkonsiliasi per kasir/counter/shift.
- Hak akses berbasis menu tidak cukup melindungi uang, stok, dan data sensitif.
- Laporan dapat menghasilkan arti angka yang berbeda dan tidak dapat drill-down ke transaksi sumber.

## 5. Visi Produk

Menyediakan platform operasional TB Putra SR yang cepat untuk pengguna toko, kuat dalam kontrol stok dan uang, native multi-cabang, serta menghasilkan jejak transaksi yang dapat direkonstruksi dari layar sampai dokumen, ledger, approval, audit, dan laporan.

## 6. Goals dan Success Criteria

### 6.1 Goals

| ID | Goal | Indikator keberhasilan |
|---|---|---|
| G-01 | Menyatukan operasi cabang dan pusat | Semua transaksi membawa company dan scope operasional yang valid. |
| G-02 | Menjamin integritas stok | Saldo dapat direkonsiliasi ke inventory ledger dengan zero difference. |
| G-03 | Menjamin integritas uang | Payment, AR, AP, deposit, dan cash dapat ditelusuri ke dokumen sumber dan posting. |
| G-04 | Mempercepat transaksi kasir | Alur POS mendukung keyboard/barcode pada viewport minimum 1024x768. |
| G-05 | Mengendalikan pengecualian | Harga minimum, kredit, adjustment, discrepancy, refund, dan variance menggunakan approval serta reason. |
| G-06 | Mendukung operasi multi-cabang | Transfer, laporan konsolidasi, dan scope cabang tersedia tanpa duplikasi master. |
| G-07 | Menyediakan bukti audit | Aksi sensitif dapat ditelusuri melalui actor, reason, request ID, posting/event ID, dan waktu. |
| G-08 | Menjadi dasar coding yang deterministic | Database, API, screen, rule, dan acceptance memiliki referensi stabil. |

### 6.2 Release success criteria

- Seluruh acceptance criteria `P0` lulus.
- Tidak ada defect Critical atau High yang terbuka.
- Seluruh skenario posting menghasilkan zero difference antara dokumen, ledger, balance cache, allocation, dan outbox.
- Seluruh batas company/branch/warehouse/counter/assignment dan permission lulus negative test.
- Seluruh 14 locked commands lulus success, invalid-state, stale-version, dan idempotency test.
- POS 1024x768 dan driver web 360x640 dapat menyelesaikan primary flow tanpa kontrol kritis terpotong.
- Target P95 terpenuhi pada volume pilot: list/master <= 500 ms, detail <= 400 ms, command biasa <= 1,5 detik di luar dependency eksternal.
- Backup, restore test, reconciliation, monitoring, support trace, dan rollback plan tersedia sebelum pilot.
- Seluruh nilai `CONFIG` yang dipakai P0 memiliki owner, effective value, effective time, dan approval.
- Owner dan perwakilan modul menandatangani release recommendation.

Target bisnis seperti durasi checkout rata-rata, produktivitas picking, akurasi stok sebelum migrasi, atau penurunan umur piutang harus dibaseline dari data pilot dan tidak boleh diciptakan oleh tim implementasi.

## 7. Non-Goals v0.1

| ID | Tidak termasuk | Catatan |
|---|---|---|
| NG-01 | General Ledger dan laporan akuntansi statutory penuh | Sistem menyediakan sub-ledger operasional dan future integration boundary. |
| NG-02 | Native mobile application | Driver memakai responsive mobile web. |
| NG-03 | Posting transaksi offline tanpa server acknowledgement | Offline hanya untuk draft/read cache yang jelas berstatus stale; sinkronisasi wajib memeriksa conflict. |
| NG-04 | Edit langsung saldo atau transaksi posted | Selalu memakai dokumen sumber dan compensating transaction. |
| NG-05 | Hard delete histori transaksi, ledger, approval, atau audit | Retensi dan koreksi mengikuti policy. |
| NG-06 | Penetapan brand visual final | Warna, tipografi, ikon, ilustrasi, dan animasi adalah tahap desain UI tersendiri. |
| NG-07 | Pemilihan vendor payment, identity, object storage, hosting, atau accounting | Diputuskan pada Gate 0 teknis tanpa mengubah kontrak produk. |
| NG-08 | Public catalog/e-commerce | Belum memiliki kontrak API, wireframe, dan acceptance v0.1; membutuhkan change request terpisah. |

## 8. Scope dan Prioritas

| Prioritas | Komitmen |
|---|---|
| P0 | Core release blocker; wajib untuk operasi aman dan pilot. |
| P1 | Wajib untuk pilot atau rollout lebih luas; pengecualian hanya dengan owner, expiry, dan workaround. |
| P2 | Hardening/enhancement pascapilot dengan workaround yang disetujui. |
| P3 | Kandidat masa depan dan bukan komitmen v0.1. |

Semua 119 capability dan prioritas final berada pada Feature Matrix. Tidak boleh menurunkan prioritas tanpa change request yang memetakan dampak ke workflow, rule, database, API, UI, acceptance, migrasi, dan operasional.

## 9. Pengguna, Role, dan Access Model

| Role | Tanggung jawab utama | Batas utama |
|---|---|---|
| Owner/Super Admin | Monitoring lintas cabang, approval tinggi, konfigurasi bisnis | Bukan akun transaksi harian. |
| System Admin | Identity, role, scope, organisasi, perangkat, integrasi | Tidak otomatis berhak price/finance/refund override. |
| Branch Manager/Supervisor | Pengawasan cabang dan approval operasional | Terbatas pada scope dan policy. |
| Cashier | POS, payment, receipt, cash session, handover | Counter/branch aktif; tidak boleh bypass harga/kredit. |
| Sales | Order, customer, follow-up piutang dan delivery setup | Cost dan aksi finance mengikuti permission. |
| Warehouse | Receipt, stock, opname, adjustment request, transfer, picking, return inspection | Hanya warehouse scope; tidak mengubah nilai invoice. |
| Purchasing | Purchase request, PO, supplier, procurement exception | Tidak menambah stok melalui PO atau invoice. |
| Finance/AR-AP | Verification, allocation, receivable, payable, refund, reconciliation | Tidak mengubah item invoice posted. |
| Logistics | Planning, assignment, dispatch, delivery exception | Tidak mengubah nilai sale. |
| Driver/Courier | Assigned task, attempt, POD, COD custody | Hanya assignment sendiri. |
| Auditor | Read-only audit, history, reconciliation, dan export berizin | Tidak boleh melakukan mutation. |

Authorization wajib dihitung server sebagai:

`identity x active assignment x permission x company scope x branch/warehouse/counter/assignment scope x state constraint x approval policy`

`DENY` selalu menang. Menyembunyikan tombol bukan security control.

## 10. System Context dan Arsitektur Fungsional

```mermaid
flowchart LR
  U[Users by Role] --> UI[Web App / POS / Driver Web]
  UI --> API[REST API /api/v1]
  API --> DOM[Domain Services and Commands]
  DOM --> DB[(PostgreSQL-compatible DB)]
  DOM --> APP[Approval and Policy]
  DOM --> LED[Inventory and Financial Sub-ledgers]
  DOM --> OUT[Transactional Outbox]
  DB --> RPT[Read Models and Reporting]
  OUT --> EXT[Payment / Storage / Future Accounting Adapters]
  APP --> AUD[Immutable Audit and Reconciliation]
  LED --> AUD
```

### 10.1 Invariant lintas sistem

| ID | Requirement locked |
|---|---|
| PRD-SYS-001 | Setiap transaksi memiliki immutable UUID dan document number terpisah yang tidak digunakan ulang. |
| PRD-SYS-002 | Posted data immutable; koreksi memakai void/reversal/return/adjustment dengan linkage. |
| PRD-SYS-003 | Posting dokumen, ledger, balance cache, audit, dan outbox harus atomic. |
| PRD-SYS-004 | Saldo stok, AR, AP, deposit, dan cash berasal dari ledger; direct balance edit dilarang. |
| PRD-SYS-005 | Company dan scope operasional disimpan pada transaksi serta diverifikasi server. |
| PRD-SYS-006 | Status hanya berubah melalui command/state transition yang dikunci. |
| PRD-SYS-007 | Harga, tax, UOM conversion, customer term, dan alamat yang berpengaruh disnapshot pada transaksi. |
| PRD-SYS-008 | Semua create/post/command/callback kritis idempotent. |
| PRD-SYS-009 | Money dan quantity memakai decimal, bukan binary floating point. |
| PRD-SYS-010 | Override wajib menyimpan actor, reason, approver, waktu, dan policy version. |
| PRD-SYS-011 | Optimistic concurrency memakai `version_no` dan ETag/If-Match atau `expected_version`. |
| PRD-SYS-012 | Kegagalan parsial eksternal masuk exception/reconciliation queue; silent correction dilarang. |
| PRD-SYS-013 | Audit kritis append-only dan data sensitif terenkripsi/redacted. |
| PRD-SYS-014 | Report adalah read-only semantic layer dan selalu membawa scope serta freshness. |
| PRD-SYS-015 | Timestamp disimpan UTC dan ditampilkan menurut branch timezone/locale. |

## 11. Functional Requirements per Module

Urutan implementasi dan pengujian mengikuti dependency operasional: **Sales/POS -> Payment & Piutang -> Inventory -> Transfer Antar Cabang -> Purchasing -> Delivery -> Return -> Daily Cash -> Reporting -> Master Data/Admin**. Foundation Master/Admin, authorization, policy, audit, dan ledger tetap harus tersedia sebelum transaksi pertama dapat diposting.

### 11.1 Sales / POS

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-SAL-001 | POS memuat active company, branch, warehouse, counter, cash session, SKU, kategori, harga, dan available stock. | BR-01, BR-04; POS-01 |
| PRD-SAL-002 | Kasir dapat mencari/scan nama, SKU, alias, atau barcode dan bertransaksi pada SKU/unit valid, termasuk quantity pecahan sesuai UOM. | Feature PRD-06/07; AC-POS |
| PRD-SAL-003 | Walk-in customer diperbolehkan untuk transaksi cash; credit membutuhkan customer teridentifikasi dan profile valid. | BR-02.12, BR-05.05 |
| PRD-SAL-004 | Harga diselesaikan server melalui pricing precedence; perubahan harga menyimpan original price, reason, dan approval bila di bawah minimum. | BR-03; Lock API CMD-01/02 |
| PRD-SAL-005 | Pickup dan Delivery memiliki lifecycle terpisah. Pickup issue stock saat post; Delivery membuat reservation dan issue saat dispatch. | BR-04.04/05 |
| PRD-SAL-006 | POST memvalidasi SKU, UOM, price, quantity, stock, payment/credit, cash session, scope, state, dan approval secara atomic. | CMD-03; AC-CMD-03 |
| PRD-SAL-007 | Invoice number diterbitkan saat POST, immutable, dan tidak dipakai ulang setelah void. | BR-04.12, BR-13 |
| PRD-SAL-008 | Hold/resume draft, clear cart dengan konfirmasi, print/share receipt, serta hasil posting harus mempertahankan resource dan posting ID. | Workflow Sales; WF POS-01 |

### 11.2 Payment, Deposit, dan Piutang

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-PAY-001 | Mendukung cash, bank transfer, card/EDC, QRIS, deposit, giro, receivable, dan split payment sesuai active method serta scope. | BR-05; Payment workflow |
| PRD-PAY-002 | Total payment allocation ditambah authorized receivable harus sama dengan amount due; server adalah otoritas perhitungan. | BR-05.02 |
| PRD-PAY-003 | Cash tender boleh lebih besar dan menghasilkan change; overpayment non-cash dilarang kecuali menjadi deposit/stored value yang sah. | BR-05.03/04 |
| PRD-PAY-004 | Payment yang membutuhkan verifikasi bergerak melalui DRAFT/PENDING_VERIFICATION -> VERIFIED -> POSTED; kegagalan/reversal tetap tercatat. | DB state catalog; PAY-01 |
| PRD-PAY-005 | Piutang mendukung partial payment, due date snapshot, oldest-due-first default, manual allocation berizin, aging, dan overdue. | BR-05.06/07/12 |
| PRD-PAY-006 | Deposit customer tidak boleh negatif dan semua perubahan memakai deposit ledger. | BR-05.08 |
| PRD-PAY-007 | Payment posted tidak diedit; koreksi memakai reversal dan payment baru. | BR-05.11; CMD-04 |

### 11.3 Inventory

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-INV-001 | Sistem menampilkan `on_hand`, `reserved`, `available`, dan `in_transit` per SKU-location dengan definisi yang konsisten. | BR-06; INV-01 |
| PRD-INV-002 | `inventory_ledger` adalah source of truth; `stock_balances` hanya rebuildable cache. | DB section 4 |
| PRD-INV-003 | Negative stock default `BLOCK`; override sementara hanya melalui policy, permission, reason, dan approval. | BR-06.03/04 |
| PRD-INV-004 | Reservation hanya lahir dari confirmed delivery/allocated transfer, memiliki release/expiry, dan tidak dibuat oleh cart biasa. | BR-04.02, BR-06.05/06 |
| PRD-INV-005 | Stock opname memisahkan snapshot, count, review, approval, dan posting adjustment. | BR-06.08/09; CMD-05 |
| PRD-INV-006 | Adjustment wajib reason code dan tidak boleh menulis saldo langsung. | BR-06.12 |
| PRD-INV-007 | Unit conversion versioned dan ledger selalu menyimpan quantity dalam base stock unit. | BR-06.10 |

### 11.4 Transfer Antar Cabang / Warehouse

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-TRF-001 | Mutasi keluar dan masuk digabung dalam satu Transfer ID dari request sampai completion. | BR-07.01 |
| PRD-TRF-002 | Source dan destination berbeda, aktif, serta tervalidasi terhadap company/warehouse scope. | BR-07.02 |
| PRD-TRF-003 | Approval/alokasi reserve source; dispatch mengurangi source dan menambah in-transit secara atomic. | BR-07.03/04; CMD-06 |
| PRD-TRF-004 | Receipt mengurangi in-transit dan menambah destination hanya sebesar quantity fisik yang diterima. | BR-07.05; CMD-07 |
| PRD-TRF-005 | Partial dispatch/receipt didukung; shortage, damage, wrong item, dan missing shipment wajib discrepancy record. | BR-07.06/08 |
| PRD-TRF-006 | Cancel hanya sebelum dispatch; sesudah dispatch memakai return/reversal shipment flow. | BR-07.09 |

### 11.5 Purchasing dan Payable

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-PUR-001 | Purchase Request bersifat opsional; PO adalah commitment dan tidak menambah stock atau payable. | BR-08.01 |
| PRD-PUR-002 | Goods Receipt adalah satu-satunya event pembelian yang menambah stock. | BR-08.02; CMD-08 |
| PRD-PUR-003 | Non-Order Receipt tersedia sebagai exception dengan reason dan approval, bukan jalur normal. | BR-08.03 |
| PRD-PUR-004 | Partial receipt menjaga remaining quantity open; over-receipt mengikuti tolerance configurable dan approval. | BR-08.04/05 |
| PRD-PUR-005 | Supplier Invoice membuat payable setelah validation dan tidak mengubah stock. | BR-08.06; CMD-09 |
| PRD-PUR-006 | 3-way match membandingkan PO, Goods Receipt, dan Supplier Invoice; mismatch di atas tolerance masuk exception. | BR-08.07 |
| PRD-PUR-007 | Purchase return memisahkan physical stock issue dan supplier credit/debit settlement tetapi mempertahankan linkage. | BR-08.09 |

### 11.6 Delivery

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-DLV-001 | Delivery Order hanya dibuat dari fulfillment yang memiliki quantity kirim dan alamat valid. | BR-09.01 |
| PRD-DLV-002 | Scheduling menyimpan planned time, warehouse, driver/courier, receiver, phone, address, dan fee snapshot. | BR-09.02 |
| PRD-DLV-003 | Picking tidak issue stock; dispatch memindahkan barang dari warehouse ke delivery custody/in-transit. | BR-09.03/04 |
| PRD-DLV-004 | Partial delivery memakai shipment/delivery line quantity tersendiri dan tidak menutup outstanding. | BR-09.05 |
| PRD-DLV-005 | Delivered membutuhkan minimum POD sesuai effective configuration; attempt dan reschedule tidak menghapus histori. | BR-09.06/08; CMD-10 |
| PRD-DLV-006 | Failed delivery tidak otomatis mengembalikan stock; warehouse harus menerima fisik melalui RTW. COD berada pada driver custody sampai handover. | BR-09.07/09 |

### 11.7 Return

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-RET-001 | Return request, approval, physical receipt, inspection/disposition, financial settlement, dan close adalah event terpisah dalam satu Return ID. | BR-10.01 |
| PRD-RET-002 | Sales return P0 wajib mereferensikan original invoice/delivery line dan tidak boleh melebihi remaining returnable quantity. | BR-10.02/03 |
| PRD-RET-003 | Physical receipt masuk quarantine; hanya approved Return-to-Stock yang menambah sellable inventory. | BR-10.04/05; CMD-11 |
| PRD-RET-004 | Nilai return memakai original net selling price, allocated discount, dan tax snapshot. | BR-10.06 |
| PRD-RET-005 | Return invoice piutang mengurangi outstanding lebih dahulu; refund cash hanya untuk net refundable balance. | BR-10.07 |
| PRD-RET-006 | Exchange adalah return ditambah linked replacement/new sale, bukan edit invoice. Settlement posted tidak dapat dihapus. | BR-10.09/10; CMD-12 |

### 11.8 Daily Cash

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-CSH-001 | Cash session terikat cashier, branch, counter, shift/opening time, dan opening cash. | BR-11.01 |
| PRD-CSH-002 | POS membutuhkan active cash session; transaksi otomatis terhubung ke session actor dan tidak dapat memilih session sembarang. | BR-04.01, BR-11.03 |
| PRD-CSH-003 | Non-cash direkap untuk reconciliation tetapi tidak menambah expected physical cash. | BR-11.04 |
| PRD-CSH-004 | Expected Cash = opening + eligible cash-in - eligible cash-out; close wajib actual count dan variance transparan. | BR-11.05/06 |
| PRD-CSH-005 | Variance memerlukan reason dan approval di atas threshold; reopen berizin mempertahankan historical close snapshot. | BR-11.07/09; CMD-13 |
| PRD-CSH-006 | Handover cash antaractor menghasilkan dokumen maker-receiver dan paired movements. COD masuk cash hanya setelah receipt/handover. | BR-11.10/11 |

### 11.9 Reporting dan Reconciliation

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-RPT-001 | Reporting read-only, scope-filtered, dan mendeklarasikan date basis serta `data_as_of`. | BR-12.01/02/07 |
| PRD-RPT-002 | KPI membedakan booked sales, fulfilled sales, collected payment, receivable, return, COGS, dan margin. | BR-12.05 |
| PRD-RPT-003 | KPI penting dapat drill-down document -> line -> ledger/movement -> approval/audit. | BR-12.04 |
| PRD-RPT-004 | Export PDF/XLSX/CSV membawa filter, user, scope, generated time, metric version, dan redaction. | BR-12.08 |
| PRD-RPT-005 | Export besar, reconciliation, dan report file diproses async serta idempotent. | BR-12.09; CTL-08..13 |

### 11.10 Master Data dan Administration

| ID | Requirement | Trace utama |
|---|---|---|
| PRD-ADM-001 | Product/SKU, category, brand, UOM, customer, supplier, payment method, dan reason code memakai canonical ID. | BR-02.01 |
| PRD-ADM-002 | Master bersifat company/global dengan availability atau override scoped hanya pada field yang diizinkan. | BR-02.02 |
| PRD-ADM-003 | Record yang pernah direferensikan tidak di-hard-delete; gunakan deactivate, end-date, merge, atau versioning. | BR-02.03 |
| PRD-ADM-004 | Critical master change memakai maker-checker dan effective dating. | BR-02.04/05 |
| PRD-ADM-005 | Duplicate customer/supplier tidak auto-merge; merge memakai survivor ID dan menjaga alias/external mapping. | BR-02.06/07 |
| PRD-ADM-006 | Import memakai staging -> validation -> preview -> commit dan tidak dapat melewati rule. | BR-02.08 |
| PRD-ADM-007 | Administration memisahkan identity/access, organization, policy, numbering, integration, device, notification, audit, dan master bisnis. | Master/Admin workflow |
| PRD-ADM-008 | UI mendukung Bahasa Indonesia dan English melalui translation key serta light/dark preference tanpa mengubah semantic status atau print. | BR-14.01..03 |

## 12. End-to-End Operational Flows

| Flow | Urutan minimum | Hasil akhir |
|---|---|---|
| POS pickup | Context -> cash session -> cart -> customer/payment -> validate -> post -> invoice/payment/AR -> stock issue -> receipt | Sale posted, fulfillment selesai, ledger dan kas/AR seimbang. |
| Sales delivery | Order -> confirm -> reservation -> payment/credit -> delivery order -> pick -> dispatch -> POD/COD -> complete | Sale dan delivery memiliki status terpisah; stock issue saat dispatch. |
| Transfer | Draft -> request -> approval -> reserve -> pick -> dispatch -> in-transit -> partial/final receipt -> discrepancy -> complete | Satu Transfer ID dan quantity source/in-transit/destination rekonsiliasi. |
| Purchase | Request opsional -> PO -> approval -> receipt -> inventory -> supplier invoice -> 3-way match -> AP -> payment | Stock hanya pada GR; AP hanya pada invoice. |
| Sales return | Request -> approval -> physical receipt -> quarantine -> inspection/disposition -> settlement -> close | Stock dan refund/AR offset terjadi pada event yang benar. |
| Daily cash | Open -> automatic/manual movements -> count -> variance -> approval bila perlu -> handover -> close | Expected, actual, variance, dan custody terdokumentasi. |

## 13. Data Requirements

### 13.1 Locked database contract

- PostgreSQL-compatible relational database.
- UUID immutable sebagai primary key; nomor dokumen sebagai alternate business key.
- `company_id` pada setiap business table; branch/warehouse/counter scope sesuai domain.
- `timestamptz` UTC; display timezone default Asia/Jakarta.
- Money `numeric(19,2)`; base quantity `numeric(19,4)`; conversion `numeric(19,8)`; unit cost `numeric(19,6)`.
- Optimistic locking melalui `version_no` pada tabel mutable.
- `inventory_ledger`, `receivable_ledger`, `payable_ledger`, `customer_deposit_ledger`, dan `cash_movements` adalah canonical sub-ledger.
- Transaction/ledger FK menggunakan restrictive deletion; posted data tidak dapat dihapus.
- Sequence concurrency-safe; idempotency dan outbox disimpan secara durable.
- Attachment binary berada di object storage; database menyimpan metadata, hash, classification, dan owner relation.

Seluruh nama 91 tabel, field, relation, constraint, index, state catalog, dan posting matrix mengikuti Lock Database tanpa modifikasi oleh PRD.

### 13.2 State catalog

State yang diizinkan untuk sales order, invoice, payment receipt, PO, goods receipt, reservation, opname, transfer, delivery, return, cash session, dan approval request berasal dari Lock Database section 7. API harus menolak status lain atau perubahan status melalui generic PATCH.

## 14. API dan Integration Requirements

- REST over HTTPS, JSON UTF-8, base path `/api/v1`.
- Resource path plural kebab-case; JSON field snake_case; timestamp ISO 8601 dengan timezone.
- Company berasal dari verified token/active context dan tidak dapat dioverride body.
- Header context, request ID, idempotency, concurrency, dan localization mengikuti Lock API.
- Cursor pagination: default 25, maksimum 100 kecuali konfigurasi disahkan berbeda.
- Money dikirim sebagai decimal string dua angka; quantity sebagai decimal string sampai empat angka.
- 116 endpoint eksplisit dan master CRUD pattern merupakan contract inventory v0.1.
- Semua command posting memetakan satu atomic database transaction.
- Error memakai stable machine code, HTTP mapping, `request_id`, field/rule context, dan `retryable`; stack trace serta data tersembunyi dilarang.
- Event berasal dari transactional outbox dengan at-least-once delivery; consumer deduplicate berdasarkan event ID dan menjaga aggregate ordering.
- Attachment memakai presign -> upload -> complete -> authorized signed download.
- Breaking API change membutuhkan `/api/v2`; additive compatible change boleh tetap pada v1 dan harus masuk changelog/OpenAPI.
- OpenAPI 3.1 menjadi kontrak machine-readable dan generated client harus lolos smoke test.

## 15. UX, Navigation, dan Responsive Requirements

### 15.1 Platform

| Mode | Minimum/target | Requirement |
|---|---|---|
| Wide desktop | >=1440 px | Expanded navigation, split panes, sticky summary/action. |
| Desktop | 1024-1439 px | Core backoffice dan POS. |
| Tablet | 768-1023 px | Drawer navigation dan stacked panels. |
| Mobile | 360-767 px | Single column/cards; critical action tidak tersembunyi. |
| POS | 1024x768 | Two-pane product/cart, keyboard dan barcode optimized. |
| Driver web | 360x640 | One-handed actions, evidence capture, offline draft indicator. |

### 15.2 Locked interaction principles

- Satu authenticated shell dengan context selalu terlihat.
- Navigation role-filtered tetapi direct URL tetap diauthorize server.
- Satu dominant primary state transition per screen.
- Server-authoritative totals, balances, status, dan approval.
- Loading, empty, filtered-empty, forbidden, validation, business conflict, version conflict, approval, offline, success, dan fatal state wajib tersedia.
- Post/dispatch/receive/settle/close/void/reverse/reopen menampilkan server-refreshed impact summary sebelum submit.
- Timeout harus menawarkan check-result/retry dengan idempotency key yang sama.
- Success receipt menampilkan state, document/resource ID, request/posting ID, dan aksi aman berikutnya.
- Seluruh 47 screen route dan 25 detailed screen mengikuti Wireframe serta Acceptance Criteria.

### 15.3 Accessibility dan localization

- Touch target minimum 44x44 CSS px.
- Visible keyboard focus dan logical tab order.
- Input mempunyai persistent label; placeholder bukan label.
- Status tidak bergantung pada warna saja.
- Error summary diumumkan dan tertaut ke field invalid.
- Table mempunyai header serta mobile card/list alternative.
- Bahasa Indonesia default, English didukung pada layout yang sama.

## 16. Security, Privacy, Audit, dan Approval

| Area | Requirement |
|---|---|
| Authentication | Bearer access token, rotating refresh token, reuse detection, dan MFA/re-auth sesuai policy. |
| Authorization | Server-side permission dan scope pada setiap read/write; non-enumerating response untuk hidden resource. |
| Tenant isolation | Cross-company reference dan foreign key dilarang. |
| Sensitive data | Identity number terenkripsi; secrets berada di secret manager; log/export/audit di-redact. |
| Audit | Sensitive read dan seluruh write mencatat actor, scope, action, resource, request ID, reason, waktu, serta redacted diff. |
| Approval | Policy versioned, multi-level, maker-checker, amount/percentage threshold, dan append-only action. |
| Files | Parent authorization, MIME/size/hash/malware validation, short-lived signed URL. |
| Transport | TLS wajib; CORS/IP/device/step-up adalah environment policy. |
| Period | Backdate, lock, unlock, dan reopen mengikuti role, reason, approval, dan audit. |

## 17. Non-Functional Requirements

| ID | Area | Requirement |
|---|---|---|
| NFR-01 | Consistency | Strong consistency untuk command result, stock after post, payment allocation, approval, dan cash close. |
| NFR-02 | Performance | P95 list/master <=500 ms, detail <=400 ms, ordinary command <=1,5 s di luar dependency eksternal. |
| NFR-03 | Availability | Readiness gagal ketika database wajib tidak tersedia; dependency failure aman dan tidak menduplikasi effect. |
| NFR-04 | Scalability | Report/export/import/reconciliation panjang berjalan async; table besar dapat dipartisi setelah threshold volume terbukti. |
| NFR-05 | Reliability | Retry hanya safe/idempotent; failure injection membuktikan rollback seluruh atomic write. |
| NFR-06 | Recoverability | Encrypted backup, point-in-time recovery, restore test, serta RPO/RTO yang disahkan sebelum pilot. |
| NFR-07 | Observability | Request ID menghubungkan UI, gateway, service, DB audit, dan outbox; alert untuk posting/reconciliation/job/integration failure. |
| NFR-08 | Compatibility | OpenAPI versioned; breaking change memakai v2 dan non-security deprecation notice mengikuti configuration. |
| NFR-09 | Maintainability | Satu domain source of truth, explicit state machine, forward-only migration, dan automated contract tests. |
| NFR-10 | Accessibility | Memenuhi contract keyboard, label, focus, error announcement, target, dan non-color state yang dikunci. |

## 18. Configuration Register sebelum Pilot

Nilai berikut tidak boleh di-hard-code. Baseline pengujian berasal dari Acceptance Criteria section 9.

### 18.1 Business configuration

| ID | Parameter | Owner |
|---|---|---|
| CFG-01 | Negative stock policy | Owner + Operations |
| CFG-02 | Discount dan minimum-price approval thresholds | Owner |
| CFG-03 | Reservation timing dan expiry | Sales + Warehouse |
| CFG-04 | Inventory costing method | Owner + Finance |
| CFG-05 | Non-PO receipt allowance/threshold | Owner + Purchasing |
| CFG-06 | Partial payment versus delivery release | Finance + Sales |
| CFG-07 | Cash reopen role/window | Owner + Finance |
| CFG-08 | Data, attachment, audit, export, dan idempotency retention | Owner + Legal |
| CFG-09 | Payment gateway/bank adapters | Finance + IT |
| CFG-10 | Pilot branch, opening balance date, dan cutover timestamp | Owner + Project |
| CFG-11 | Tax inclusive/exclusive dan rounding | Finance |
| CFG-12 | Receipt, over/short, price, dan match tolerance | Purchasing + Finance |
| CFG-13 | Cash variance tolerance | Finance |
| CFG-14 | POD: recipient/photo/signature/GPS/OTP requirements | Logistics |

### 18.2 API/operation configuration

| ID | Baseline v0.1 | Owner |
|---|---|---|
| API-CFG-01 | Access token 15 menit | Identity + IT |
| API-CFG-02 | Rotating refresh token 30 hari | Identity + IT |
| API-CFG-03 | Interactive rate limit 300 request/user/menit | IT |
| API-CFG-04 | POS burst 120 command/counter/menit | Operations + IT |
| API-CFG-05 | Idempotency retention minimal 7 hari | IT + Finance |
| API-CFG-06 | Page size default 25, maksimum 100 | Product + IT |
| API-CFG-07 | Bulk master default 500 row/request | Master Data + IT |
| API-CFG-08 | File export selalu async | Reporting + IT |
| API-CFG-09 | Attachment MIME dan size allowlist | IT + Legal |
| API-CFG-10 | Signed download URL 5 menit | IT |
| API-CFG-11 | Event/outbox retention | Integration + IT |
| API-CFG-12 | Backdate privilege window per module/role | Owner + Finance |
| API-CFG-13 | Client timeout 10 detik read, 30 detik command; safe retry only | IT |
| API-CFG-14 | Deprecation notice minimal 90 hari untuk perubahan non-security | Product + IT |

P0-dependent configuration wajib memiliki effective value dan sign-off sebelum UAT/pilot. Perubahan nilai hanya membatalkan evidence yang bergantung pada nilai tersebut; ia tidak mengubah state, permission semantics, transaction boundary, atau error contract.

## 19. Migration dan Cutover

### 19.1 Migration requirements

- Legacy record menyimpan `source_system`, external record/code, dan `migration_batch_id` pada staging/audit mapping.
- Store/toko -> branches; warehouse -> warehouses/stock locations.
- Member/client/pelanggan -> one Customer model dengan duplicate review.
- Barang/produk -> product, SKU, UOM conversion, barcode, dan price entities.
- Current stock -> approved opening inventory posting setelah physical/financial reconciliation.
- Selling/transaction -> sales order/invoice; paid amount -> payment allocation/AR ledger.
- Mutasi keluar/masuk -> one transfer; pasangan yang tidak selesai menjadi migration exception.
- PO/receipt, delivery/surat jalan, dan return mempertahankan nomor serta histori yang dapat dibuktikan.
- Opening stock, AR, AP, deposit, dan cash wajib mempunyai reconciliation snapshot serta approver.
- Legacy negative stock/dirty master tidak disembunyikan; tandai exception dan masukkan cleanup queue.

### 19.2 Cutover state

`LEGACY_ACTIVE -> DUAL_RUN/RECONCILE -> NEW_SYSTEM_ACTIVE -> LEGACY_READ_ONLY`

Pada `DUAL_RUN`, ingestion legacy idempotent berdasarkan source system dan source transaction ID. Setelah `NEW_SYSTEM_ACTIVE`, transaksi baru hanya dibuat pada sistem baru; emergency procedure harus tercatat. Jadwal per cabang, depth histori, dan rollback window termasuk `CFG-10`/project decision.

## 20. Implementation Strategy dan Dependency

### 20.1 Gate 0 — keputusan sebelum bootstrap

Kontrak produk bersifat technology-neutral. Sebelum membuat production scaffold, proyek harus mencatat ADR untuk:

- Frontend framework dan component strategy.
- Backend runtime/framework dan service/module boundary.
- ORM/query layer serta migration tooling.
- Authentication/identity provider dan secret manager.
- Object storage serta malware scanning.
- Background job/outbox delivery mechanism.
- Hosting, database service, observability, CI/CD, backup, dan disaster recovery.
- Test runner untuk contract, service, database, UI/E2E, accessibility, performance, dan recovery.

Keputusan `TBD-TECH` tidak boleh mengganti PostgreSQL-compatible data semantics, `/api/v1` contract, route/screen contract, atau acceptance criteria.

### 20.2 Recommended implementation slices

| Slice | Isi | Exit gate |
|---|---|---|
| F0 Foundation | Repository, CI, auth, company/context, RBAC/scope, policy, audit, idempotency, outbox, migration framework | Cross-tenant, permission, version, idempotency, audit tests lulus. |
| F1 Master + Inventory Core | Organization, warehouse/location, product/SKU/UOM, customer/supplier, price/tax/payment master, inventory ledger/balance | Canonical master dan stock reconciliation lulus. |
| F2 POS Pickup + Payment + Cash | POS, pricing, pickup posting, split tender, payment/AR/deposit, receipt, cash session | Complete pickup vertical slice dan zero-difference posting. |
| F3 Transfer + Delivery | Reservation, transfer, picking, dispatch, receipt/discrepancy, delivery/POD/COD | Partial flow, custody, dan in-transit reconciliation lulus. |
| F4 Purchasing + Payable | Request, PO, GR, invoice, matching, AP, supplier payment/return | Stock-at-GR dan AP-at-invoice evidence lulus. |
| F5 Return + Exception | Sales return, quarantine/disposition, settlement, reversal/void, approval queues | Physical dan financial return trace lulus. |
| F6 Reporting + Migration + Pilot | Reports, exports, reconciliation, import, opening balances, dual run, support runbook | Seluruh AC-GATE-01..18 dan sign-off terpenuhi. |

Urutan slice adalah rekomendasi implementasi yang mengikuti dependency; perubahan sequencing diperbolehkan jika tidak memecah atomic vertical slice atau menghilangkan test gate.

## 21. Testing, UAT, dan Release Gate

### 21.1 Test levels

- Contract: schema, header, permission, error, version, idempotency.
- Service: rule, state transition, approval, atomic boundary.
- Data: ledger, balance cache, allocation, audit, outbox, uniqueness, reconciliation.
- UI: role visibility, form behavior, responsive, accessibility, universal state.
- E2E/UAT: outcome lintas modul menggunakan pilot-like data.
- Operational: load, retry, dependency failure, backup/restore, monitoring, support trace.

### 21.2 Acceptance authority

`07-acceptance-criteria/08-Acceptance Criteria v0.1 TB Putra SR.md` adalah kontrak kelulusan. Implementasi harus menautkan automated test dan UAT evidence ke stable criterion ID. Tidak boleh menandai P0 sebagai N/A untuk alur pilot.

### 21.3 Release blockers

- Security boundary bypass atau cross-tenant leak.
- Duplicate/imbalanced stock atau financial posting.
- Direct mutation terhadap state/ledger/posted data.
- Missing required audit/outbox record.
- Core P0 flow tidak dapat selesai.
- Ledger/cache/document reconciliation tidak nol.
- Tidak ada effective configuration untuk P0.
- Backup/restore, rollback, atau support trace belum dibuktikan.

## 22. Operational Readiness

Sebelum pilot, proyek wajib memiliki:

- Environment inventory, secret ownership, dan access review.
- Forward-only database migration dengan precheck serta rollback/restore plan.
- Seed/reference data dan approved opening balance.
- Reconciliation jobs untuk inventory, AR/AP, payment allocation, cash, dan outbox.
- Dashboard/alert untuk posting failure, mismatch, stuck jobs, integration failure, dan storage failure.
- Support runbook berbasis request ID, resource/document ID, posting ID, dan event ID.
- Incident severity, escalation owner, response channel, serta recovery procedure.
- Backup schedule, encryption, point-in-time recovery, restore evidence, approved RPO/RTO.
- User training dan role-based UAT untuk cashier, sales, warehouse, purchasing, finance, logistics/driver, manager, admin, dan auditor.

## 23. Risks dan Mitigasi

| Risiko | Dampak | Mitigasi wajib |
|---|---|---|
| Data legacy tidak konsisten | Opening balance dan histori salah | Profiling, staging validation, approved mapping, reconciliation, exception queue. |
| Scope implementasi terlalu luas | Banyak modul setengah jadi | Vertical slices, P0 gate, dan no partial posting family. |
| Permission terlalu longgar | Uang/stok/data sensitif bocor | Server authorization, DENY wins, cross-scope negative tests. |
| Ledger dan cache berbeda | Keputusan stok/finance salah | Atomic transaction, rebuildable cache, continuous reconciliation. |
| Double click/network retry | Duplicate document/payment/movement | Required idempotency dan stable retry key. |
| Harga/kredit salah konfigurasi | Margin loss atau kredit berlebih | Safe default, effective dating, maker-checker, configuration sign-off. |
| Partial delivery/transfer tidak selesai | Stock/custody menggantung | Outstanding quantity, aging, exception queue, completion guard. |
| Vendor eksternal gagal | Payment/file/job tertunda | Adapter isolation, signed callback, retry policy, reconciliation. |
| AI/developer membuat asumsi | Kontrak menyimpang | `AI_CONTEXT.md`, traceability, change request, test by criterion ID. |

## 24. Traceability Matrix

| PRD area | Feature/Rule | Database | API | Wireframe | Acceptance |
|---|---|---|---|---|---|
| System invariant | BR-00, BR-13, BR-14 | Sections 2, 4, 7-12 | Sections 2-4, 8-13 | Sections 3, 5, 9-11 | AC-GEN-001..036 |
| Sales/POS | BR-03, BR-04 | Sales and inventory tables | SAL-*; CMD-01..03 | POS-01..03, SAL-01..02 | AC-POS, AC-SAL, AC-CMD-01..03 |
| Payment/AR/Deposit | BR-05 | Payment and ledger tables | PAY-*; CMD-04 | PAY-01..02, REC-01..02 | AC-PAY, AC-REC, AC-CMD-04 |
| Inventory | BR-06 | Inventory tables/posting matrix | INV-*; CMD-05 | INV-01..04 | AC-INV, AC-CMD-05 |
| Transfer | BR-07 | Transfer/reservation/ledger tables | TRF-*; CMD-06..07 | TRF-01..03 | AC-TRF, AC-CMD-06..07 |
| Purchasing/AP | BR-08 | PO/GR/AP/payment tables | PUR-*; CMD-08..09 | PREQ/PUR/PAYB screens | AC-PUR/PAYB, AC-CMD-08..09 |
| Delivery | BR-09 | Delivery/POD/custody tables | DLV-*; CMD-10 | DLV-01..03 | AC-DLV, AC-CMD-10 |
| Return | BR-10 | Return/disposition/settlement tables | RET-*; CMD-11..12 | RET-01..02 | AC-RET, AC-CMD-11..12 |
| Daily Cash | BR-11 | Cash session/movement/count/variance/handover | CSH-*; CMD-13 | CSH-01..02 | AC-CSH, AC-CMD-13 |
| Approval/Audit/Report | BR-12/13 | Approval, audit, report, reconciliation, outbox | CTL-*; CMD-14 | APR/RPT/AUD screens | AC-APR/RPT/AUD, AC-CMD-14 |
| Master/Admin | BR-01/02/14 | Organization/master/policy tables | Master CRUD; IAM-* | MST/ADM screens | AC-MST/ADM |

## 25. Change Control

Setiap perubahan setelah baseline ini harus memiliki:

1. Change ID, owner, alasan, urgency, dan keputusan.
2. Artefak terdampak: PRD, Business Rules, Database, API/OpenAPI, Wireframe, Acceptance, migration, report, security, dan rollback.
3. Compatibility classification: additive, behavior change, breaking, atau data migration.
4. Forward migration dan rollback/compensating plan.
5. Criterion IDs yang harus dibuat/diubah/diulang.
6. Approval Product Owner dan owner domain; Security/Finance bila menyentuh uang, akses, privacy, atau period.
7. Changelog serta effective date/version.

Tidak boleh memperbaiki konflik dokumen hanya di dalam kode.

## 26. Definition of Ready for Coding

Satu implementation slice siap dikerjakan ketika:

- Scope dan requirement ID dipilih.
- Dokumen authoritative yang relevan telah dibaca.
- CONFIG yang dibutuhkan mempunyai test value; production-effective value dapat menunggu hingga pilot gate bila tidak menghambat build.
- Schema/API/screen/state/permission mapping tidak ambigu.
- Acceptance criterion IDs dan test data tersedia.
- Dependency dan migration impact diketahui.
- ADR teknologi yang memengaruhi scaffold telah disetujui.

## 27. Definition of Done

Satu implementation slice selesai ketika:

- Kode, migration, OpenAPI, UI, permission, dan event sesuai kontrak.
- Semua test P0 terkait dan test negatif lulus.
- Idempotency, version conflict, atomic rollback, reversal, audit, serta outbox dibuktikan bila relevan.
- Tidak ada direct balance edit, generic status mutation, hard delete histori, atau client-authoritative total.
- Accessibility dan responsive behavior terkait lulus.
- Reconciliation zero-difference untuk posting yang terdampak.
- Dokumentasi, changelog, runbook, dan evidence index diperbarui.
- Tidak ada Critical/High defect terbuka.

## 28. Approval dan Sign-off

| Area | Approver minimum | Status |
|---|---|---|
| Product scope dan priority | Owner/Product Owner | Pending signature |
| Sales/POS dan customer | Sales/Cashier representative + Branch Manager | Pending signature |
| Inventory/transfer/delivery/return | Warehouse + Logistics + Branch Manager | Pending signature |
| Purchasing/AP/payment/cash | Purchasing + Finance | Pending signature |
| Identity/security/audit | System Admin/IT + Owner | Pending signature |
| Migration/cutover | Project Owner + setiap pilot branch | Pending signature |
| Release recommendation | Owner + module representatives | Pending acceptance evidence |

Dokumen ini dapat menjadi baseline coding setelah Product Owner menerima scope dan Gate 0 teknis diselesaikan. Pilot/go-live tetap dilarang sampai seluruh `CONFIG` P0, Acceptance Gate, dan operational readiness disahkan.

## Appendix A. Terminologi Canonical

| Istilah | Definisi |
|---|---|
| Product | Kelompok produk/identitas dagang. |
| SKU | Unit barang yang dapat distok dan ditransaksikan. |
| Customer | Entitas tunggal pengganti member/client terpisah. |
| Supplier | Pihak pemasok untuk procurement dan payable. |
| On Hand | Quantity fisik menurut inventory ledger. |
| Reserved | Quantity yang dialokasikan tetapi belum issue. |
| Available | On Hand dikurangi active Reserved. |
| In Transit | Quantity yang sudah keluar dari source tetapi belum diterima destination/final customer. |
| Posting | Atomic commit yang membuat dokumen/ledger/effect canonical. |
| Reversal | Posting kompensasi yang mempertahankan histori asli. |
| Approval | Recorded policy-driven state transition; notification bukan approval. |
| Business Date | Tanggal operasional menurut branch timezone dan period policy. |
| Source of Truth | Record/ledger authoritative yang membentuk projection atau laporan. |

## Appendix B. Locked Command Families

1. Create sales order.
2. Confirm sales order.
3. Post sales pickup.
4. Post payment receipt.
5. Post stock adjustment.
6. Dispatch stock transfer.
7. Receive stock transfer.
8. Post goods receipt.
9. Post supplier invoice.
10. Complete delivery.
11. Receive sales return.
12. Settle sales return.
13. Close cash session.
14. Act on approval.

Setiap command mengikuti request/response, atomic writes, idempotency, concurrency, permission, error, event, dan acceptance contract pada Lock API serta Acceptance Criteria.

---

_End of PRD Final v0.1 — TB Putra SR Unified Retail & Distribution System_
