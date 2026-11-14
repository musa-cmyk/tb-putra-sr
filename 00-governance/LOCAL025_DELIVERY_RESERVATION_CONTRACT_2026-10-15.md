# LOCAL025 bagian 4 - reservasi delivery ON_CONFIRM

Status: kontrak implementasi lokal berdasarkan **L025-RSV-01 yang telah disetujui owner**. Baseline `.local/LOCAL025_PART4_BEFORE_2026-10-15.json` melindungi 226 WIP dan bukti bagian 3, total 250 path unik. HEAD/staging tetap. Tidak ditemukan proses proyek aktif sebelum tahap ini. Semua bukti bagian 1–3 dipertahankan sebagai bukti sesuai schema/source masing-masing.

## Acuan dan cakupan

PRD-SAL-003/004/005, PRD-INV-001..004; BR-04.02/04/05/07/09, BR-06.03/05/06; SAL-04/05/08, CMD-02; AC-CMD-02-01..04, AC-SAL-02-03/04 dan AC-INV-01-03/04 serta AC-GEN untuk scope/sesi/idempotensi/rollback. Acuan: PRD dan Lock Database/API, F2-A Transfer Addendum DEC-F2A5-01..05, keputusan owner reservasi/intent, kontrak pickup/manual/intent bagian 1–3. Keputusan timing demo ON_CONFIRM mengalahkan timing lama BR-04.05 pada batas ini; issue tetap saat dispatch dan bukan saat confirm.

Bagian ini membangun reservasi delivery tunai sintetis serta pelepasan melalui pembatalan sebelum posting. Tidak mengaktifkan kredit, invoice, pembayaran, kas/AR, dispatch/POD, data/UAT/grant usaha, hosting, publikasi atau F0-B core. Pelanggan teridentifikasi tetap mengikuti gate yang belum lengkap; jalur walk-in CASH tidak ditafsirkan sebagai data penerima/alamat untuk delivery order. Kontak/alamat wajib fulfillment fisik tetap harus dipenuhi pada modul Delivery sebelum picking/dispatch.

## Konfigurasi tanpa default

Timing yang didukung untuk demo ini hanya **ON_CONFIRM**. Pengaturan company efektif disimpan sebagai draf tidak aktif, beralasan, berversi dan diaktifkan melalui subject adapter F0-B existing dengan checker independen sesuai policy yang tersedia. Tidak memberi role/checker/grant bawaan. Tidak menulis ulang core F0-B. Tidak ada konfigurasi usaha atau angka yang disisipkan migration/seed.

Mode expiry harus eksplisit: pelepasan manual tanpa expiry otomatis atau durasi tetap positif yang dikonfigurasi. Lock Database mengizinkan expires_at NULL; BR-06.06/CFG-03 menyerahkan durasi ke konfigurasi. Tidak memilih mode/durasi otomatis bila konfigurasi belum lengkap, belum disahkan, sudah tidak berlaku, overlap atau tidak tersedia. Enum/angka dari body confirm tidak menggantikan konfigurasi canonical. Owner kemudian menyetujui demo **MANUAL_RELEASE** tanpa expiry otomatis melalui [L025-RSV-02](LOCAL025_MANUAL_RELEASE_DEMO_OWNER_DECISION_2026-10-15.md). Keputusan itu khusus demo sintetis; tidak memilih durasi/default usaha. FIXED_DURATION tetap ditolak saat confirm sampai aturan dan worker lengkap. Fixture tidak mengaktifkan konfigurasi atau akun usaha/UAT.

## Struktur kompatibel transfer

Migration additive berikutnya mempertahankan quantity/consumption, FK transfer, unique transfer-line, histori terminal dan semua efek transfer existing. Parent Sales ditambahkan sebagai alternatif yang eksklusif: tepat satu pasangan parent transfer atau pasangan order/item Sales yang sah pada company/SKU/lokasi yang sama. Transfer palsu untuk Sales dilarang. Identitas source generik dapat diturunkan secara generated dari parent sehingga row historis tidak dibackfill melalui UPDATE dan tetap tidak dapat dipindahkan sumbernya.

Satu reservasi aktif per source line/lokasi, quantity > 0, consumption monoton dan histori terminal tidak dapat diubah/dihapus. Transfer yang sudah ada tidak memperoleh expiry, policy Sales atau perubahan lifecycle dari tahap ini. Pembacaan reservasi harus tetap memperlihatkan transfer dan menambahkan sumber Sales dengan permission/scope gudang yang sama; tidak menghilangkan Sales karena JOIN khusus transfer. Kontrak/API/UI existing transfer dipertahankan, source Sales ditampilkan dengan label yang benar.

