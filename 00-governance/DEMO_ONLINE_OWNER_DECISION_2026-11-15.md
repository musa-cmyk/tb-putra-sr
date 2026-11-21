# Keputusan Owner — Demo Online untuk Client (DEMO-ONLINE-1)

Status: **ACTIVE — keputusan Owner 15 November 2026**.

Sumber: jawaban Owner di sesi Claude (15 Nov 2026): memilih demo online agar client bisa mencoba,
memilih **Render + Supabase (Rp0)**, dan mengizinkan **sebagian data asli** di demo.

## Hubungan dengan ZERO-COST-1

`ZERO_COST_LOCAL_PRE_UAT_POLICY_v1.0.md` (LOCKED) melarang memakai layanan cloud — termasuk tier
gratis — tanpa otorisasi baru dari Technical Owner (pasal 6). Keputusan ini **adalah otorisasi baru
yang eksplisit**, terbatas pada lingkup di bawah. ZERO-COST-1 tetap berlaku untuk semua hal lain:
GCP staging (STG-6C), Cloud Run, Cloud SQL, billing, dan produksi tetap dilarang.

## Keputusan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| DEMO-ONLINE-1a | Tujuan | Demo online agar client bisa mencoba aplikasi | Lingkungan `APP_ENV=staging`, **bukan produksi**. Tidak dipakai untuk transaksi toko sungguhan. |
| DEMO-ONLINE-1b | Penyedia | Render free (web + API, Singapura) + Supabase free (PostgreSQL 17, Singapura), biaya Rp0 | Satu layanan Render menjalankan rilis database, bootstrap tenant/operasional, API (loopback) dan operations-web. Vercel Hobby ditolak karena ketentuannya hanya untuk pemakaian pribadi/non-komersial. |
| DEMO-ONLINE-1c | Data | Boleh sebagian data asli (mis. produk dan harga) | Data diisi lewat fitur impor aplikasi atau langkah terpisah yang disetujui. Tidak ada data pelanggan pribadi, rekening, atau kredensial asli. |

## Batas keamanan yang wajib

1. Rahasia tidak masuk repository atau chat: kunci acak dibuat Render (`generateValue`), kunci JWT
   dibuat di komputer Owner, alamat database ditempel Owner langsung di Render.
2. API hanya mendengar di loopback; header host yang dirutekan hanya dipercaya dari `127.0.0.1`.
3. Supabase Data API tidak boleh membuka tabel aplikasi: hak `anon`/`authenticated` pada skema
   `public` dicabut sebelum migrasi pertama.
4. Akun admin bootstrap hanya untuk Owner; client memakai akun demo terpisah.
5. Demo dapat dimatikan kapan saja (suspend di Render, pause di Supabase).

## Keterbatasan yang diterima Owner

- Render free: 0,1 CPU / 512 MB, tidur setelah 15 menit; buka pertama ±1–3 menit.
- Supabase free: project di-pause setelah ±7 hari tanpa aktivitas; bisa diaktifkan lagi dari dasbor.
- Worker pemeliharaan dimatikan secara bawaan (memori); sesi/persetujuan kedaluwarsa tetap ditolak
  oleh API, tetapi pembersihan latar tidak berjalan.
- Koneksi database terenkripsi (`sslmode=require`) tanpa verifikasi sertifikat server.

