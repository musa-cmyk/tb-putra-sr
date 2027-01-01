# Panduan Demo Online — Render + Supabase (DEMO-ONLINE-1)

Untuk Owner. Tidak perlu mengetik kode. Waktu: ±30 menit (sebagian besar menunggu).

Keputusan dasar: `00-governance/DEMO_ONLINE_OWNER_DECISION_2026-11-15.md`.

## Gambaran

- **Supabase** = tempat database (gratis, Singapura).
- **Render** = tempat aplikasi berjalan (gratis, Singapura). Alamatnya seperti
  `https://tbpsr-demo.onrender.com`.
- Kata sandi dan kunci **tidak pernah** dikirim lewat chat dan tidak disimpan di GitHub.

## Mode yang dipakai sekarang: laptop Owner + Tailscale (DEMO-ONLINE-3)

Render meminta kartu pembayaran, jadi demo berjalan di Docker Desktop laptop Owner dan dibuka ke
internet lewat Tailscale Funnel. Database tetap Supabase (Langkah 1 di bawah).

Semua perintah di **PowerShell**. Folder kode: `C:\Users\LENOVO\tbpsr-demo-src`. File
pengaturan rahasia: `Desktop\TBPSR-DEMO-RAHASIA\render-demo-lengkap.env` (berisi `DATABASE_URL`,
kunci-kunci, dan `BOOTSTRAP_ADMIN_PASSWORD`).

1. Tailscale terpasang dan login, lalu sekali: `tailscale funnel --bg 3100` → alamat
   `https://<laptop>.<tailnet>.ts.net`.
2. Bangun image (setiap ada versi kode baru):
   `docker build -f infra/demo/Dockerfile -t tbpsr-demo .`
3. Jalankan (ganti `ALAMAT` dengan alamat Tailscale tanpa `https://`; jangan diganti-ganti):
   ```
   docker rm -f tbpsr-demo
   docker run -d --name tbpsr-demo --restart unless-stopped -p 127.0.0.1:3100:3100 --env-file "$HOME\Desktop\TBPSR-DEMO-RAHASIA\render-demo-lengkap.env" -e PORT=3100 -e DEMO_WORKER=on -e DEMO_HOSTNAME=ALAMAT tbpsr-demo
   docker logs -f tbpsr-demo
   ```
   Tunggu `Demo start: READY`, lalu Ctrl+C.
4. **Isian demo** (sekali; aman diulang):
   ```
   docker exec tbpsr-demo node infra/demo/seed/seed-demo.mjs
   docker cp tbpsr-demo:/tmp/tbpsr-demo-akun.txt "$HOME\Desktop\TBPSR-DEMO-RAHASIA\akun-demo.txt"
   ```
   Hasil: akun **kasir, pemeriksa, gudang, kasir-smu** (password hanya di `akun-demo.txt`), 20
   produk contoh dengan harga dan stok awal, pelanggan **Umum**, loket **KSR-01**, kas Tunai,
   penomoran dokumen, penjualan usaha menyala, dan cabang **TB SMU** (gudang GDG-SMU, loket
   KSR-SMU-01, stok awal separuh Pusat). Harga dan penjualan berlaku ±2 menit setelah selesai.
   **kasir** hanya bisa bekerja di Toko Pusat, **kasir-smu** hanya di TB SMU; **admin** melihat
   semua cabang. Menjalankan ulang aman: hanya akun baru yang mendapat password, akun lama tidak
   berubah. Saat menjalankan ulang, salin ke **nama file baru** (mis. `akun-demo-2.txt`) supaya
   `akun-demo.txt` yang lama tidak tertimpa. Jika akun sudah ada, password tidak
   berubah; `docker exec -e DEMO_RESET_PASSWORDS=1 …` membuat password baru.
   Bila seed menulis `tidak ada password baru (akun sudah aktif)`, file akun **tidak** dibuat dan
   perintah `docker cp` menampilkan `Could not find the file` — itu normal; pakai file akun lama.
5. Docker Desktop dan HDD eksternal harus menyala/tercolok saat demo (lokasi data Docker ada di HDD).

### Alur yang bisa dicoba client

1. **kasir** (Toko Pusat) atau **kasir-smu** (TB SMU): pilih cabang/loket → **Kas → Buka kas** → **Penjualan → buat pesanan**
   (pelanggan Umum, mis. 2 sak Semen PC 50 kg) → Konfirmasi → Posting → **Pembayaran → struk
   tunai** → Posting → **Kas → Tutup kas** (isi uang fisik).
