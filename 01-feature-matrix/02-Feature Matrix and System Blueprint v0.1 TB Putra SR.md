# Feature Matrix and System Blueprint v0.1 - TB Putra SR

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `02-Feature Matrix and System Blueprint v0.1 TB Putra SR.pdf`
- Source pages: 22
- Source SHA256: `894C0D47EDC36B5BD836F354FB2CA4032915C165FE96B70C4E3CAC8182902822`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

| STATUS | OWNER | LAST UPDATED |
| --- | --- | --- |
| Decision Draft v0.1 | TB Putra SR | 11 September 2026 |

| Field | Value |
| --- | --- |
| Penyusun | Tim Perancangan Sistem |
| Reviewer | Owner dan perwakilan operasional TB Putra SR |
| Dokumen terkait | Decision Draft v0.1 |
| Ruang lingkup | Feature matrix, arsitektur fungsional, dependency, role, kontrol, dan keputusan tahap berikutnya |

<!-- Source PDF page 2 -->

## 1 Ringkasan Eksekutif

Blueprint ini menetapkan arah sistem baru TB Putra SR sebagai satu platform untuk POS, penjualan, persediaan, pembelian, transfer antar cabang, pengiriman, retur, kas, piutang, hutang, dan laporan. Sistem baru mengambil kedalaman operasional RootScripts, pola interaksi Toqoo yang lebih mudah digunakan, serta menambah kontrol yang belum kuat pada keduanya.

> **Keputusan utama:** semua modul memakai satu sumber data. Setiap transaksi bisnis memiliki nomor, status, jejak persetujuan, dan hubungan yang dapat ditelusuri. Perubahan stok dicatat melalui inventory ledger; saldo stok hanya menjadi hasil perhitungan atau cache untuk mempercepat pembacaan. Dokumen ini adalah baseline keputusan v0.1. Ia menetapkan cakupan, prioritas, role, dependency, dan rancangan konseptual. Field database final, endpoint API, wireframe final, acceptance criteria rinci, dan permission rule tingkat aksi akan dikunci pada tahap lanjutan setelah matriks fitur disetujui.

## 2 Tujuan dan Batas Ruang Lingkup

| Tujuan | Batas v0.1 |
| --- | --- |
| Menyatukan transaksi pusat dan cabang dalam satu model data. | Belum menetapkan skema database fisik final. |
| Mencegah stok, pembayaran, dan dokumen bisnis kehilangan jejak audit. | Belum memilih vendor infrastruktur atau payment gateway. |
| Menetapkan fitur P0 sampai P2 beserta role dan dependency. | Belum menghasilkan wireframe atau desain UI final. |
| Menjadi dasar workflow, business rules, database, API, dan PRD final. | Belum menjadi kontrak implementasi atau acceptance test final. |

## 3 Prinsip Sistem Baru

- Satu database operasional dan satu definisi sumber kebenaran untuk setiap domain.

- Penjualan, pembayaran, pengiriman, retur, dan akuntansi saling terhubung tetapi memiliki lifecycle terpisah.

- Perubahan stok selalu menghasilkan ledger entry yang menunjuk ke dokumen sumber.

- Transaksi posted atau locked tidak diedit langsung. Koreksi dilakukan melalui void atau reversal yang diaudit.

- Harga minimum, negative stock, selisih kas, receipt non PO, write off, dan aksi sensitif lain memakai approval dan reason.

- Role dibatasi oleh permission dan scope cabang atau gudang, bukan hanya nama jabatan.

- Bahasa antarmuka memakai istilah Indonesia yang konsisten untuk operasi harian.

## 4 Legenda Keputusan dan Prioritas

| Kode | Makna |
| --- | --- |
| P0 | Wajib agar sistem dapat digunakan dengan aman untuk operasi inti. |
| P1 | Penting setelah core stabil atau diperlukan sebelum rollout luas. |

<!-- Source PDF page 3 -->

| Kode | Makna |
| --- | --- |
| P2 | Peningkatan bernilai yang dapat dijadwalkan setelah P0 dan P1. |
| P3 | Kandidat masa depan; belum menjadi komitmen implementasi. |

| Keputusan | Penggunaan |
| --- | --- |
| Pertahankan RootScripts | Kedalaman proses legacy menjadi acuan utama. |
| Pertahankan Toqoo | Pola Toqoo menjadi acuan utama, terutama untuk UX. |
| Gabungkan | Kemampuan kedua sistem disatukan menjadi satu workflow. |
| Perbaiki | Konsep dipakai kembali dengan kontrol atau arsitektur baru. |
| Sederhanakan | Fungsi dipertahankan dengan istilah atau langkah lebih ringkas. |
| Tambahkan | Kebutuhan baru yang tidak cukup terlihat pada sistem lama. |

<!-- Source PDF page 4 -->

## 5 Ringkasan Posisi per Modul

| Modul | Kekuatan RootScripts | Kekuatan Toqoo | Posisi Sistem Baru | Pri |
| --- | --- | --- | --- | --- |
| Organisasi dan akses | Multi cabang, gudang, counter | Pengelolaan user lebih sederhana | Gabung dan tambah permission granular | P0 |
| Produk dan harga | Satuan dan stok operasional | Produk induk, eceran, foto, barcode | Toqoo UX dengan kontrol harga | P0 |
| Penjualan dan POS | Gudang, status, locking | POS modern dan mixed payment | Gabungkan | P0 |
| Pelanggan | Member, client, payment term | Tipe customer dan deposit | Satu entity Customer | P0 |
| Pembelian | PO, receipt, partial receiving | Fitur lebih terbatas | RootScripts sebagai fondasi | P0 |
| Persediaan dan transfer | Multi lokasi, mutasi in dan out | Opname dan kartu stok | Ledger baru dan UX Toqoo | P0 |
| Pengiriman dan retur | Partial delivery dan surat jalan | UI retur lebih baik | Gabungkan | P0 |
| Keuangan dan kas | Selling versus paid | Kas harian, piutang, mixed payment | Toqoo plus ledger dan approval | P0 |
| Laporan dan kontrol | Drill down dan dokumen | Filter dan export | Satu reporting layer dan audit | P0 |

