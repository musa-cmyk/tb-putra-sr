# Fondasi baca penjualan lokal

12 Oktober 2026. Basis `7e36b6c70e272b2054d3c76bd3ae52f4feeb5dc7`, branch `feat/pricing-foundation`. [CI basis 38249630485](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38249630485) sukses sebelum implementasi tahap ini. Main, UAT aktif, konfigurasi bisnis dan izin akun usaha tidak diubah.

## Kontrak dan batas penerimaan

SAL-01 dan bagian baca SAL-03 menyediakan pencarian, pagination, ringkasan dan baris dokumen yang tersimpan. Sumber: Lock API bagian Sales Orders, Lock Database bagian sales_orders/items/adjustments, BR-01/02/04, workflow Sales, wireframe SAL dan PRD-SAL. Ini fondasi menuju draf; belum penerimaan SAL-03 lengkap karena ringkasan pembayaran dan delivery belum terintegrasi. PRD-SAL-001..008 serta AC-POS/AC-SAL belum seluruhnya terpenuhi.

- Dua GET mensyaratkan `sales.order.read`, company header sesuai aktor, dan scope efektif perusahaan/cabang/gudang/counter. DENY menang. Bila satu baris tidak boleh dibaca, seluruh dokumen disembunyikan sebelum pagination, termasuk total dan cursor.
- Respons hanya field yang dinyatakan dalam schema tertutup; harga minimum, cost, nomor identitas dan pajak pelanggan tidak diproyeksikan. Nilai uang tetap string decimal. `no-store`, ETag dan transaksi database read-only menjaga batas baca; tidak menambah ledger, audit bisnis, outbox atau idempotency sukses.
- Migrasi 000031 menambah tiga tabel canonical dan FK perusahaan/cabang/counter. Identitas dokumen dan histori dilindungi. Quantity/konversi dan tanda adjustment mengikuti kontrak: diskon negatif, pajak/biaya positif. Ini bukan pilihan nominal, tarif atau cara pembulatan. Transisi status, posting dan penghapusan header ditolak sampai writer eksplisit dengan seluruh prerequisite tersedia.
- Tidak ada migration permission/grant, seed akun, policy atau data usaha. Permission fixture hanya pada database disposable. Dengan katalog/grant usaha belum disahkan, endpoint tetap tertutup bagi akun usaha yang tidak mempunyai izin tersebut.
- Admin menampilkan daftar, pencarian/status, detail dan keadaan kosong/gagal/muat ulang. Tidak menyediakan create, confirm, post atau pembayaran. Cache terikat identitas sesi, konteks dan izin. Daerah tabel dapat digeser dengan keyboard.

Data `DEMO-SO-*`, `DATA_CONTOH` dan nominal 10 dibuat langsung oleh fixture pada DB sintetis untuk menguji pembacaan. Angka tersebut bukan harga usaha dan bukan hasil command create/approval/post. Tidak ada transaksi kasir nyata yang diklaim sah. Pembayaran, delivery dan approval ditandai belum tersedia; resolver harga tetap `usable_for_sale=false`.

## Pengujian dan bukti

Pemeriksaan statis: lint, OpenAPI, typecheck, 54 unit/kontrak/PGlite dan 13 isolasi PASS; build database/client/API/admin PASS. Native final `2026-10-12T14-02-05-814Z-b2e465dee9`: **13 PASS, 0 FAIL, 0 SKIP**. Bukti `.local/local-review/<run>/evidence.json`; source mismatch nol. Tiga pemulihan ke DB baru masing-masing **80 tabel cocok, 31 migrasi**, source unchanged; container/volume milik run dibersihkan. Migrasi 000031 hanya diterapkan pada target uji baru tersebut.

Kasus native mencakup: tanpa login/izin, perusahaan palsu, ID perusahaan lain, DENY role/cabang/gudang/counter, ALLOW cabang/gudang/counter, scope asing, pagination setelah scope, filter literal, payload/query tidak sah, quantity/konversi/FK salah, tanda adjustment, endpoint mutasi tidak tersedia, state/header delete terlarang, serta pemeriksaan hitungan tabel sebelum/sesudah baca. Browser login, memilih konteks, mencari dan membuka detail lewat API nyata; tiga ukuran 360/820/1280, overflow, fokus keyboard, axe dan pencabutan izin diuji.