2. Selisih kas ≠ 0 → menunggu **pemeriksa** di menu **Persetujuan**.
3. **gudang**: stok, penyesuaian, transfer, pembelian.
4. **admin**: semua cabang terlihat langsung — Penjualan, Kas, Pembayaran, Persediaan.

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

## Email untuk "Lupa kata sandi" (PWD-02, opsional)

Tanpa langkah ini, tombol **Lupa kata sandi?** menampilkan "belum diaktifkan" dan admin tetap bisa
memberi **kata sandi sementara** (menu Akses).

1. Buat (atau pakai) **satu akun Gmail khusus toko**. Jangan memakai Gmail pribadi.
2. Di akun Google itu, aktifkan **Verifikasi 2 Langkah** (Kelola Akun Google → Keamanan).
3. Masih di Keamanan, buka **Sandi aplikasi (App Passwords)**, buat sandi baru bernama
   `TB Putra SR`, lalu salin 16 hurufnya. Sandi ini hanya untuk aplikasi, bukan sandi Gmail.
4. Tambahkan ke file rahasia `render-demo-lengkap.env` (jangan ke GitHub):

   ```
   MAIL_SMTP_HOST=smtp.gmail.com
   MAIL_SMTP_PORT=465
   MAIL_SMTP_USER=<alamat Gmail toko>
   MAIL_SMTP_PASSWORD=<16 huruf sandi aplikasi, tanpa spasi>
   MAIL_FROM=<alamat Gmail toko>
   ```

5. Jalankan ulang wadah demo (langkah `docker rm -f` lalu `docker run` yang sama).
6. Di menu **Akses**, isi **Email untuk lupa kata sandi** pada setiap karyawan.

Bila sandi aplikasi bocor, cabut di halaman Sandi aplikasi Google lalu buat yang baru.

## Reset demo (DEMO-RESET-1, keputusan Owner 2026-12-14)

Mengosongkan **seluruh** database demo (data contoh, transaksi demo, hasil impor uji) lalu mengisi
ulang data contoh. **Hanya untuk demo.** Skrip menolak jalan tanpa `APP_ENV=staging` dan kalimat
konfirmasi. Tidak menyentuh skema Supabase lain dan tidak menghapus extension.

Di PowerShell laptop Owner:

```
docker exec -e APP_ENV=staging -e DEMO_RESET_CONFIRM=HAPUS-SEMUA-DATA-DEMO tbpsr-demo node infra/demo/reset-demo.mjs
docker restart tbpsr-demo
docker logs -f tbpsr-demo          # tunggu "Demo start: READY", lalu Ctrl+C
docker exec -e DEMO_PUBLIC_HOSTNAME=tbpsr-katalog.vercel.app -e DEMO_OPERATIONS_HOSTNAMES=tbpsr-demo.vercel.app -e DEMO_RESET_PASSWORDS=1 tbpsr-demo node infra/demo/seed/seed-demo.mjs
docker exec tbpsr-demo cat /tmp/tbpsr-demo-akun.txt
```

- Kata sandi `admin` tetap (dari env); kasir/pemeriksa/gudang mendapat kata sandi baru.
- `DEMO_OPERATIONS_HOSTNAMES` mendaftarkan ulang alamat Vercel demo; tanpa itu
  `tbpsr-demo.vercel.app` tidak bisa dipakai setelah reset.
- Katalog publik perlu diisi dan diterbitkan lagi oleh Pemilik.
- Selama reset sampai seed selesai (± 5 menit) demo tidak bisa dipakai.

## Isi 10 data contoh di semua bagian (DEMO-CONTOH-10, permintaan Owner 2026-12-26)

Mengisi sekitar sepuluh data contoh di setiap bagian demo: pelanggan, pemasok, karyawan, zona ongkir,
barang, pembelian, hutang, transfer gudang, opname, kas, penjualan tunai dan kredit, pengiriman,
retur, deposit, dan piutang lama. Semua lewat API dan persetujuan yang sama dengan aplikasi; data yang
sudah ada tidak diubah. **Hanya untuk demo**, skrip menolak jalan di luar `APP_ENV=staging`.

```
docker exec tbpsr-demo node infra/demo/seed/contoh-10.mjs
```

