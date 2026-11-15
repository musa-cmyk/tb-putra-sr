# Panduan Demo Online — Render + Supabase (DEMO-ONLINE-1)

Untuk Owner. Tidak perlu mengetik kode. Waktu: ±30 menit (sebagian besar menunggu).

Keputusan dasar: `00-governance/DEMO_ONLINE_OWNER_DECISION_2026-11-15.md`.

## Gambaran

- **Supabase** = tempat database (gratis, Singapura).
- **Render** = tempat aplikasi berjalan (gratis, Singapura). Alamatnya seperti
  `https://tbpsr-demo.onrender.com`.
- Kata sandi dan kunci **tidak pernah** dikirim lewat chat dan tidak disimpan di GitHub.

## Langkah 1 — Database Supabase

Claude membuat project `tbpsr-demo` di organisasi Supabase Bapak dan mencabut akses Data API
publik. Setelah itu Bapak:

1. Buka <https://supabase.com/dashboard>, pilih project **tbpsr-demo**.
2. **Project Settings → Database → Reset database password** → **Generate a password** → salin.
   Simpan sementara di Notepad (jangan kirim ke chat).
3. Buka file `render-demo.env` yang disiapkan Claude di laptop Bapak. Baris `DATABASE_URL` berisi
   tulisan `GANTI_DENGAN_PASSWORD`. Ganti tulisan itu dengan password tadi, lalu simpan.

## Langkah 2 — Aplikasi di Render

1. Buka <https://render.com> → **Get Started** → masuk dengan **GitHub** (akun `musa-cmyk`).
   Izinkan Render membaca repository `tb-putra-sr`.
2. Di dasbor Render: **New → Blueprint** → pilih `musa-cmyk/tb-putra-sr` → branch `main`.
3. Render membaca `render.yaml` dan meminta dua nilai:
   - `DATABASE_URL` → salin baris `DATABASE_URL` dari `render-demo.env` (bagian setelah `=`).
   - `JWT_PRIVATE_KEY_PEM` → salin baris `JWT_PRIVATE_KEY_PEM` dari file yang sama (setelah `=`).
4. Klik **Apply**. Render membangun aplikasi ±10–20 menit. Tunggu sampai status **Live**.
5. **Hapus file `render-demo.env`** dari laptop setelah selesai.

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
- `DATABASE_URL`: Supabase **session pooler** (port 5432; migrasi memakai advisory lock sesi),
  dengan `?sslmode=require&uselibpqcompat=true`.
- Supabase Data API: `REVOKE` semua hak `anon`/`authenticated` pada skema `public` + default
  privileges, sebelum migrasi pertama.
- Tes: `pnpm demo:test`.
