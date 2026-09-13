# Decision Draft v0.1 - Integrasi Sistem TB. Putra SR

> Dikonversi dari PDF arsip menjadi Markdown terstruktur. Penanda halaman mempertahankan keterlacakan sumber; tabel direkonstruksi dari geometri PDF.

- Source PDF: `01-Decision_Draft_v0.1_TB_Putra_SR.pdf`
- Source pages: 10
- Source SHA256: `88375C2FC557EA41E1A2FFF77962557B0E8658ED66CB5ED3F26235A9EA343480`
- Conversion status: `STRUCTURED EXTRACTION - VERIFIED`

<!-- Source PDF page 1 -->

Integrasi Sistem RootScripts + Toqoo menjadi Sistem Terpadu TB. Putra SR

| Status | Draft keputusan fitur - belum PRD final |
| --- | --- |
| Basis analisis | Audit visual workflow RootScripts dan Toqoo dari screenshot operasional |
| Tujuan | Menentukan fitur yang dipertahankan, digabungkan, diperbaiki, disederhanakan, dibuang, atau ditambahkan. |
| Tanggal dokumen | 11 September 2026 |

> **Prinsip utama:** sistem baru tidak menyalin dua aplikasi secara mentah. RootScripts dipakai sebagai referensi operasional cabang, gudang, mutasi, penerimaan, dan pengiriman; Toqoo dipakai sebagai referensi POS, kas, customer, produk, pembayaran, retur, dan UX transaksi.

<!-- Source PDF page 2 -->

## 1. Ringkasan Eksekutif

Decision Draft v0.1 menjadi tahap penguncian arah sebelum Feature Matrix, workflow detail, arsitektur data, dan PRD final. Fokus dokumen ini adalah memastikan sistem baru Putra SR lebih sederhana untuk digunakan, tetapi lebih kuat pada kontrol stok, multi-cabang, logistik, piutang, kas, dan audit.

| KEPUTUSAN | JUMLAH | MAKNA |
| --- | --- | --- |
| PERTAHANKAN | 49 | Fitur sudah relevan dan tetap dibutuhkan. |
| GABUNGKAN | 8 | Fitur/konsep duplikat disatukan menjadi workflow tunggal. |
| PERBAIKI | 16 | Fitur tetap ada tetapi logika, kontrol, atau UX harus diperkuat. |
| SEDERHANAKAN | 8 | Fungsi dipertahankan dengan struktur/menu yang lebih ringkas. |
| BUANG | 7 | Tidak masuk core system baru atau diganti mekanisme yang lebih aman. |
| TAMBAHKAN | 3 | Belum terlihat lengkap pada sistem lama tetapi dibutuhkan sistem baru. |

### Prinsip desain yang harus menjadi batas sistem baru

| Satu sumber data | Public catalog, POS, stok, harga, customer, dan laporan membaca master data yang sama. |
| --- | --- |
| Stock ledger, bukan edit<br>saldo | Setiap perubahan stok berasal dari dokumen/movement yang dapat ditelusuri. |
| Transaksi final immutable | Koreksi dilakukan melalui return, reversal, adjustment, atau void beralasan dan berizin. |
| Role separation | Sales menjual, Kasir menerima uang, Gudang memegang barang, Purchasing membeli, Finance<br>mengontrol uang, Manager menyetujui pengecualian. |
| Multi-cabang native | Cabang, gudang, transfer, laporan konsolidasi, dan hak akses cabang harus menjadi kemampuan inti. |
| UI lebih ringkas | Jangan menyalin sidebar lama. Menu dibangun berdasarkan domain bisnis dan workflow. |

<!-- Source PDF page 3 -->

## 2. Daftar Keputusan Fitur

Tabel berikut adalah keputusan sementara v0.1. Item-item ini akan menjadi input utama untuk Feature Matrix RootScripts vs Toqoo vs Sistem Baru pada langkah berikutnya.