## 6 Peta Kapabilitas Target

Kapabilitas target dibagi menjadi empat lapisan. Lapisan kanal menangani interaksi pengguna. Layanan domain menjalankan proses bisnis. Layanan bersama memastikan numbering, approval, dokumen, notifikasi, dan audit konsisten. Lapisan data menyimpan transaksi, ledger, saldo, dan histori.

| Lapisan | Komponen |
| --- | --- |
| Kanal | POS kasir; back office; dashboard owner; tampilan gudang; tampilan driver |
| Layanan domain | Sales; purchasing; inventory; transfer; delivery; return; payment; receivable; payable; cash; reporting |
| Layanan bersama | Authentication; authorization; approval; numbering; document; notification; media; audit |
| Data | Master data; transaction records; inventory ledger; payment ledger; balance cache; audit log; report model |

<!-- Source PDF page 5 -->

## 7 Feature Matrix Detail

Kolom RootScripts dan Toqoo mencatat posisi fitur yang terlihat pada pembahasan sistem. Frasa tidak terlihat berarti fitur tidak dipakai sebagai bukti kemampuan existing pada v0.1 dan tetap perlu validasi operasional.

### 7A Organisasi, Akses, dan Master Data

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ORG-01 | Multi perusahaan | Belum menjadi fokus | Tidak terlihat | Tambahkan struktur company sebagai batas data tertinggi | P1 | Owner Admin | Hak akses |
| ORG-02 | Multi cabang | Ada - kuat | Terlihat sebagian | Pertahankan konsep RootScripts dan satukan konfigurasi | P0 | Owner Admin | Company |
| ORG-03 | Multi gudang | Ada - kuat | Ada lokasi SKU | Gabungkan gudang per cabang dengan stok per lokasi | P0 | Admin Gudang | Cabang |
| ORG-04 | Counter kasir | Ada | Ada POS | Pertahankan sebagai titik transaksi per cabang | P0 | Admin Kasir | Cabang User |
| ORG-05 | User dan karyawan | Ada | Ada | Gabungkan identitas user dengan profil karyawan | P0 | Admin | Cabang Role |
| ORG-06 | Role based access | Ada dasar | Ada dasar | Perbaiki menjadi permission granular dan scope cabang | P0 | Owner Admin | User Audit |
| ORG-07 | Approval berjenjang | Ada pada proses tertentu | Ada pada harga minimum | Gabungkan dan standarkan approval per nilai dan aksi | P0 | Supervisor Owner | Role Audit |
| ORG-08 | Audit log | Terlihat pada admin dan status | Tidak dominan | Tambahkan audit tidak dapat dihapus untuk aksi sensitif | P0 | Owner Auditor | Semua modul |
| ORG-09 | Nomor dokumen | Ada banyak kode | Ada nomor transaksi | Standarkan nomor unik per cabang dan jenis dokumen | P0 | Admin | Cabang Tanggal |
| ORG-10 | Bahasa dan istilah | Campuran istilah | Lebih sederhana | Gunakan istilah Indonesia yang konsisten | P1 | Semua role | Desain konten |
| ORG-11 | Konfigurasi per cabang | Ada implisit | Ada implisit | Tambahkan konfigurasi terkontrol dengan versi | P1 | Owner Admin | Cabang Audit |
| ORG-12 | Status aktif dan arsip | Ada | Ada | Pertahankan tanpa hard delete data transaksi | P0 | Admin | Audit |

<!-- Source PDF page 6 -->

### 7B Produk, Satuan, dan Harga

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PRD-01 | Produk induk | Ada dasar | Ada - baik | Pertahankan model Toqoo dan hubungkan ke SKU | P0 | Admin Produk | Kategori Brand |
| PRD-02 | SKU | Ada barang | Ada | Jadikan SKU unit stok dan transaksi | P0 | Admin Produk | Produk Satuan |
| PRD-03 | Kategori bertingkat | Ada kategori | Ada - baik | Gunakan kategori dengan parent tanpa batas level | P0 | Admin Produk | Produk |
| PRD-04 | Brand | Terlihat sebagian | Ada | Pertahankan sebagai master terpisah | P1 | Admin Produk | Produk |
| PRD-05 | Foto produk | Terbatas | Ada | Pertahankan dari Toqoo | P1 | Admin Produk | Media storage |
| PRD-06 | Barcode | Ada sebagian | Ada termasuk cetak | Gabungkan dan wajib unik per satuan jual | P0 | Admin Kasir | SKU Satuan |
| PRD-07 | Multi satuan | Ada | Ada | Gabungkan dengan faktor konversi eksplisit | P0 | Admin Kasir | SKU |
| PRD-08 | Produk eceran | Terbatas | Ada - kuat | Pertahankan konsep Toqoo | P0 | Admin Kasir | Konversi satuan |
| PRD-09 | Harga standar | Ada | Ada | Pertahankan per SKU dan satuan | P0 | Admin Produk | SKU |
| PRD-10 | Harga minimum | Terbatas | Ada | Pertahankan dengan approval bila dilanggar | P0 | Supervisor | Permission Audit |
| PRD-11 | Harga beli | Ada | Ada | Pertahankan dan pisahkan dari harga jual | P0 | Purchasing Owner | Supplier Receipt |
| PRD-12 | Harga per tipe pelanggan | Terlihat sebagian | Ada indikasi | Tambahkan price list terkontrol | P1 | Sales Supervisor | Customer Type |
| PRD-13 | Riwayat perubahan harga | Tidak dominan | Tidak dominan | Tambahkan effective date dan audit | P1 | Owner Admin | Audit |
| PRD-14 | Min dan max stok | Ada | Min ada | Gabungkan untuk perencanaan replenishment | P1 | Gudang Purchasing | Gudang SKU |
| PRD-15 | Produk nonaktif | Ada | Ada | Pertahankan dengan blok transaksi baru dan riwayat tetap | P0 | Admin Produk | Audit |