Run gagal awal dipertahankan: `2026-10-12T13-35-54-255Z-0c300e8a35` menangkap daerah tabel yang belum dapat difokuskan; `2026-10-12T13-44-02-118Z-4e7e30024b` menangkap patokan yang mendahului pemulihan sesi saat navigasi dokumen penuh. Fokus keyboard diperbaiki; login/pemilihan konteks diselesaikan dahulu dan navigasi memakai tautan aplikasi. Pemeriksaan seluruh hitungan tetap dipertahankan. Run berikut `2026-10-12T13-55-00-452Z-6f615e218a` lulus 10/10 dan tiga pemulihan 80 tabel/31 migrasi; setelah itu review kontrak tanda adjustment dan tes scope tambahan memerlukan run final baru. Run lama bukan bukti kode final.

Pemeriksaan React: query dibatasi token/company, cache terikat sesi/konteks/izin, permission boundary pada server dan UI, tanpa waterfall request baru atau konversi uang ke floating point. Tes otomatis tidak menggantikan review klien/teknologi bantu manual. CI branch yang sudah ada menambah mode `--sales` secara berurutan pada step sintetis; batas waktu, akses dan tujuan CI tetap sama.

## Berkas dan cara review

Perubahan mencakup migration/tipe database, module/controller/service Sales, OpenAPI/client, dua halaman/workspace admin serta navigasi, fixture/native/browser, runner/CI, tes kontrak/migration dan laporan/panduan review. WIP JSON dan next-env yang sudah ada tidak disertakan commit. Bukti, galeri, akun sintetis dan dump tetap lokal.

Galeri `.local/review-sales-mandiri.html` memuat tiga gambar detail dari run final, dengan gambar tertanam tanpa script/server. Buka melalui File Explorer atau gunakan berbagi layar. Galeri katalog `.local/review-klien-mandiri.html` tetap mempunyai provenance run SEO/publikasi yang terpisah; tahap Sales tidak mengganti bukti katalog lama.

Jalankan build API/admin lalu `node tools/local-review/verify-local.mjs --sales` dari checkout ini dengan image PostgreSQL dan Chromium yang sudah tersedia. Runner membuat target baru, menjalankan tes, backup/restore ke target baru, lalu menutup proses/container milik run. Tidak menerima URL UAT. [Panduan review](../../09-runbooks/LOCAL_CLIENT_REVIEW.md) menjelaskan galeri offline dan berbagi layar tanpa akses eksternal.

## Pekerjaan berikut dan keputusan yang sungguh diperlukan

Fondasi baca tidak memberi kredit tambahan pada paket LOCAL-024 cart/scan/create/hold. Estimasi tetap sekitar 49%, 43,5 poin selesai diuji dari denominator tetap 100/42 paket. LOCAL-024 sedang dikerjakan, sementara confirm/post/uang tetap belum diterima.

Untuk writer transaksi yang sah, aturan pajak inclusive/exclusive dan pembulatan (CFG-11) menentukan angka tagihan; rekomendasi: sediakan konfigurasi eksplisit, blok bila belum sah, dan jangan memakai nilai simulasi pada transaksi nyata. Limit harga manual, satuan/basisnya dan siapa yang berhak mengubah/checker memengaruhi kapan kasir boleh menjual; rekomendasi: pertahankan batas nol dan checker independen di bawah minimum sesuai K-PRC-02, lalu isi kebijakan usaha hanya setelah keputusan owner. Metode/rekening pembayaran, limit/term kredit, sesi kas, reservation/costing dan saldo awal diperlukan sebelum confirm/post/settlement yang memakai aturan tersebut. Tak satu pun dipilih oleh tahap baca ini.

Bagian engineering yang sudah dikunci dapat dilanjutkan setelah CI exact-SHA tahap ini hijau. Bagian yang benar-benar memakai keputusan usaha belum sah harus tetap menolak tindakan dan dicatat terpisah; bukan alasan menghentikan seluruh modul independen. Tidak ada PR, merge, issue closure, hosting, domain, tunnel, perubahan firewall atau aktivasi AI Factory.