| DOMAIN | FITUR / KONSEP | KEPUTUSAN | BENTUK DI SISTEM BARU | ALASAN |
| --- | --- | --- | --- | --- |
| ORGANISASI &<br>CABANG | Multi cabang / toko | PERTAHANKAN | Satu akun dapat mengakses cabang sesuai permission; tersedia<br>branch switcher. | Kebutuhan multi-cabang nyata terlihat di RootScripts dan<br>menjadi fondasi konsolidasi Putra SR. |
| ORGANISASI &<br>CABANG | Gudang per cabang | PERTAHANKAN | Setiap cabang dapat memiliki satu atau lebih warehouse/lokasi stok. | Stok perlu diketahui secara fisik per lokasi, bukan hanya per<br>toko. |
| ORGANISASI &<br>CABANG | Admin / departemen /<br>pengguna | GABUNGKAN | Satukan menjadi Organization & Access Management. | Mengurangi menu yang terfragmentasi dan memudahkan<br>pengelolaan hak akses. |
| ORGANISASI &<br>CABANG | Role & permission | PERBAIKI | RBAC per modul, aksi, dan cabang; approval terpisah dari akses<br>menu. | Sistem menyentuh uang dan stok sehingga permission harus<br>lebih granular. |
| INVENTORY | Mutasi Keluar / Mutasi<br>Masuk | GABUNGKAN | Satu dokumen Stock Transfer dengan source, destination, dan status. | Dua transaksi terpisah rawan mismatch dan sulit diaudit. |
| INVENTORY | Status transfer Waiting /<br>Shipped / Received | PERTAHANKAN | Gunakan timeline: Draft - Approved - Shipped - Partially Received -<br>Received. | Memberi visibilitas posisi barang antar cabang. |
| INVENTORY | Partial receiving mutasi | PERTAHANKAN | Cabang penerima dapat menerima sebagian qty dan menyisakan<br>outstanding. | Pengiriman material sering terjadi bertahap. |
| INVENTORY | Stock movement ledger | PERBAIKI | Semua perubahan stok wajib menghasilkan movement: sale,<br>purchase, return, transfer, opname, adjustment. | Saldo stok harus dapat direkonstruksi dan diaudit. |
| INVENTORY | Edit angka stok langsung | BUANG | Saldo stok tidak boleh diedit langsung; gunakan<br>movement/adjustment. | Menghindari stok berubah tanpa jejak. |
| INVENTORY | Stok negatif | PERBAIKI | Policy per produk/cabang: Block, Warn, atau Allow with Approval. | Screenshot menunjukkan stok negatif sebagai risiko besar<br>terhadap akurasi inventory. |
| INVENTORY | Stock opname | PERBAIKI | System Qty vs Physical Qty - Difference - Approval - Adjustment. | Toqoo sudah memiliki dasar baik, tetapi perlu workflow audit<br>yang lengkap. |
| INVENTORY | Low stock | PERTAHANKAN | Notifikasi berdasarkan minimum stock dan reorder threshold. | Mendukung purchasing dan mencegah kehabisan barang. |
| INVENTORY | Max stock | PERTAHANKAN | Field opsional untuk perencanaan reorder dan overstock. | Berguna untuk pembelian, tetapi tidak wajib untuk semua SKU. |
| INVENTORY | Produk terlaris | PERTAHANKAN | Tampilkan pada dashboard dan report per periode/cabang. | Membantu keputusan stok dan pembelian. |
| PEMBELIAN | Pesanan supplier | PERTAHANKAN | Purchase Order formal dengan supplier, item, qty, harga, termin, dan<br>status. | RootScripts menunjukkan procurement sebagai proses penting. |
| PEMBELIAN | Penerimaan berdasarkan<br>pesanan | PERTAHANKAN | PO - Goods Receipt - update stok - invoice supplier. | Menjaga kecocokan barang yang dipesan dan diterima. |

<!-- Source PDF page 4 -->