<!-- Source PDF page 7 -->

### 7C Penjualan dan POS

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SAL-01 | POS | Ada - fungsional UI lama | Ada - UX kuat | Gunakan pola Toqoo dengan kontrol RootScripts | P0 | Kasir | Produk Customer Payment |
| SAL-02 | Pencarian produk | Ada | Ada - cepat | Pertahankan pencarian dan kategori Toqoo | P0 | Kasir Sales | SKU |
| SAL-03 | Keranjang transaksi | Ada | Ada - baik | Pertahankan Toqoo dan tambah validasi stok | P0 | Kasir | POS Stock |
| SAL-04 | Pilih gudang sumber | Ada dalam transaksi | Terlihat sebagian | Pertahankan kontrol RootScripts | P0 | Kasir Gudang | Warehouse Stock |
| SAL-05 | Pilih pelanggan | Member atau buyer | Pelanggan | Satukan sebagai Customer dan izinkan walk in | P0 | Kasir Sales | Customer |
| SAL-06 | Sales assignment | Ada | Ada | Pertahankan terpisah dari kasir | P0 | Kasir Sales | User |
| SAL-07 | Kasir assignment | Ada | Ada | Pertahankan untuk jejak transaksi | P0 | Kasir | User Counter |
| SAL-08 | Diskon item | Ada | Ada | Pertahankan dengan batas permission | P0 | Kasir Supervisor | Pricing Approval |
| SAL-09 | Diskon invoice | Ada | Ada | Pertahankan dengan alasan dan batas | P0 | Kasir Supervisor | Pricing Approval |
| SAL-10 | Pajak dan biaya lain | Ada | Ada | Gabungkan sebagai komponen terstruktur | P0 | Kasir Admin | Tax Config |
| SAL-11 | Harga di bawah minimum | Kontrol terbatas | Ada konsep minimum | Blok default dan minta approval | P0 | Supervisor | Permission Audit |
| SAL-12 | Ambil sendiri | Ada implisit | Ada | Pertahankan sebagai fulfillment type | P0 | Kasir | Order |
| SAL-13 | Dikirim | Ada - kuat | Ada dasar | Pisahkan sale dan delivery order | P0 | Kasir Logistik | Delivery |
| SAL-14 | Mixed payment | Tidak dominan | Ada - kuat | Pertahankan Toqoo untuk satu invoice banyak metode | P0 | Kasir Finance | Payment |
| SAL-15 | Penjualan kredit | Selling dan paid terpisah | Ada piutang | Gabungkan dengan limit dan jatuh tempo | P0 | Sales Finance | Customer Credit |
| SAL-16 | Lock transaksi | Ada Approved dan Locked | Tidak dominan | Pertahankan lifecycle dan gunakan reversal | P0 | Supervisor Finance | Audit |
| SAL-17 | Cetak invoice dan struk | Ada | Ada | Gabungkan template per dokumen | P0 | Kasir | Document Service |

<!-- Source PDF page 8 -->

### 7D Pelanggan dan Relasi

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| CUS-01 | Customer tunggal | Member dan client | Pelanggan | Gabungkan semua istilah menjadi Customer | P0 | Sales Admin | Customer Type |
| CUS-02 | Tipe pelanggan | Member level | Retail Project Company Toko | Gunakan tipe bisnis Toqoo | P0 | Admin Sales | Pricing Credit |
| CUS-03 | Nama alias | Terbatas | Ada | Pertahankan | P1 | Sales Admin | Customer |
| CUS-04 | Alamat dan kontak | Ada | Ada | Pertahankan banyak alamat dan contact person | P0 | Sales Admin | Delivery |
| CUS-05 | NPWP | Terbatas | Ada | Pertahankan opsional sesuai tipe | P1 | Finance Admin | Invoice Tax |
| CUS-06 | KTP | Terbatas | Ada | Opsional dan dibatasi aksesnya | P1 | Finance Admin | Privacy |
| CUS-07 | Payment term | Ada | Ada | Pertahankan per customer | P0 | Finance Sales | Receivable |
| CUS-08 | Limit kredit | Ada dasar | Ada dasar | Perbaiki dengan exposure dan approval | P0 | Finance Owner | Receivable Approval |
| CUS-09 | Deposit pelanggan | Tidak dominan | Ada - baik | Pertahankan sebagai ledger terpisah | P1 | Kasir Finance | Payment Audit |
| CUS-10 | Riwayat pembelian | Ada laporan | Ada transaksi | Gabungkan menjadi timeline customer | P1 | Sales Finance | Sales Return Payment |
| CUS-11 | Membership tier | Ada Silver Gold Platinum | Tidak dominan | Sederhanakan dan jadikan opsional | P2 | Marketing | Customer Type |

<!-- Source PDF page 9 -->