## Otoritas, state dan efek atomik

Confirm tetap memerlukan sales.order.confirm/read, sesi/epoch terbaru dan company/branch/warehouse/counter penuh dengan DENY menang. Grant Sales yang sudah terikat transaksi/order dipakai untuk walk-in delivery juga, karena penyerahan tidak mengganti sumber harga; tidak memberi hak Master/Inventory tambahan. Writer/lookup source untuk walk-in tetap canonical dan seluruh line terikat scope. Harga manual/lampiran/checker tetap diperiksa ulang sesuai bagian 2, intent CASH sesuai bagian 3.

DRAFT/RETURNED menuju CONFIRMED hanya bila versi, harga/unit/total, konfigurasi dan stok evaluable. Kebutuhan gabungan SKU/lokasi dikunci secara deterministik bersama protokol advisory inventory existing; inventory_ledger/on-hand tidak berubah. Reservasi per baris, reserved/available cache, header/versi, witness immutable, audit, outbox dan idempotensi commit/rollback bersama. On-hand harus cocok ledger dan reserved harus cocok seluruh source ACTIVE/PARTIAL. Tidak memaksa cache menjadi benar ketika rekonsiliasi gagal.

SAL-08 memakai sales.order.cancel/read dan konteks/scope terbaru, expected version, idempotency key dan reason code aktif yang sesuai serta catatan bila wajib. Sebelum POST/efek uang, pembatalan eksplisit pada bagian ini mengubah DRAFT/CONFIRMED menjadi CANCELLED dan melepas seluruh sisa reservasi Sales milik order itu. Lock API juga mengenal APPROVED; state itu belum dibuka pada slice ini. RETURNED tetap untuk edit/reconfirm sesuai DEC-002, tidak diasumsikan mendapat transisi cancel baru. Tidak menyentuh reservasi transfer, tidak menulis inventory ledger, tidak membatalkan approval/application historis. Approval manual yang masih menunggu menahan pembatalan agar tidak membuat request stale yang tidak dapat ditutup. Reason yang membutuhkan bukti belum tersedia ditolak sampai port yang benar ada, tanpa melonggarkan flag.

Namespace teknis alasan adalah **sales.cancel**. Pembacaan pilihan alasan memakai command context yang mengautorisasi ulang seluruh scope pesanan; tidak memerlukan atau menambah grant Master. Migration tidak membuat alasan usaha. Alasan fixture jelas sintetis. Header/context Inventory yang sudah ada tetap berlaku: endpoint Inventory memerlukan company scope sebelum penyaringan gudang; demo memakai reviewer sintetis yang sesuai, dan membuktikan akun kasir dengan scope cabang tetap ditolak.

Receipt cancel/witness harus immutable dan commit dengan header serta seluruh pelepasan. Replay mengautorisasi ulang actor/scope terbaru tetapi mengembalikan receipt dan ID yang sama; payload lain pada key sama ditolak. Config berubah tidak menghalangi pelepasan stok lama yang sah. Expiry tidak boleh menambah available hanya karena jam lewat tanpa command pelepasan/cache yang atomik. Worker/command expiry dan boundary persis waktunya merupakan tahap terarah terpisah jika mode durasi dipakai; tidak mengaktifkan scheduler atau memilih waktu usaha sendiri.

## Bukti penerimaan

Uji berurutan di DB sintetis baru: konfigurasi kosong/draft/overlap/tidak efektif; canonical activation dengan checker independen, salah scope/DENY/sesi, SQL bypass; delivery reserve tepat per baris dan cache cocok; pickup tetap tanpa reserve; multi-line SKU sama, race dua pesanan/transfer terhadap stok sama, tidak oversell; replay/payload conflict/versi stale; rollback setelah intermediate write; cancel melepas tepat sekali dan mempertahankan histori/transfer; permission dan reason; pembacaan Inventory serta filter/cursor; regresi transfer request/approve/partial dispatch/cancel/reconciliation; HTTP dan browser nyata, aksesibilitas/overflow; recovery proses pada perubahan yang relevan. Jangan menghitung pemeriksaan internal sebagai tes terpisah atau menutup paket hanya karena build lulus.

LOCAL025 tetap sedang dikerjakan pada bobot 5/faktor 0 dan progres 53% sampai acceptance asli terpenuhi. Kredit/exposure/overdue serta kekurangan lain dilaporkan terpisah; nilai usaha yang belum ada bukan alasan mengarang konfigurasi atau mengulang persetujuan timing.