| DOMAIN | FITUR / KONSEP | KEPUTUSAN | BENTUK DI SISTEM BARU | ALASAN |
| --- | --- | --- | --- | --- |
| PEMBELIAN | Penerimaan tanpa order | SEDERHANAKAN | Tetap ada sebagai Direct Receipt di dalam modul Pembelian. | Fungsi tetap dibutuhkan, tetapi tidak perlu menjadi menu besar<br>terpisah. |
| PEMBELIAN | Pesanan / penerimaan /<br>non-order | GABUNGKAN | Satu modul Pembelian berisi PO, Goods Receipt, Direct Receipt, dan<br>Return. | Workflow lebih mudah dipahami pengguna. |
| PEMBELIAN | Supplier / Rekanan | GABUNGKAN | Gunakan Contact master dengan role Supplier atau Both. | Istilah berbeda pada sistem lama sebaiknya disatukan. |
| PEMBELIAN | Utang supplier | TAMBAHKAN | Account Payable terhubung purchase invoice, due date, payment,<br>dan aging. | Diperlukan untuk melengkapi sisi finansial procurement. |
| PENJUALAN & POS | POS visual berbasis kartu<br>produk | PERTAHANKAN | Pertahankan pola Toqoo: search, barcode, kategori, gambar, stok,<br>dan harga. | Lebih cepat dan intuitif untuk kasir. |
| PENJUALAN & POS | Keranjang / antrean POS | PERTAHANKAN | Hold / resume transaction untuk melayani beberapa pembeli. | Berguna pada kondisi kasir sibuk. |
| PENJUALAN & POS | Reset keranjang | PERTAHANKAN | Clear cart dengan konfirmasi. | Fungsi dasar yang aman dan familiar. |
| PENJUALAN & POS | Ambil sendiri / Dikirim | PERTAHANKAN | Pilihan fulfillment saat checkout. | Mencerminkan kebutuhan operasional toko bangunan. |
| PENJUALAN & POS | Tanggal pengiriman | PERTAHANKAN | Schedule delivery terhubung invoice/delivery order. | Pengiriman material sering dijadwalkan terpisah dari tanggal<br>transaksi. |
| PENJUALAN & POS | Sales dan Kasir | PERTAHANKAN | Pisahkan sales_person_id dan cashier_id. | Peran menjual dan menerima pembayaran berbeda dan perlu<br>dilaporkan terpisah. |
| PENJUALAN & POS | Faktur pajak / non-faktur | PERTAHANKAN | Invoice type pada checkout. | Relevan untuk pelanggan perusahaan/proyek. |
| PENJUALAN & POS | Nomor PO / SO pelanggan | PERTAHANKAN | External reference number pada transaksi. | Penting untuk pelanggan B2B/project. |
| PENJUALAN & POS | Catatan transaksi | PERTAHANKAN | Template notes + custom notes. | Membantu konsistensi informasi pada invoice/surat jalan. |
| PENJUALAN & POS | Transaksi final / locked | PERTAHANKAN | Finalized transaction immutable; perubahan melalui<br>reversal/return/void. | Menjaga integritas finansial dan audit trail. |
| PENJUALAN & POS | Delete transaksi | BUANG | Jangan hapus transaksi final; gunakan void/cancel/reversal. | Transaksi keuangan tidak boleh hilang dari histori. |
| PENJUALAN & POS | Reprocess RootScripts | BUANG | Ganti dengan Void / Reopen / Correct dengan alasan dan approval. | Istilah dan efek reprocess terlalu ambigu untuk audit. |
| HARGA & PRODUK | Produk Induk / Produk<br>Eceran | PERBAIKI | Satu Product dengan banyak Sales Unit / Packaging Conversion. | Mengurangi data duplikat namun tetap mempertahankan<br>konversi eceran. |
| HARGA & PRODUK | Satuan | PERTAHANKAN | Unit master + conversion factor per produk. | Karakter toko bangunan sangat bergantung pada Pcs, Sak, Dus,<br>Kg, Meter, Batang, Kubik, dll. |
| HARGA & PRODUK | Kategori 1 / 2 / 3 | SEDERHANAKAN | Gunakan hierarchical category tanpa jumlah level yang dikunci. | Lebih fleksibel dan tidak memerlukan tiga struktur kategori<br>terpisah. |
| HARGA & PRODUK | Brand | PERTAHANKAN | Brand master untuk filter, laporan, dan product master. | Berguna dalam katalog dan pembelian. |
| HARGA & PRODUK | Barcode | PERTAHANKAN | Barcode dapat ditempel pada SKU/unit dan dicetak batch. | Mempercepat transaksi kasir dan identifikasi barang. |
| HARGA & PRODUK | Harga minimum | PERBAIKI | Minimum selling price sebagai batas kasir; override butuh approval. | Mencegah penjualan di bawah batas margin. |