### 7E Supplier dan Pembelian

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PUR-01 | Supplier | Rekanan - matang | Terbatas | Pertahankan kedalaman RootScripts | P0 | Purchasing Admin | Master Data |
| PUR-02 | Purchase request | Tidak terlihat jelas | Tidak dominan | Tambahkan sebagai tahap opsional | P1 | Gudang Purchasing | Min Stock Approval |
| PUR-03 | Purchase order | Ada - kuat | Tidak dominan | Pertahankan RootScripts | P0 | Purchasing | Supplier Product |
| PUR-04 | Approval PO | Ada status | Tidak dominan | Perbaiki berdasarkan nilai dan cabang | P0 | Supervisor Owner | Role Audit |
| PUR-05 | Goods receipt | Ada - kuat | Terbatas | Pertahankan RootScripts | P0 | Gudang Purchasing | PO Warehouse |
| PUR-06 | Partial receiving | Ada order receipt balance | Tidak jelas | Pertahankan dan catat per item | P0 | Gudang | PO Receipt |
| PUR-07 | Receipt non PO | Ada | Tidak terlihat | Pertahankan dengan approval wajib | P1 | Gudang Supervisor | Supplier Audit |
| PUR-08 | Purchase return | Ada | Ada menu | Gabungkan dan hubungkan ke receipt | P1 | Purchasing Gudang | Return Stock Payable |
| PUR-09 | Supplier invoice | Terlihat sebagian | Terlihat sebagian | Tambahkan pencocokan PO receipt invoice | P1 | Finance Purchasing | PO Receipt Payable |
| PUR-10 | Hutang supplier | Partial | Partial | Tambahkan modul payable yang utuh | P1 | Finance | Supplier Invoice |
| PUR-11 | Riwayat harga beli | Ada data | Ada pada produk | Gabungkan per supplier dan SKU | P1 | Purchasing Owner | Receipt |
| PUR-12 | Saldo supplier | Terbatas | Terbatas | Tambahkan saldo dan aging | P1 | Finance | Payable Payment |

<!-- Source PDF page 10 -->

### 7F Persediaan dan Transfer

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| INV-01 | Stok saat ini | Ada | Ada | Hitung dari ledger dan sajikan balance cepat | P0 | Gudang Kasir | Inventory Ledger |
| INV-02 | Stok per gudang | Ada - kuat | Ada lokasi SKU | Gabungkan | P0 | Gudang | Warehouse SKU |
| INV-03 | Inventory ledger | Ada konsep stock in out | Ada kartu stok | Jadikan sumber kebenaran utama | P0 | System Auditor | Semua transaksi stok |
| INV-04 | Stock balance cache | Tabel saldo | Tabel saldo | Gunakan hanya untuk performa dan rekonsiliasi | P0 | System | Ledger |
| INV-05 | Negative stock | Terlihat dapat negatif | Terlihat dapat negatif | Blok default; override beralasan dan diaudit | P0 | Supervisor | Permission Audit |
| INV-06 | Minimum stock | Ada | Ada | Pertahankan per SKU gudang | P0 | Gudang Purchasing | SKU Warehouse |
| INV-07 | Maximum stock | Ada | Tidak dominan | Pertahankan untuk replenishment | P1 | Gudang Purchasing | SKU Warehouse |
| INV-08 | Low stock alert | Ada laporan | Ada | Gabungkan alert dan daftar tindakan | P0 | Gudang Purchasing | Min Stock |
| INV-09 | Stock opname | Ada | Ada - UX baik | Gunakan UX Toqoo dengan posting ledger | P0 | Gudang Supervisor | Ledger Approval |
| INV-10 | Stock adjustment | Ada | Partial | Perbaiki dengan reason code dan approval | P0 | Gudang Supervisor | Ledger Audit |
| TRF-01 | Transfer request | Mutation out | Terbatas | Pertahankan dan tambah request formal | P0 | Gudang Cabang | Warehouse |
| TRF-02 | Approval transfer | Status dasar | Terbatas | Tambahkan approval sesuai scope | P0 | Supervisor | Role Audit |
| TRF-03 | Picking dan shipping | Ada pengiriman | Terbatas | Perjelas status picking hingga in transit | P0 | Gudang Driver | Transfer Delivery |
| TRF-04 | Penerimaan per item | Ada terima atau kembali | Tidak terlihat | Pertahankan RootScripts dan dukung parsial | P0 | Gudang Tujuan | Transfer Item |
| TRF-05 | Selisih transfer | Ada indikasi | Tidak terlihat | Tambahkan discrepancy reason dan approval | P0 | Gudang Supervisor | Audit |
| TRF-06 | Stok in transit | Status waiting | Tidak dominan | Tambahkan bucket in transit agar saldo jelas | P0 | System Finance | Ledger Transfer |
| TRF-07 | Dokumen transfer | Ada hard copy | Tidak dominan | Pertahankan nomor dan cetak dokumen | P1 | Gudang Admin | Document Service |

<!-- Source PDF page 11 -->

### 7G Pengiriman dan Retur

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DLV-01 | Delivery order | Terpisah dari sale | Basic | Pertahankan pemisahan dari invoice | P0 | Logistik | Sale Customer |
| DLV-02 | Kode pengiriman | Ada | Tidak dominan | Pertahankan unik per cabang | P0 | Logistik | Numbering |
| DLV-03 | Jadwal pengiriman | Ada | Ada | Gabungkan | P0 | Logistik Sales | Delivery Order |
| DLV-04 | Driver atau kurir | Ada - kuat | Tidak dominan | Pertahankan RootScripts | P0 | Logistik | User Vehicle |
| DLV-05 | Petugas gudang | Ada | Tidak dominan | Pertahankan untuk chain of custody | P0 | Gudang | User |
| DLV-06 | Partial delivery | Ada - kuat | Tidak jelas | Pertahankan dan lacak remaining per item | P0 | Logistik | Sale Item |
| DLV-07 | Surat jalan | Ada - resmi | Ada cetak | Gabungkan dengan template standar | P0 | Logistik | Document Service |
| DLV-08 | Proof of delivery | Tidak jelas | Tidak jelas | Tambahkan penerima waktu foto tanda tangan; GPS opsional | P1 | Driver Customer | Media Audit |
| DLV-09 | Delivery status | Ada dasar | Partial | Standarkan waiting hingga delivered atau returned | P0 | Logistik | Workflow |
| RET-01 | Retur penjualan | Ada - operasional | Ada - UX baik | Gabungkan UI Toqoo dan kontrol RootScripts | P0 | Kasir Supervisor | Invoice Item |
| RET-02 | Kondisi barang retur | Tidak rinci | Ada indikasi | Standarkan good damaged defective wrong item other | P0 | Gudang | Return Item |
| RET-03 | Restock retur | Tidak jelas | Tidak jelas | Hanya kondisi good kembali ke sellable stock | P0 | Gudang Supervisor | Ledger |
| RET-04 | Penyelesaian nilai retur | Refund ada | Ada | Dukung refund deposit atau pengurang piutang | P0 | Finance Kasir | Payment Receivable |

