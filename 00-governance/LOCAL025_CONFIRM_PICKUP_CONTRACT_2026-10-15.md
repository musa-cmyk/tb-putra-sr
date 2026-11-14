# LOCAL025 bagian 1 — konfirmasi pickup sintetis

Status: kontrak implementasi lokal, 15 Oktober 2026. Bukan keputusan angka, pajak, kredit, role usaha, atau penerimaan seluruh LOCAL025.

## Acuan dan penerimaan

CMD-02/SAL-05 dan AC-CMD-02-01..04; PRD-SAL-003/004/005, PRD-INV-004; BR-03.08/09, BR-04.02/04, BR-06.02/03/05; Lock Database Sales/stock, workflow Sales; keputusan K-PRC-02 dan SB-01..05. Menggunakan profil pajak/rounding **sintetis** LOCAL024 yang sudah disetujui. Izin membangun/menguji lokal pada delegasi mencakup bagian ini; tidak mengubah kebijakan usaha.

Bagian ini menerima DRAFT/RETURNED yang dibuat writer LOCAL024, walk-in, PICKUP, harga standar yang masih sama dengan sumber canonical, pembayaran NOT_STARTED, fee/diskon nol. RETURNED hanya dapat dipakai bila mempunyai lineage writer yang sah; bagian ini tidak membuka command RETURN. Harga manual yang sudah diterapkan harus ditolak sampai pemeriksaan ulang khusus penerapannya tersedia. Ini batas implementasi sementara, bukan kebutuhan keputusan ulang SB-01..05.

Izin `sales.order.confirm` dan `sales.order.read`, sesi/epoch serta konteks company/branch/warehouse/counter terbaru wajib. Catalog permission boleh ditambah; tidak ada grant usaha. Setiap lokasi baris harus berada dalam scope penuh dan gudang terpilih. Grant resolver tidak dapat dibentuk dari JSON dan hanya berlaku dalam transaksi yang menerbitkannya; kasir tidak memerlukan izin master pricing.

## Validasi dan efek

Versi payload harus sama dengan order terkunci. Harga, approval sumber, unit/konversi efektif, total exact, lokasi aktif/sellable dan available stock diperiksa ulang. Lineage sumber/versi dibandingkan dengan audit writer versi order yang sama. Perubahan sumber menolak agar kasir meninjau ulang; tidak mengganti harga diam-diam. Kebutuhan qty_base digabung per SKU/lokasi, termasuk baris berulang; kunci stok diurutkan SKU/lokasi. On-hand harus sama dengan jumlah inventory ledger dan reserved sama dengan sisa reservasi ACTIVE/PARTIAL; cache yang tidak cocok menolak. Kekurangan stok menolak, tanpa toleransi yang dikarang.

Satu transaksi SERIALIZABLE menulis receipt immutable, DRAFT/RETURNED → CONFIRMED dengan versi +1, audit, outbox `sales.order.confirmed`, serta receipt idempotensi. Trigger mempertahankan seluruh field bisnis, melarang konfirmasi tanpa receipt transaksi yang sama, dan tetap melarang POST. Retry serialisasi terbatas; replay harus melewati izin/scope terbaru dan mengembalikan receipt yang sama. Payload berbeda pada kunci yang sama ditolak. Kegagalan termasuk audit/outbox membatalkan seluruh efek.

Tidak ada efek inventory posting/ledger/balance/reservasi, cash, pembayaran, piutang, invoice atau delivery. PICKUP tidak mencadangkan barang; ketersediaan harus diperiksa lagi pada POST LOCAL026. Confirm bukan jaminan stok tersedia saat POST. Snapshot resolver tetap `usable_for_sale:false` karena POST belum tersedia. Default runtime tetap tertutup; hanya DB demo loopback dengan marker ownership terverifikasi dapat menjalankan command.

Pengajuan manual untuk versi order aktif juga ditahan pada bagian ini, agar konfirmasi standar tidak meninggalkan pengajuan persetujuan yang kehilangan versi subjeknya. Adapter revalidasi manual merupakan pekerjaan berikutnya berdasarkan keputusan yang sudah disetujui.

## Jalur yang ditahan

DELIVERY/reservation_policy belum dibuka. CMD-02 tidak merinci enum/default; PRD-INV-004/BR-06.05 menyebut reservasi confirmed, sedangkan BR-04.05 menyebut saat POST dan CFG-03 menjadikannya konfigurasi. Tabel reservasi saat ini khusus transfer. Perlu kontrak additive kompatibel sebelum mengubah bagian ini; jangan mengubah reservasi transfer.

Pelanggan teridentifikasi/kredit belum dibuka. Customer credit profile, canonical receivable ledger, overdue/grace dan temporary override belum ada. Jangan mengganti sumber yang tidak tersedia dengan exposure nol atau menetapkan BLOCK/WARN, limit, hari tempo, pihak penyetuju atau durasi sendiri. `reservation_policy` yang dikirim eksplisit ditolak sampai enum resminya tersedia; tidak menerima nilai rekaan dari klien.

## Bukti wajib

Native PostgreSQL/HTTP: positif, izin hilang, scope/company/sesi salah, versi stale, state invalid, harga/unit berubah, qty gabungan melebihi available, proyeksi stok tidak cocok, kebijakan belum tersedia, replay/key conflict, dua konfirmasi bersamaan, direct SQL bypass, rollback audit/outbox. Browser harus melalui server/DB nyata; proses berhenti dan receipt dibaca ulang tanpa menjalankan ulang konfirmasi. Bukti terpisah harus mencatat yang belum diuji. Baseline `.local/LOCAL025_BEFORE_2026-10-15.json` dan 167 salinan arsip melindungi LOCAL023/024. Persentase tetap 53% sampai **seluruh** paket LOCAL025 diterima.