<!-- Source PDF page 5 -->

| DOMAIN | FITUR / KONSEP | KEPUTUSAN | BENTUK DI SISTEM BARU | ALASAN |
| --- | --- | --- | --- | --- |
| HARGA & PRODUK | Harga standar | PERTAHANKAN | Standard retail selling price. | Dasar harga POS. |
| HARGA & PRODUK | Harga grosir / project | TAMBAHKAN | Price list berdasarkan customer type/tier/contract. | Sangat sesuai dengan karakter pelanggan Putra SR. |
| HARGA & PRODUK | Perubahan harga bebas oleh<br>kasir | PERBAIKI | Boleh sampai minimum price; di bawahnya perlu approval. | Menyeimbangkan fleksibilitas kasir dan kontrol margin. |
| HARGA & PRODUK | Diskon persen / rupiah | PERTAHANKAN | Discount per item dan per transaksi. | Toqoo sudah memiliki pola yang sesuai kebutuhan. |
| HARGA & PRODUK | Bonus item | PERTAHANKAN | Flag promotional/free item dengan jejak stock movement. | Berguna untuk promo dan bonus supplier. |
| CUSTOMER &<br>RELASI | Member / Klien / Pelanggan | GABUNGKAN | Satu Customer master. | Konsep pelanggan tersebar di dua sistem dan perlu satu sumber<br>data. |
| CUSTOMER &<br>RELASI | Customer dan Supplier | GABUNGKAN | Satu Contact master; role = Customer / Supplier / Both. | Satu badan usaha dapat memiliki lebih dari satu hubungan<br>bisnis. |
| CUSTOMER &<br>RELASI | Tipe pelanggan | PERTAHANKAN | Retail, Project, Toko, Perusahaan; extensible. | Lebih relevan untuk pricing, term, dan reporting. |
| CUSTOMER &<br>RELASI | Gold / Silver / Platinum | SEDERHANAKAN | Jadikan Customer Tier opsional untuk loyalty/pricing. | Bukan struktur utama customer dan tidak semua bisnis<br>memerlukannya. |
| CUSTOMER &<br>RELASI | Nama alias | PERTAHANKAN | Alias untuk pencarian lokal/identitas pelanggan yang familiar. | Berguna pada basis customer lokal. |
| CUSTOMER &<br>RELASI | Contact person | PERTAHANKAN | Contact person untuk perusahaan/project. | Diperlukan pada transaksi B2B. |
| CUSTOMER &<br>RELASI | Payment term | PERBAIKI | 0/7/14/30/45 hari atau custom; terhubung due date. | Fondasi piutang dan credit control. |
| CUSTOMER &<br>RELASI | NPWP | PERTAHANKAN | Opsional sesuai tipe customer dan kebutuhan pajak. | Diperlukan untuk pelanggan badan usaha tertentu. |
| CUSTOMER &<br>RELASI | KTP customer | SEDERHANAKAN | Hanya jika diperlukan untuk kredit/piutang tertentu. | Jangan mewajibkan data sensitif untuk transaksi cash biasa. |
| PEMBAYARAN &<br>KEUANGAN | Tunai | PERTAHANKAN | Payment method inti. | Kebutuhan dasar transaksi. |
| PEMBAYARAN &<br>KEUANGAN | Transfer bank | PERTAHANKAN | Terhubung company bank account dan rekonsiliasi. | Digunakan pelanggan dan membantu kontrol penerimaan. |
| PEMBAYARAN &<br>KEUANGAN | Debit/Kredit | PERTAHANKAN | Payment method opsional sesuai perangkat/merchant. | Menambah fleksibilitas settlement. |
| PEMBAYARAN &<br>KEUANGAN | Giro | PERTAHANKAN | Payment instrument opsional untuk B2B. | Masih relevan pada transaksi tertentu. |
| PEMBAYARAN &<br>KEUANGAN | Multi metode pembayaran | PERBAIKI | Split payment: cash + transfer + deposit + piutang. | Sangat berguna untuk transaksi bernilai besar. |