<!-- Source PDF page 12 -->

### 7H Pembayaran, Piutang, Hutang, dan Kas

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FIN-01 | Metode pembayaran | Ada dasar | Ada - modern | Standarkan cash transfer QRIS kartu deposit piutang giro poin | P0 | Kasir Finance | Payment Method |
| FIN-02 | Mixed payment | Tidak dominan | Ada - kuat | Pertahankan Toqoo | P0 | Kasir | Sale Payment |
| FIN-03 | Payment allocation | Selling dan paid | Ada transaksi | Alokasikan pembayaran ke satu atau lebih invoice | P0 | Finance | Invoice Receivable |
| FIN-04 | Payment proof | Tidak dominan | Ada indikasi | Tambahkan referensi bank dan lampiran | P1 | Kasir Finance | Media Audit |
| FIN-05 | Piutang | Ada dari selling minus paid | Ada | Jadikan modul dengan open partial paid overdue written off | P0 | Finance Sales | Invoice Payment |
| FIN-06 | Jatuh tempo | Ada payment term | Ada | Pertahankan dan hitung aging | P0 | Finance | Customer Term |
| FIN-07 | Kredit limit | Ada dasar | Ada dasar | Blok exposure berlebih kecuali approval | P0 | Finance Owner | Customer Receivable |
| FIN-08 | Write off | Tidak terlihat | Tidak terlihat | Tambahkan dengan approval owner dan audit | P2 | Owner Finance | Receivable Audit |
| FIN-09 | Hutang | Partial | Partial | Tambahkan lifecycle payable | P1 | Finance | Supplier Invoice |
| FIN-10 | Aging hutang | Tidak dominan | Tidak dominan | Tambahkan laporan jatuh tempo supplier | P1 | Finance | Payable |
| CASH-01 | Buka kas | Tidak dominan | Ada - kuat | Pertahankan Toqoo | P0 | Kasir | Counter Shift |
| CASH-02 | Kas masuk dan keluar | Ada transaksi | Ada | Gabungkan dengan kategori dan bukti | P0 | Kasir Finance | Cash Session |
| CASH-03 | Tutup kas | Tidak dominan | Ada - kuat | Pertahankan Toqoo dengan expected versus actual | P0 | Kasir Supervisor | Cash Session |
| CASH-04 | Selisih kas | Tidak jelas | Ada | Wajib alasan approval dan audit | P0 | Supervisor Finance | Cash Closing |
| CASH-05 | Customer deposit | Tidak dominan | Ada | Gunakan deposit ledger dan rekonsiliasi | P1 | Kasir Finance | Customer Payment |

<!-- Source PDF page 13 -->

### 7I Laporan, Dokumen, Integrasi, dan Kontrol

| ID | Fitur | RootScripts | Toqoo | Keputusan Sistem Baru | Pri | Role Utama | Dependensi |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RPT-01 | Laporan penjualan | Ada drill down | Ada | Gabungkan dan standarkan filter | P0 | Owner Manager | Sales |
| RPT-02 | Laporan stok | Ada in out balance | Ada kartu stok | Gabungkan berbasis ledger | P0 | Owner Gudang | Inventory |
| RPT-03 | Laporan pembelian | Ada order receipt balance | Partial | Pertahankan rekonsiliasi RootScripts | P1 | Purchasing Owner | PO Receipt |
| RPT-04 | Laporan pengiriman | Ada | Basic | Pertahankan status dan remaining | P1 | Logistik Owner | Delivery |
| RPT-05 | Laporan piutang dan hutang | Partial | Ada piutang | Tambahkan aging dan drill down | P0 | Finance Owner | Receivable Payable |
| RPT-06 | Laporan laba | Ada indikasi | Ada | Hitung dari harga pokok yang dapat diaudit | P1 | Owner Finance | COGS Sales |
| RPT-07 | Filter lintas modul | Ada per periode | Ada | Wajib period branch warehouse product party user status | P0 | Semua manager | Dimensions |
| RPT-08 | Export | Cetak dan laporan | Excel PDF print | Sediakan Excel CSV PDF dan print | P1 | Manager Admin | Report Service |
| DOC-01 | Dokumen bisnis | Ada banyak hard copy | Ada cetak | Standarkan invoice surat jalan receipt return transfer PO | P0 | Operasional | Numbering Templates |
| AUD-01 | Void dan reversal | Lock ada | Tidak dominan | Larangan edit transaksi posted; gunakan reversal | P0 | Supervisor Finance | Audit Ledger |
| AUD-02 | Audit trail per record | Ada admin status | Tidak dominan | Tambahkan before after actor time reason | P0 | Auditor Owner | Semua modul |
| INT-01 | API internal | Tidak dinilai | Tidak dinilai | Rancang setelah database dan rules dikunci | P1 | System Admin | Domain Model |
| INT-02 | Integrasi pembayaran | Tidak terlihat | QRIS dan bank | Sediakan adapter tanpa mengunci vendor pada v0.1 | P2 | Finance IT | API Security |
| INT-03 | Backup dan restore | Tidak terlihat | Tidak terlihat | Wajib sebelum produksi | P0 | System Admin | Database Operations |

<!-- Source PDF page 14 -->