## Keputusan tambahan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| DEMO-ONLINE-3 | Tempat aplikasi berjalan (15 Nov 2026) | Render meminta kartu pembayaran saat membuat layanan dan Owner tidak memiliki kartu, jadi Owner memilih **laptop Owner + Tailscale Funnel** (gratis, tanpa kartu). | Image `infra/demo/Dockerfile` dijalankan di Docker Desktop laptop Owner; alamat tetap `https://<laptop>.<tailnet>.ts.net`; database tetap Supabase. Demo hanya bisa dibuka selama laptop menyala. Render tetap tersedia bila nanti ada kartu. |
| DEMO-ONLINE-4 | Isi demo (15 Nov 2026) | Akun **Kasir + Pemeriksa + Gudang**; **data contoh dulu**, data asli menyusul. | `infra/demo/seed/` (tahap B). |
| DEMO-ONLINE-5 | Cabang kedua (16 Nov 2026) | Tambah cabang **TB SMU (Sarana Makmur Usada)**, Jl. Esemka, Dusun II, Demangan, Sambi, Boyolali 57376. **Kasir cabang tidak bisa melihat Pusat; admin melihat seluruh toko secara langsung** tanpa menunggu laporan. | `infra/demo/seed/branches.mjs`: cabang `SMU`, gudang `GDG-SMU`, lokasi `RAK-SMU`, loket `KSR-SMU-01`, penomoran kas/struk cabang, stok awal contoh, akun `kasir-smu`. Kasir Pusat dan kasir cabang: izin perusahaan + **DENY** pada cabang lain (F0-A, DENY menang). Admin (Pemilik) tetap seluruh perusahaan dan kini juga membaca reservasi stok dan pengiriman. |
| DEMO-ONLINE-6 | Lanjutan temuan dan foto produk (17 Nov 2026) | Owner meminta temuan DEMO-B5 dan DEMO-B6 diperbaiki, lalu foto produk. Foto **disimpan di database**; yang boleh memasang **Gudang & Admin**; lokasi stok gudang baru dibuat **lewat menu sendiri**. | B6: mode `RequireCompanyContext({ allowBranchScope: true })` untuk endpoint operasional yang menyaring per cabang (PR `fix/branch-scope-guard`). B5: API + menu lokasi stok (LOC-01). Foto produk: tahap berikutnya. |
| DEMO-ONLINE-7 | Kata sandi karyawan (18 Nov 2026) | Akun baru memakai **kata sandi sementara** dari admin dan **wajib diganti** saat masuk pertama. Lupa kata sandi: **verifikasi lewat email** (Gmail toko, tahap terpisah). Usulan "admin bisa melihat kata sandi" **tidak** diterapkan karena melanggar ADR-0001 (hash satu arah); lihat `USER_PASSWORD_OWNER_DECISION_2026-11-18.md`. |
| DEMO-ONLINE-8 | Foto produk demo dan batas sesi (19 Nov 2026) | Foto produk demo dibuat dengan **Canva AI** (akun belajar.id Owner), satu barang per gambar. Batas **5 perangkat per akun** dipertahankan. | `infra/demo/seed/photos/` (20 JPEG 640x640) dipasang otomatis oleh seed lewat API IMG-01; lihat `DEMO_PRODUCT_PHOTOS_OWNER_DECISION_2026-11-19.md`. Tidak ada perubahan kode untuk batas sesi. |
| DEMO-ONLINE-2 | Izin yang dipakai kode tetapi tidak ada di katalog (temuan 15 Nov 2026) | **Perbaiki semua.** | Migrasi 000069 menambah 12 kode izin ke katalog resmi tanpa grant otomatis: `admin.document_sequence.create`, `master.payment_method.update`, `admin.branch.update`, `admin.warehouse.update`, `admin.counter.update`, `attachment.create`, `attachment.read`, `delivery.order.read`, `finance.receivable.read`, `reconciliation.read`, `report.generate`, `report.read`. Tes PostgreSQL mencegah celah serupa. |

## Status implementasi

