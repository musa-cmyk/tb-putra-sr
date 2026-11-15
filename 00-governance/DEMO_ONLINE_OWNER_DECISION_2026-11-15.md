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
| DEMO-ONLINE-2 | Izin yang dipakai kode tetapi tidak ada di katalog (temuan 15 Nov 2026) | **Perbaiki semua.** | Migrasi 000069 menambah 12 kode izin ke katalog resmi tanpa grant otomatis: `admin.document_sequence.create`, `master.payment_method.update`, `admin.branch.update`, `admin.warehouse.update`, `admin.counter.update`, `attachment.create`, `attachment.read`, `delivery.order.read`, `finance.receivable.read`, `reconciliation.read`, `report.generate`, `report.read`. Tes PostgreSQL mencegah celah serupa. |

## Status implementasi

| Tahap | Branch / PR | Isi |
|---|---|---|
| A | `feat/demo-render` | `render.yaml`, `infra/demo/` (Dockerfile, peluncur, alat kunci), panduan `09-runbooks/DEMO_ONLINE_RENDER_SUPABASE.md`, tes `pnpm demo:test`. |
| B | — | Isian demo: akun kasir & pemeriksa, aturan persetujuan, pelanggan "Umum", pengaturan loket. |