## 8 Arsitektur Fungsional Target

Sistem baru menggunakan pembagian domain agar setiap proses memiliki tanggung jawab jelas, tetapi semua domain berbagi identitas cabang, produk, customer, supplier, user, dan dokumen referensi. Integrasi antar domain terjadi melalui service boundary dan event transaksi yang dapat diaudit.

| Komponen | Tanggung Jawab | Penyimpanan Utama | Perilaku Saat Gagal |
| --- | --- | --- | --- |
| Access and Organization | Login, role, permission, scope cabang dan gudang | User, role, branch, warehouse | Fail closed untuk aksi yang tidak berizin |
| Product and Pricing | Produk, SKU, satuan, barcode, price list, minimum price | Product master | Produk tidak valid diblok pada transaksi baru |
| Sales and POS | Cart, pricing, tax, order, invoice, fulfillment | Sales records | Tidak mem-posting bila stok atau harga gagal validasi |
| Inventory | Ledger, balance, reservation, opname, adjustment | Inventory ledger | Ledger write wajib atomic dengan posting transaksi |
| Purchasing | PO, receipt, return, supplier invoice | Purchase records | Receipt tidak mem-posting tanpa lokasi dan item valid |
| Logistics | Transfer, delivery order, surat jalan, proof of delivery | Delivery and transfer records | Status parsial dipertahankan; tidak menutup item tersisa |
| Finance | Payment, receivable, payable, cash session, deposit | Financial ledgers | Posting gagal bila alokasi tidak seimbang |
| Reporting and Audit | Drill down, export, audit trail, reconciliation | Read models and audit log | Data operasional tetap berjalan saat report tertunda |

## 9 Workflow Lintas Modul

| Workflow | Urutan Konseptual |
| --- | --- |
| Penjualan ambil sendiri | Customer -> POS -> validasi harga dan stok -> payment -> invoice -> stock out -> cash atau receivable -> report |
| Penjualan dikirim | Customer -> sale -> payment atau credit -> delivery order -> picking -> surat jalan -> delivery -> proof -> completion |
| Pembelian | Purchase request opsional -> PO -> supplier -> goods receipt -> inventory -> supplier invoice -> payable -> payment |
| Transfer cabang | Request -> approval -> picking -> shipped -> in transit -> receive per item -> discrepancy -> completed |
| Retur penjualan | Invoice -> pilih item -> qty dan kondisi -> approval -> inventory disposition -> refund deposit atau pengurang piutang |
| Kas harian | Open cash -> transaksi -> cash in atau out -> closing -> expected versus actual -> variance reason -> approval |

<!-- Source PDF page 15 -->

## 10 Lifecycle Status Utama

| Objek | Lifecycle Normal | Cabang Pengecualian |
| --- | --- | --- |
| Sale | DRAFT -> CONFIRMED -> APPROVED -> POSTED -> LOCKED | CANCELLED atau VOID melalui aturan terkontrol |
| Payment | PENDING -> VERIFIED -> POSTED | FAILED atau REVERSED |
| Receivable | OPEN -> PARTIAL -> PAID | OVERDUE atau WRITTEN OFF |
| Purchase order | DRAFT -> REQUESTED -> APPROVED -> PARTIAL RECEIVED - > RECEIVED -> CLOSED | CANCELLED |
| Transfer | DRAFT -> REQUESTED -> APPROVED -> PICKING -> SHIPPED -> IN TRANSIT -> PARTIAL RECEIVED -> RECEIVED | CANCELLED |
| Delivery | WAITING -> PREPARING -> READY -> OUT FOR DELIVERY -> DELIVERED | FAILED atau RETURNED |
| Return | DRAFT -> REQUESTED -> APPROVED -> POSTED -> SETTLED | REJECTED atau CANCELLED |
| Cash session | OPEN -> CLOSING -> CLOSED | REOPEN hanya dengan approval dan audit |

<!-- Source PDF page 16 -->

## 11 Model Data Konseptual

Daftar berikut menetapkan domain entity, bukan field database final. Nama tabel, tipe data, index, constraint, dan pola partisi akan dibahas pada tahap Lock Database.

| Domain | Entity Konseptual | Aturan Kunci |
| --- | --- | --- |
| Organisasi | companies, branches, warehouses, counters, users, employees, roles, permissions | Cabang dan gudang menjadi scope akses serta dimensi laporan |
| Produk | products, product_skus, product_units, categories, brands, price_lists | SKU dan unit conversion menjadi acuan transaksi |
| Relasi | customers, customer_addresses, customer_contacts, suppliers, payment_terms | Customer tunggal menggantikan member dan client |
| Penjualan | sales, sale_items, invoices, fulfillment choices | Sale terpisah dari payment dan delivery |
| Pembayaran | payments, payment_allocations, payment_methods, customer_deposits | Satu invoice dapat memiliki banyak payment |
| Persediaan | inventory_ledger, stock_balances, stock_reservations, stock_opnames, adjustments | Ledger adalah source of truth; balance adalah cache |
| Pembelian | purchase_requests, purchase_orders, goods_receipts, supplier_invoices, purchase_returns | Receipt mendukung parsial dan non PO terkontrol |
| Transfer | stock_transfers, transfer_items, transfer_receipts, discrepancies | Status dan penerimaan disimpan per item |
| Pengiriman | delivery_orders, deliveries, delivery_items, proof_of_delivery | Delivery memiliki nomor dan lifecycle sendiri |
| Retur | sales_returns, return_items, return_settlements | Kondisi item menentukan disposition stok |
| Keuangan | receivables, payables, cash_sessions, cash_movements, write_offs | Saldo harus dapat direkonstruksi dari transaksi |
| Kontrol | approvals, audit_logs, document_sequences, attachments, notifications | Aksi sensitif menyimpan actor time reason dan before after |