| Tahap | Branch / PR | Isi |
|---|---|---|
| A | `feat/demo-render` | `render.yaml`, `infra/demo/` (Dockerfile, peluncur, alat kunci), panduan `09-runbooks/DEMO_ONLINE_RENDER_SUPABASE.md`, tes `pnpm demo:test`. |
| B | `feat/demo-seed` (#34) | `infra/demo/seed/`: peran & akun Kasir/Pemeriksa/Gudang, 28 aturan persetujuan, 20 produk contoh + harga + stok awal, pelanggan Umum, alasan, loket KSR-01, kas Tunai, penomoran, penjualan LIVE. |
| C | `feat/demo-branch-smu` | Cabang SMU lengkap dengan kasir khusus cabang; kasir Pusat dibatasi ke Toko Pusat. |

## Temuan produk dari penyiapan demo (belum diperbaiki)

| ID | Temuan | Dampak untuk go-live | Penanganan di demo |
|---|---|---|---|
| DEMO-B1 | Pengguna baru dari menu admin berstatus INVITED dan **tidak ada alur atur password**. | Admin tidak bisa membuat akun kasir yang bisa login. | Seed mengisi password lewat SQL (beraudit), sekali, ke file privat. |
| DEMO-B3a | **Tidak ada API/bootstrap untuk membuat metode bayar** (mis. Tunai). | Pembayaran tunai tidak bisa dipakai di perusahaan baru. | **Diperbaiki (SETUP-02):** metode bayar dibuat lewat menu **Metode bayar → Tambah metode bayar** (`POST /api/v1/payment-methods`, migrasi 000075). Seed memakai API yang sama. |
| DEMO-B3b | **Tidak ada API untuk penomoran `CASH_SESSION`** (dan PO/penerimaan barang di luar alat UAT lokal). | Sesi kas tidak bisa dibuka di perusahaan baru. | **Diperbaiki (SETUP-01):** penomoran sesi kas, PO, penerimaan barang, dan pembatalannya diajukan lewat menu **Penomoran dokumen** dan disetujui Pemeriksa (migrasi 000074). Seed memakai API yang sama. |
| DEMO-B3c | Admin bawaan hanya punya izin IAM, dan F0-A melarang memberi izin di luar wewenang sendiri. | Admin tidak bisa membuat peran bisnis pertama tanpa alat khusus. | **Diperbaiki (SETUP-03):** saat toko dipasang, akun Pemilik mendapat peran sistem `BUSINESS_OWNER` berisi semua izin kerja (keputusan Owner 19 Nov 2026). Seed lama tetap aman dijalankan. |
| DEMO-B3d | Template nomor struk wajib berisi `{SEQ}` persis, jadi tidak bisa memakai `{SEQ:4}`. | Nomor struk tidak rata (KW/PST/202611/1). | **Diperbaiki (SETUP-01):** format boleh `{SEQ:4}` → KW/PST/202611/0001. |
| DEMO-B5 | Gudang baru dari menu Organisasi **tidak otomatis punya lokasi stok**, dan tidak ada API untuk menambahkannya. | Cabang/gudang baru tidak bisa menerima stok. | **Diperbaiki (LOC-01):** menu **Gudang → Lokasi stok** dan API `stock-locations` (izin `admin.stock_location.*`, migrasi 000070). Seed membuat `RAK-SMU` lewat API. |
| DEMO-B6 | 43 controller memakai `RequireCompanyContext`, yang mewajibkan izin **ALLOW pada perusahaan**. Pengguna yang hanya diberi izin satu cabang (BRANCH ALLOW) ditolak `SCOPE_FORBIDDEN` saat membuka kas, pembayaran, stok, persetujuan, dll. | Pola "izin satu cabang saja" tidak bisa dipakai; harus memakai izin perusahaan + DENY cabang lain, dan setiap cabang baru wajib ditambahkan DENY-nya. | **Diperbaiki (DEMO-ONLINE-6):** kas, pembayaran tunai, stok, persetujuan, pengiriman, dan pembelian menerima pengguna satu cabang bila konteks cabang yang dipilih diizinkan. Master perusahaan (pelanggan, produk, harga, alasan) tetap wajib izin perusahaan sesuai kontrak. Seed demo tetap memakai izin perusahaan + DENY agar layar master tetap terbuka. |