- Wadah harus dibangun dari `main` terbaru dan `DEMO_ACCOUNT_PASSWORD` sudah terisi (bagian di bawah).
- Kalau terhenti, jalankan lagi perintah yang sama: ia melanjutkan, tidak membuat data ganda.
- Setelah seed baru, tunggu tiga menit dulu supaya harga contoh sudah berlaku.
- Untuk membuangnya, pakai **Reset demo** di atas (semua data demo ikut terhapus).

## Kata sandi akun demo yang tetap (DEMO-ACCOUNT-01)

Supaya kasir, pemeriksa, gudang, dan kasir-smu memakai **satu kata sandi tetap** pilihan Owner
(akun `admin` tetap memakai kata sandinya sendiri):

1. Tambahkan satu baris di file rahasia `render-demo-lengkap.env` (jangan di GitHub atau chat):
   `DEMO_ACCOUNT_PASSWORD=` lalu kata sandi pilihan, 12–128 karakter, berbeda dari kata sandi admin.
2. Hapus dan jalankan ulang container (`docker rm -f tbpsr-demo`, lalu `docker run …` seperti biasa)
   supaya baris baru terbaca.
3. Jalankan seed seperti biasa. Akun yang kata sandinya belum sama akan disamakan; yang sudah sama
   tidak disentuh. Setelah **Reset demo** pun kata sandinya kembali sama.

Hanya untuk demo: pada toko sungguhan setiap orang wajib punya kata sandi sendiri supaya
tanggung jawab per orang tetap jelas. Mengganti kata sandi dari aplikasi tetap bisa, tetapi seed
berikutnya mengembalikannya ke kata sandi tetap ini.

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
  Di Vercel, API memakai host yang sama lewat **transaction pooler** (port 6543); `embedded.ts`
  mengganti portnya sendiri, jadi isi `DATABASE_URL` tidak perlu diubah (DEMO-ONLINE-9).
  Peluncur menambahkan `sslmode=require&uselibpqcompat=true` untuk host `*.supabase.com` bila URL
  belum menyebut `sslmode`. `DEMO_DRY_RUN=1` mencetak ringkasan tanpa rahasia lalu berhenti.
- Supabase (project `tbpsr-demo`, 15 Nov 2026, sebelum migrasi pertama): `REVOKE ALL ON SCHEMA
  public FROM PUBLIC, anon, authenticated`, cabut hak tabel/sequence/fungsi dan default privileges
  `anon`/`authenticated`; `CREATE EXTENSION btree_gist WITH SCHEMA public`. Hasil: `anon` dan
  `authenticated` tidak punya `USAGE` pada `public`.
- Isian demo `infra/demo/seed/seed-demo.mjs` (DEMO-ONLINE-4): jalan di dalam container, menolak
  `APP_ENV` selain `staging` dan hostname yang tidak terdaftar. Admin mendapat peran sementara
  `DEMO_SEED_AUTHORITY` (beraudit) yang diakhiri di akhir; persetujuan diberikan akun
  `seed-pemeriksa` yang hanya aktif selama seed lalu dikunci. Hanya password akun baru, metode bayar
  Tunai dan penomoran `CASH_SESSION` yang ditulis lewat SQL (temuan DEMO-B1/B3a/B3b); sisanya lewat
  API kanonik dengan kunci idempoten tetap. Cabang (`branches.mjs`, DEMO-ONLINE-5): cabang, gudang
  dan loket lewat permintaan pembuatan F0-B; lokasi stok lewat API `stock-locations` (LOC-01); kasir cabang
  = izin perusahaan + DENY cabang lain (DEMO-B6).
- Tes: `pnpm demo:test`.

## Mengisi katalog publik dengan data contoh (CATALOG-BRAND-01)

Hanya untuk demo. Syarat: situs publik sudah diterbitkan dan versi yang memuat PUB-BRAND-01 sudah
terpasang. Docker Desktop harus menyala. Jalankan dari PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File infra/demo/isi-katalog-demo.ps1
```

Skrip masuk lewat API demo online, menambah merek dan barang contoh, lalu menampilkannya. Aman
diulang: barang yang sudah pernah tampil dilewati, termasuk yang sudah disembunyikan pemilik.
Barang contoh tidak punya harga dan stok. Keputusan: `00-governance/PUBLIC_CATALOG_BRANDS_2026-12-29.md`.