<!-- Source PDF page 6 -->

| DOMAIN | FITUR / KONSEP | KEPUTUSAN | BENTUK DI SISTEM BARU | ALASAN |
| --- | --- | --- | --- | --- |
| PEMBAYARAN &<br>KEUANGAN | Piutang | PERBAIKI | Receivable ledger, due date, partial payment, aging, history. | Kebutuhan inti pada pelanggan proyek/tempo. |
| PEMBAYARAN &<br>KEUANGAN | Deposit customer | PERTAHANKAN | Customer wallet/deposit ledger dengan top-up dan withdraw. | Toqoo sudah memiliki konsep yang berguna. |
| PEMBAYARAN &<br>KEUANGAN | Customer Point | SEDERHANAKAN | Jadikan loyalty module opsional. | Bukan kebutuhan inti sistem toko bangunan. |
| PEMBAYARAN &<br>KEUANGAN | Kas Harian | PERTAHANKAN | Cash session per kasir dan per shift. | Salah satu fitur terbaik Toqoo untuk kontrol operasional kas. |
| PEMBAYARAN &<br>KEUANGAN | Buka Kas | PERTAHANKAN | Opening balance dan waktu buka. | Mendukung rekonsiliasi kasir. |
| PEMBAYARAN &<br>KEUANGAN | Tutup Kas | PERBAIKI | Expected cash vs actual cash + selisih + approval jika perlu. | Menjadikan cash closing lebih akuntabel. |
| PEMBAYARAN &<br>KEUANGAN | Kas masuk / keluar tersebar | GABUNGKAN | Financial Ledger dengan category dan source document. | Mengurangi mekanisme terpisah dan memudahkan laporan. |
| RETUR | Retur Penjualan | PERTAHANKAN | Return harus mengacu invoice original. | Menjaga harga historis, diskon, dan kontrol transaksi. |
| RETUR | Retur Pembelian | PERTAHANKAN | Return mengacu goods receipt/purchase. | Diperlukan untuk supplier. |
| RETUR | Kondisi barang retur | PERBAIKI | Sellable / Damaged / Quarantine; efek stok berbeda. | Tidak semua retur boleh kembali menjadi stok jual. |
| RETUR | Approval retur | PERTAHANKAN | Submitted - Approved/Rejected - Completed. | Mengurangi penyalahgunaan retur. |
| RETUR | Nilai retur | PERTAHANKAN | Hitung dari harga transaksi historis dan discount asli. | Menghindari refund memakai harga saat ini. |
| LOGISTIK | Driver / Courier | PERTAHANKAN | Master driver dan assignment pada Delivery Order / Transfer. | RootScripts menunjukkan proses pengiriman aktif dan rutin. |
| LOGISTIK | Pengiriman penjualan | GABUNGKAN | Invoice - Delivery Order - Surat Jalan - Delivered. | Jangan jadikan pengiriman modul yang terputus dari transaksi. |
| LOGISTIK | Penerima / telepon / alamat<br>kirim | PERTAHANKAN | Shipping contact dapat berbeda dari customer master. | Pelanggan proyek sering meminta barang dikirim ke lokasi<br>berbeda. |
| LOGISTIK | Surat jalan | PERTAHANKAN | Dokumen delivery terhubung invoice/transfer dan driver. | Dokumen operasional penting untuk material bangunan. |
| LAPORAN | Laporan stok | PERTAHANKAN | Report Center dengan filter periode, cabang, warehouse, SKU. | Kebutuhan manajemen dasar. |
| LAPORAN | Laporan penjualan | PERBAIKI | Filter cabang, cashier, sales, customer, product, payment method. | Owner membutuhkan analisis lebih granular daripada laporan<br>lama. |
| LAPORAN | Banyak halaman laporan<br>terpisah | SEDERHANAKAN | Satu Report Center dengan kategori laporan. | Navigasi lebih rapi dan mudah dipelajari. |
| LAPORAN | Download report | PERTAHANKAN | Excel / CSV / PDF / Print sesuai jenis laporan. | Kebutuhan operasional dan audit. |
| PRINTING | Dot Matrix | PERTAHANKAN | Print profile untuk nota/surat jalan. | Masih relevan pada operasional toko yang memakai printer<br>lama. |

