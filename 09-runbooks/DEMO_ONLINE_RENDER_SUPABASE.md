# Panduan Demo Online — Render + Supabase (DEMO-ONLINE-1)

Untuk Owner. Tidak perlu mengetik kode. Waktu: ±30 menit (sebagian besar menunggu).

Keputusan dasar: `00-governance/DEMO_ONLINE_OWNER_DECISION_2026-11-15.md`.

## Gambaran

- **Supabase** = tempat database (gratis, Singapura).
- **Render** = tempat aplikasi berjalan (gratis, Singapura). Alamatnya seperti
  `https://tbpsr-demo.onrender.com`.
- Kata sandi dan kunci **tidak pernah** dikirim lewat chat dan tidak disimpan di GitHub.

## Langkah 1 — Database Supabase

Claude sudah membuat project `tbpsr-demo` (Singapura) di organisasi Supabase Bapak, mencabut akses
Data API publik, dan memasang ekstensi yang dibutuhkan. Bapak tinggal:

1. Buka <https://supabase.com/dashboard>, pilih project **tbpsr-demo**.
2. **Project Settings → Database → Reset database password** → **Generate a password** → salin.
   Simpan sementara di Notepad (jangan kirim ke chat).
3. Klik tombol **Connect** (atas halaman) → pilih **Session pooler** → salin alamatnya. Bentuknya
   `postgresql://postgres.xxxx:[YOUR-PASSWORD]@aws-…pooler.supabase.com:5432/postgres`.
4. Di Notepad, ganti `[YOUR-PASSWORD]` (termasuk kurung siku) dengan password dari langkah 2.
   Inilah **alamat database** untuk Langkah 2.

## Langkah 2 — Aplikasi di Render

1. Buka <https://render.com> → **Get Started** → masuk dengan **GitHub** (akun `musa-cmyk`).
   Izinkan Render membaca repository `tb-putra-sr`.
2. Di dasbor Render: **New → Blueprint** → pilih `musa-cmyk/tb-putra-sr` → branch `main`.
3. Render membaca `render.yaml` dan meminta dua nilai:
   - `DATABASE_URL` → tempel **alamat database** dari Langkah 1.
   - `JWT_PRIVATE_KEY_PEM` → buka file `render-demo.env` yang disiapkan Claude di laptop Bapak,
     salin semua teks **setelah** `JWT_PRIVATE_KEY_PEM=` (satu baris panjang).
4. Klik **Apply**. Render membangun aplikasi ±10–20 menit. Tunggu sampai status **Live**.
5. **Hapus file `render-demo.env`** dan catatan Notepad setelah selesai.

## Langkah 3 — Masuk pertama kali

1. Di Render buka layanan **tbpsr-demo → Environment** → cari `BOOTSTRAP_ADMIN_PASSWORD` →
   klik ikon mata untuk melihat. Itu kata sandi akun **admin**.
2. Buka alamat aplikasi (tertera di atas halaman layanan Render) → login `admin` + kata sandi tadi.
3. Akun admin hanya untuk Bapak. Akun untuk client dibuat pada tahap B.

## Sebelum demo ke client

- Buka link **5 menit sebelum** demo: aplikasi gratis tidur setelah 15 menit tidak dipakai, dan
  bangun ±1–3 menit.
- Supabase gratis berhenti sendiri jika ±7 hari tidak dipakai. Aktifkan lagi: dasbor Supabase →
  project → **Restore/Resume**.

## Mematikan demo

- Render: layanan **tbpsr-demo → Settings → Suspend Web Service**.
- Supabase: project → **Settings → General → Pause project**.

## Untuk teknisi

- Peluncur: `infra/demo/render-start.sh` — rilis migrasi (`db:release`), bootstrap tenant dan
  operasional (idempoten), API di `127.0.0.1:4000` (`TRUSTED_PROXY_CIDRS=127.0.0.1/32,::1/128`),
  operations-web di `$PORT`. Satu proses berhenti → semua berhenti → Render menyalakan ulang.
- Memori diam ±320 MB (API ±185 MB, web ±130 MB). Worker mati secara bawaan (`DEMO_WORKER=on` untuk
  menyalakan).
- `APP_ENV` wajib `staging`. Cookie selalu `Secure`; Render menyediakan HTTPS.
- `DATABASE_URL`: Supabase **session pooler** (port 5432; migrasi memakai advisory lock sesi).
  Peluncur menambahkan `sslmode=require&uselibpqcompat=true` untuk host `*.supabase.com` bila URL
  belum menyebut `sslmode`. `DEMO_DRY_RUN=1` mencetak ringkasan tanpa rahasia lalu berhenti.
- Supabase (project `tbpsr-demo`, 15 Nov 2026, sebelum migrasi pertama): `REVOKE ALL ON SCHEMA
  public FROM PUBLIC, anon, authenticated`, cabut hak tabel/sequence/fungsi dan default privileges
  `anon`/`authenticated`; `CREATE EXTENSION btree_gist WITH SCHEMA public`. Hasil: `anon` dan
  `authenticated` tidak punya `USAGE` pada `public`.
- Tes: `pnpm demo:test`.