## 12 Kontrak Data dan Jaminan Sistem

- Setiap dokumen bisnis memiliki ID internal yang stabil dan nomor tampilan yang unik sesuai jenis serta scope cabang.

- Posting transaksi dan ledger terkait terjadi atomik. Tidak boleh ada invoice posted tanpa stock atau financial effect yang seharusnya.

- Permintaan posting yang sama harus idempotent agar retry tidak menggandakan stok, pembayaran, atau dokumen.

- Saldo dapat direkonstruksi dari ledger. Cache balance harus dapat direkonsiliasi dan dibangun ulang.

- Semua timestamp disimpan konsisten dan ditampilkan dalam zona waktu Asia Jakarta untuk operasi TB Putra SR.

- Status hanya berpindah melalui transisi yang diizinkan. Perubahan paksa memerlukan permission, reason, dan audit.

- Data identitas sensitif pelanggan dibatasi sesuai role dan tidak dicatat penuh di application log.

<!-- Source PDF page 17 -->

## 13 Role dan Batas Tanggung Jawab

| Role | Scope dan Tugas | Kontrol Utama |
| --- | --- | --- |
| Owner | Semua cabang; laporan konsolidasi; approval tertinggi | Harga khusus, write off, reopen kas, konfigurasi kritis |
| Admin Sistem | User, role, cabang, gudang, konfigurasi | Tidak otomatis boleh mengubah transaksi finansial |
| Supervisor Cabang | Operasi satu atau beberapa cabang | Discount exception, negative stock, void, cash variance |
| Kasir | POS, payment, buka dan tutup kas pada counter | Tidak boleh override harga atau stok tanpa approval |
| Sales | Customer, quotation atau order, riwayat account | Tidak boleh mem-posting kas tanpa permission |
| Admin Produk | Produk, SKU, kategori, unit, barcode, price list | Perubahan harga efektif diaudit |
| Purchasing | Supplier, PO, purchase return | Approval PO mengikuti nilai dan scope |
| Petugas Gudang | Receipt, picking, transfer, opname, adjustment request | Posting selisih memerlukan supervisor |
| Logistik | Delivery order, jadwal, driver, surat jalan | Tidak boleh mengubah invoice |
| Driver | Daftar pengiriman dan proof of delivery | Hanya delivery yang ditugaskan |
| Finance | Receivable, payable, payment verification, reconciliation | Write off dan reversal mengikuti approval |
| Auditor | Read only lintas transaksi dan audit log | Tidak memiliki aksi operasional |

<!-- Source PDF page 18 -->

## 14 Business Rules Kandidat

| ID | Kondisi | Aturan Usulan | Pri |
| --- | --- | --- | --- |
| BR-01 | Stok tersedia lebih kecil dari qty jual | Blok transaksi; supervisor dapat override dengan reason dan audit | P0 |
| BR-02 | Harga jual di bawah minimum | Blok sampai approval sesuai batas nilai | P0 |
| BR-03 | Transaksi sudah posted atau locked | Tidak dapat diedit atau dihapus; gunakan void atau reversal | P0 |
| BR-04 | Mixed payment | Jumlah alokasi harus sama dengan jumlah yang dibayar | P0 |
| BR-05 | Penjualan kredit | Term dan credit exposure harus valid sebelum posting | P0 |
| BR-06 | Partial receiving | PO tetap terbuka sampai sisa diterima atau ditutup resmi | P0 |
| BR-07 | Receipt non PO | Wajib supplier, reason, attachment bila perlu, dan approval | P1 |
| BR-08 | Transfer antar gudang | Qty menjadi in transit setelah ship dan on hand tujuan setelah receive | P0 |
| BR-09 | Selisih transfer | Discrepancy per item wajib reason dan approval | P0 |
| BR-10 | Retur penjualan | Qty retur tidak boleh melebihi qty yang layak diretur | P0 |
| BR-11 | Restock retur | Hanya kondisi good masuk sellable stock | P0 |
| BR-12 | Tutup kas | Expected, actual, dan variance dihitung; selisih wajib reason | P0 |
| BR-13 | Write off piutang | Wajib approval owner dan jejak audit | P2 |
| BR-14 | Nomor dokumen | Tidak boleh digunakan ulang setelah posting atau void | P0 |
| BR-15 | Hard delete transaksi | Tidak diizinkan untuk record bisnis yang pernah diposting | P0 |

<!-- Source PDF page 19 -->

## 15 Nonfunctional Baseline

| ID | Area | Baseline v0.1 | Pri |
| --- | --- | --- | --- |
| NFR-01 | Availability | Operasi POS inti tetap memiliki prosedur pemulihan yang terdokumentasi | P0 |
| NFR-02 | Performance | Pencarian produk dan tambah cart responsif pada volume katalog aktual | P0 |
| NFR-03 | Consistency | Posting finansial dan stok tidak menghasilkan efek setengah jadi | P0 |
| NFR-04 | Security | Authentication kuat, least privilege, session timeout, dan proteksi aksi sensitif | P0 |
| NFR-05 | Auditability | Actor, waktu, aksi, reason, dan perubahan nilai dapat ditelusuri | P0 |
| NFR-06 | Backup | Backup terjadwal, terenkripsi, dan uji restore sebelum produksi | P0 |
| NFR-07 | Observability | Error posting, mismatch ledger, job gagal, dan integrasi gagal menimbulkan alert | P0 |
| NFR-08 | Privacy | Akses KTP, NPWP, dan kontak mengikuti role dan kebutuhan bisnis | P1 |
| NFR-09 | Usability | Istilah, status, dan aksi utama konsisten di semua modul | P0 |
| NFR-10 | Exportability | Data transaksi dan laporan dapat diekspor dengan filter dan timestamp jelas | P1 |

## 16 Dependency Kritis