<!-- Source PDF page 7 -->

| DOMAIN | FITUR / KONSEP | KEPUTUSAN | BENTUK DI SISTEM BARU | ALASAN |
| --- | --- | --- | --- | --- |
| PRINTING | Thermal | PERTAHANKAN | 58/80 mm receipt profile. | Kebutuhan kasir cepat. |
| PRINTING | Inkjet / A5 | PERTAHANKAN | Invoice/nota A5 dan dokumen formal. | Cocok untuk transaksi proyek/besar. |
| PRINTING | Tombol print terpisah-pisah | SEDERHANAKAN | Satu Print menu: dokumen - template - printer/profile. | Mengurangi kebingungan antarmuka. |
| DASHBOARD | Dashboard tile RootScripts | PERBAIKI | KPI + alerts + quick actions + branch comparison. | Dashboard harus memberi insight, bukan hanya kumpulan<br>shortcut. |
| DASHBOARD | Dashboard per cabang | PERTAHANKAN | Branch dashboard + consolidated dashboard. | Owner perlu melihat cabang individual dan grup. |
| PLATFORM | Credit Subscription Toqoo | BUANG | Tidak masuk core kecuali ada kebutuhan bisnis khusus. | Lebih tampak sebagai fitur platform/vendor daripada proses<br>internal toko. |
| PLATFORM | Ticket Support Toqoo | BUANG | Ganti Help/Support sederhana bila diperlukan. | Bukan fungsi inti operasional Putra SR. |
| PLATFORM | Link e-commerce Toqoo | SEDERHANAKAN | Pisahkan sebagai Public Catalog / E-commerce module. | Backoffice dan public commerce sebaiknya tidak bercampur. |
| PLATFORM | Branding RootScripts / Toqoo | BUANG | Gunakan full branding TB. Putra SR. | Sistem baru harus memiliki identitas sendiri. |
| PLATFORM | Powered by vendor | BUANG | Tidak diperlukan pada sistem internal baru. | Mendukung brand ownership. |
| PLATFORM | Bahasa campuran<br>Indonesia/English | PERBAIKI | Gunakan i18n terpusat; semua label, status, modal, report, dan print<br>memakai translation key. | Mencegah halaman hanya berubah sebagian saat bahasa<br>diganti. |
| SECURITY & AUDIT | Audit trail | TAMBAHKAN | Simpan user, timestamp, action, before/after, reason, source<br>IP/device jika relevan. | Diperlukan untuk investigasi perubahan stok, harga, dan<br>transaksi. |
| SECURITY & AUDIT | Soft delete master | PERBAIKI | Master boleh nonaktif/soft delete; transaksi finansial tidak boleh<br>dihapus. | Menjaga referensi historis tanpa mengganggu data aktif. |

<!-- Source PDF page 8 -->

## 3. Struktur Modul Target

Struktur di bawah ini bukan sitemap final, tetapi bentuk domain yang disarankan agar sistem baru tidak mewarisi kompleksitas navigasi RootScripts maupun penyebaran menu Toqoo.

