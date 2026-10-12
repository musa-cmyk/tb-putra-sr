# Kartu pembaca penjualan pada ponsel

12 Oktober 2026. Basis `537f3e229b0cc0d475bab86be10a7c4c8a983eeb`, branch `feat/pricing-foundation`. [CI basis 38285646946](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38285646946) SUCCESS: PostgreSQL 340, coverage 995 PASS/508 opt-in SKIP, publikasi 118, runtime 130, Sales 16, E2E 118 PASS; sepuluh pemulihan 80 tabel/31 migrasi cocok. Log job 114933249475 dibaca setelah selesai. Tahap ini mengikuti izin parent untuk kartu ponsel setelah CI filter/pemulihan hijau.

## Kontrak

Bagian baca **AC-SAL-01-06, WF-AC-09**, dengan dukungan responsif baris detail SAL-02. Sumber: PRD_FINAL, Wireframe bagian breakpoint/aksesibilitas/SAL-01/02, Acceptance Criteria Sales dan snapshot baca existing. Kontrak mobile 360–767 piksel memakai kartu berlabel; tabel tersedia mulai 768 piksel. CSS hanya milik workspace Sales sehingga tidak mengubah breakpoint modul lain.

- Daftar menampilkan tautan nomor, waktu/zona pembaca, pelanggan, cabang, status dan total tersimpan. Baris detail menampilkan produk/SKU, lokasi, quantity/unit, harga tersimpan dan total baris. Semua nilai berasal dari data query yang sama dengan tabel; memakai formatter decimal/date existing. ISO asli, ID/route dan enum status tetap. Tidak memakai Number atau membulatkan angka.
- Kartu berupa list dengan heading serta definition list berlabel. Tautan dokumen terlihat dan dapat difokuskan tanpa hover; target minimum 44 piksel. Nama panjang dapat membungkus. Pada satu ukuran hanya satu alternatif yang terlihat dan berada dalam accessibility tree; alternatif lain memakai display:none. Region tetap dapat difokuskan.
- Hook/query, boundary `sales.order.read`, cache sesi/konteks/izin, ALLOW/DENY dan kegagalan/pemulihan tetap. Kartu mengikuti data yang sama: loading/gagal/kurang izin tidak mempertahankan dokumen lama. Tidak menambah state viewport, effect, request atau penyimpanan preferensi.
- Tidak ada perubahan API, OpenAPI/client, migration, grant, transition, ledger, audit, outbox/idempotency atau transaksi uang. Sorting/export, format file dan endpoint baru tidak dimasukkan; perlu kontrak/otorisasi yang berlaku sebelum diperluas. Pajak/pembulatan belum diputuskan owner; writer tetap tertutup.

## Bukti

Run final `.local/local-review/2026-10-12T18-14-04-719Z-3e718c0ea9/evidence.json`: **16 PASS, 0 FAIL, 0 SKIP**, source mismatch nol; tiga pemulihan **80 tabel/31 migrasi cocok**, source unchanged; cleanup container/volume milik run selesai. Run pertama tahap kartu lulus. UAT/data/akun/izin usaha tidak digunakan atau diubah.

Browser login/konteks/API/PostgreSQL nyata memeriksa kedua bahasa pada **360, 767, 768, 820 dan 1280 piksel** untuk daftar/detail. Kartu/tabel berganti tepat di batas kontrak; hanya satu tautan dokumen terlihat, dapat difokuskan, data pelanggan/cabang/status/total dan ISO tetap. Baris kartu menampilkan lokasi, quantity, label harga/total; axe tidak menemukan pelanggaran, tidak ada body overflow. Error/loading/offline/reload dan tanggal invalid tanpa request diuji pada ponsel; pencabutan izin juga pada ponsel. Hitungan tabel baca tetap. Dua belas PNG dibuat pada tiga ukuran utama. Gambar ponsel daftar/detail ditinjau; gambar bukan penerimaan seluruh alur kasir atau review teknologi bantu manual.

Lint berkas terkait, tipe admin dan build admin **PASS** di `.local/sales-cards-checks/results.json`; setelah menambahkan viewport ponsel ke uji negatif, lint helper browser kembali PASS. API/client/OpenAPI serta unit formatter/filter yang tidak berubah tidak diulang lokal. Suite Sales relevan dijalankan karena renderer dan helper browser berubah. CI exact-SHA commit kartu tetap harus diperiksa setelah push sebelum tahap lain.

Review React/Next: hook tetap tanpa kondisi, CSS Module mengikuti dokumentasi Next terpasang, data tidak disalin menjadi state, tidak memakai JS untuk menentukan viewport, formatter/otorisasi dipakai bersama, CSS tersembunyi tidak menyediakan duplikasi fokus. Tidak menambah dependency atau mengubah stylesheet global.

## Deliverable dan batas penerimaan

Enam berkas: workspace Sales, CSS Module baru, messages Sales, helper browser, laporan ini dan panduan klien. Lima WIP lama byte-identik dan tidak di-stage. Bukti runtime/dump/akun, screenshot dan galeri tetap lokal.

Galeri `.local/review-sales-mandiri.html` menjadi **12 gambar**: daftar/filter serta detail/baris, Indonesia/English, pada 360/820/1280. Buka melalui Windows+E atau bagikan layar secara manual; tanpa server, akun klien atau akses internet. Run dan galeri tahap lama tetap tersimpan. [Panduan review](../../09-runbooks/LOCAL_CLIENT_REVIEW.md) memuat cara menjalankan ulang jika ada perubahan relevan: build admin, kemudian `node tools/local-review/verify-local.mjs --sales` memakai Docker/Chromium existing dan target disposable. Tidak perlu tes ulang untuk melihat gambar.

Kartu berlabel dan batas responsif pembaca selesai diuji. Seluruh AC-SAL-01/02 masih parsial: sorting/export/resume/create, pembayaran/delivery/approval/history dan aksi status belum diterima. Paket LOCAL-024 tetap faktor nol karena cart/scan/create/hold belum tersedia. **Progres keseluruhan tetap sekitar 49%, 43,5/100 poin selesai diuji dari 42 paket**; tidak menaikkan skor karena jumlah gambar/tes. Main/UAT/relay, hosting/domain serta konfigurasi jaringan tidak berubah. Keputusan pajak/pembulatan serta aturan uang tetap dicatat untuk owner; tidak mengambil default demo sebagai policy usaha.