| Dependency | Isi | Dampak |
| --- | --- | --- |
| Master organisasi | Cabang, gudang, counter, user, role | Semua transaksi membutuhkan scope yang valid |
| Master produk | Produk, SKU, unit conversion, barcode, price | POS, purchase, inventory, delivery, return |
| Customer dan supplier | Identitas, alamat, term, credit settings | Sales, receivable, purchase, payable, delivery |
| Approval framework | Rule, approver, threshold, reason, status | Discount, stock override, PO, void, cash variance |
| Document numbering | Nomor unik dan template cetak | Invoice, surat jalan, transfer, PO, receipt, return |
| Ledger framework | Inventory dan financial posting | Saldo stok, kas, deposit, receivable, payable |
| Audit and observability | Audit log, error log, alert, reconciliation | Semua modul dan readiness produksi |

<!-- Source PDF page 20 -->

## 17 Risiko dan Mitigasi

| Risiko | Dampak | Mitigasi | Level |
| --- | --- | --- | --- |
| Data legacy tidak konsisten | Stok negatif, istilah ganda, nomor historis | Profiling data, mapping, opening balance, rekonsiliasi sebelum migrasi | Tinggi |
| Scope terlalu luas | ERP, POS, logistik, dan finance dibangun bersamaan | Kunci P0 dan jalankan per workflow vertikal | Tinggi |
| Permission terlalu longgar | Override atau data sensitif dapat diakses luas | Permission granular, scope cabang, approval, audit | Tinggi |
| Ledger dan balance berbeda | Saldo cepat tidak cocok dengan transaksi | Rebuild job, reconciliation report, alert mismatch | Tinggi |
| Workflow cabang berbeda | Adopsi rendah atau banyak pengecualian manual | Workshop per role dan validasi workflow sebelum wireframe | Sedang |
| Cetak dokumen tidak sesuai operasi | Surat jalan atau invoice tidak diterima pengguna | Uji template dengan dokumen nyata dan printer cabang | Sedang |
| Integrasi pembayaran gagal | Payment pending atau tercatat ganda | Idempotency key, verification, retry, manual reconciliation | Sedang |

## 18 Keputusan Terbuka

| ID | Keputusan yang Harus Dikunci | Tahap |
| --- | --- | --- |
| OD-01 | Apakah negative stock benar benar dilarang atau dapat diaktifkan per cabang? | Business Rules |
| OD-02 | Batas approval discount dan harga minimum per role berapa? | Business Rules |
| OD-03 | Apakah reservation mengurangi available stock saat order belum dibayar? | Workflow Sales |
| OD-04 | Metode costing yang dipakai untuk COGS dan stock valuation apa? | Lock Database |
| OD-05 | Apakah receipt non PO diizinkan di semua cabang? | Business Rules |
| OD-06 | Apakah partial payment dapat langsung melepaskan delivery? | Workflow Delivery |
| OD-07 | Siapa yang boleh reopen cash session dan dalam jangka waktu berapa? | Role Rules |
| OD-08 | Berapa lama dokumen, attachment, dan audit log disimpan? | Security and Operations |
| OD-09 | Integrasi pembayaran dan perangkat apa yang masuk fase pertama? | Lock API |
| OD-10 | Cabang mana yang menjadi pilot dan data opening balance tanggal berapa? | Rollout |

<!-- Source PDF page 21 -->

## 19 Urutan Penyelesaian Dokumen

| Urutan | Tahap | Output Minimum | Gate |
| --- | --- | --- | --- |
| 1 | Feature Matrix detail | Konfirmasi fitur, prioritas, owner, dependency, dan open decision | Approved |
| 2 | Workflow per modul | Swimlane, status, handoff, exception, dan dokumen sumber | Approved |
| 3 | Business Rules | Rule per kondisi, approval, formula, limit, dan exception | Locked |
| 4 | Lock Database | Entity, field, type, key, relation, index, constraint, dan migration | Locked |
| 5 | Lock API | Endpoint, payload, error, auth, idempotency, dan event | Locked |
| 6 | Wireframe | Layar, state, role view, validation, print, dan empty or error state | Approved |
| 7 | Acceptance Criteria | Scenario positif, negatif, permission, ledger, audit, dan reconciliation | Locked |
| 8 | PRD Final | Scope final, milestone, dependency, nonfunctional requirement, dan release gate | Approved for Build |

### Keputusan v0.1: lanjutkan proyek dengan Feature Matrix detail sebagai dokumen kerja berikutnya. Setiap

tahap memakai version number dan status Draft, Review, Approved, atau Locked agar perubahan requirement dapat dilacak sampai PRD final.

<!-- Source PDF page 22 -->

## Lampiran A Daftar Role Utama

Role awal yang digunakan dalam matriks: Owner, Admin Sistem, Supervisor Cabang, Kasir, Sales, Admin Produk, Purchasing, Petugas Gudang, Logistik, Driver, Finance, dan Auditor. Kombinasi role dimungkinkan, tetapi permission tetap harus dipisahkan per aksi dan scope.

## Lampiran B Terminologi Final

| Istilah Teknis | Istilah UI | Definisi |
| --- | --- | --- |
| Customer | Pelanggan | Menggantikan istilah member dan client sebagai entity terpisah |
| Supplier | Supplier | Menggantikan variasi rekanan atau partner untuk konteks pembelian |
| Goods receipt | Penerimaan Barang | Penerimaan dari purchase order atau non PO terkontrol |
| Stock transfer | Transfer Stok | Menggantikan variasi mutation atau mutasi pada UI |
| Receivable | Piutang | Tagihan kepada pelanggan |
| Payable | Hutang | Tagihan kepada supplier |
| Delivery order | Perintah Pengiriman | Dokumen logistik terpisah dari invoice |
| Proof of delivery | Bukti Pengiriman | Penerima, waktu, foto, tanda tangan, dan GPS opsional |