| MODUL | CAKUPAN |
| --- | --- |
| Dashboard | KPI grup/cabang, omzet, transaksi, gross profit, piutang, utang, low stock, top product, delivery, alert & quick action. |
| Penjualan | POS, order/invoice, pembayaran, piutang, retur penjualan, hold transaction. |
| Pembelian | Purchase Order, Direct Receipt, Goods Receipt, supplier invoice, utang, retur pembelian. |
| Inventory | Stok, stock movement, stock opname, adjustment, transfer antar cabang, low stock. |
| Logistik | Delivery Order, driver/courier, schedule, surat jalan, proof of delivery. |
| Produk | Product/SKU, unit conversion, kategori, brand, barcode, pricing, price list. |
| Relasi | Customer, supplier, contact person, customer type, payment term. |
| Keuangan | Kas Harian, cash in/out, deposit, bank, receivable/payable, financial ledger. |
| Laporan | Sales, purchase, stock, finance, receivable/payable, cashier, branch comparison. |
| Organisasi & Pengaturan | Cabang, gudang, sales, user, role/permission, tax, numbering, printer, language, stock policy. |

## 4. Keputusan Strategis yang Harus Dikunci

Jangan mempertahankan struktur RootScripts kuat pada operasi cabang/gudang, sedangkan Toqoo kuat pada POS/finance/UX.

## 01

menu salah satu sistem secara utuh. Sistem baru harus disusun ulang berdasarkan workflow bisnis.

Penjualan, pembelian, penerimaan, retur, transfer, opname, bonus, dan pembatalan semuanya

## 02 Stok adalah pusat integrasi.

harus menghasilkan stock movement.

Transaksi keuangan dan inventory Setelah final, koreksi menggunakan reversal, return, adjustment, atau void dengan alasan,

## 03

tidak boleh hilang. timestamp, user, dan bila perlu approval.

<!-- Source PDF page 9 -->

Role menentukan aksi, bukan hanya Harga di bawah minimum, stock adjustment, void, retur besar, dan credit override membutuhkan

## 04

menu. action permission/approval.

Branch scope, warehouse, stock transfer, delivery, cash session, dan laporan konsolidasi tidak

## 05 Multi-cabang harus native sejak awal.

boleh ditambahkan belakangan.

<!-- Source PDF page 10 -->

## 5. Ringkasan Prioritas

| Field | Value |
| --- | --- |
| WAJIB DIPERTAHANKAN | POS Toqoo; Kas Harian; unit conversion; customer/payment term; piutang; retur; multi-cabang; mutasi; penerimaan;<br>delivery; driver; surat jalan; laporan. |

| Field | Value |
| --- | --- |
| WAJIB DIGABUNGKAN | Customer/member/client; supplier/rekanan; mutasi masuk/keluar; purchasing/order/receipt; kas/ledger;<br>admin/user/departemen. |

| Field | Value |
| --- | --- |
| WAJIB DIPERBAIKI | Stok negatif; audit trail; approval harga/diskon; cancellation/reprocess; unit conversion; piutang/utang; laporan<br>konsolidasi cabang. |

| Field | Value |
| --- | --- |
| WAJIB DISEDERHANAKAN | Struktur menu; laporan tersebar; kategori 1/2/3; print action; direct/non-order receipt; loyalty/tier yang bukan inti. |

| Field | Value |
| --- | --- |
| LAYAK DIBUANG DARI CORE | Ticket Support Toqoo; Credit Subscription vendor; branding vendor; mekanisme Reprocess lama; delete transaksi final. |

| Field | Value |
| --- | --- |
| PERLU DITAMBAHKAN | Account payable, price list project/grosir, audit trail kuat, stock policy, consolidated dashboard, approval workflow. |

## 6. Batas Decision Draft v0.1

Dokumen ini belum menentukan field database final, endpoint API, wireframe final, acceptance criteria detail, atau rule per role secara lengkap. Hal-hal tersebut baru dikunci setelah Feature Matrix dan workflow baru selesai. Karena itu, Decision Draft v0.1 harus diperlakukan sebagai dokumen arah produk, bukan spesifikasi implementasi final.

| LANGKAH BERIKUTNYA | Membuat Feature Matrix: RootScripts vs Toqoo vs Sistem Baru. Matrix tersebut akan memetakan keberadaan fitur,<br>kelebihan/kekurangan, keputusan final, prioritas, role pengguna, dan dependency sebelum workflow serta PRD final<br>dibuat. |
| --- | --- |
