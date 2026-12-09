# DEMO-PUB-1 — Katalog publik di demo online, 2026-12-09

Keputusan Owner (2026-12-09): situs katalog publik (`apps/public-web`) dipasang di demo online
sebagai proyek Vercel kedua (`tbpsr-katalog`), supaya klien bisa melihat produk tanpa datang ke
toko. Berlaku **hanya untuk demo staging**; produksi nanti memakai hosting dan domain toko sendiri
dan tidak menjalankan seed demo. Kontrak Public Web (PUBLIC_WEB_ADDENDUM_v1.0) tidak berubah.

## Cara kerja

- `tbpsr-katalog` hanya berisi situs katalog (Next.js, Root Directory `apps/public-web`), tanpa
  database dan tanpa rahasia. `INTERNAL_API_BASE` menunjuk ke demo operasional
  (`https://tbpsr-demo.vercel.app`), yang menjalankan API di dalam deployment-nya (DEMO-ONLINE-2).
- Situs katalog mengirim nama host-nya sendiri di `x-tbpsr-routed-host`. Proxy demo operasional
  hanya menerima nama itu bila:
  - mode `EMBEDDED` (demo Vercel),
  - permintaan `GET`/`HEAD` ke `/api/v1/public/*` (API katalog: anonim, hanya baca, hanya konten
    yang sudah dipublikasikan),
  - nama tercantum di `DEMO_PUBLIC_HOSTNAMES` (env proyek `tbpsr-demo`, dipisah koma).
  Semua permintaan lain tetap memakai host tempat permintaan masuk, seperti sebelumnya. Jadi nama
  yang dicantumkan hanya membuka hal yang memang sudah terlihat di katalog publik.
- API tetap memeriksa bahwa nama itu adalah alamat **PUBLIC** perusahaan yang aktif dan
  terverifikasi (`company_hostnames`); nama lain dijawab 404.

## Seed demo

- `DEMO_PUBLIC_HOSTNAME` (mis. `tbpsr-katalog.vercel.app`): seed mendaftarkannya lewat API alamat
  (PUB-ADM-016 buat, PUB-ADM-017 verifikasi, metode `STAGING_SYSTEM`, teraudit dan idempoten).
  Tidak diisi = langkah ini dilewati.
- Pemilik demo mendapat izin `public.site.*`, `public.product.*`, `public.sku.publish`,
  `public.branch.*` (baca, pratinjau, publikasi) agar bisa memilih isi katalog.
- Pemeriksa demo mendapat `public.site.read`.
- **Revisi 2026-12-09 (temuan saat uji):** publikasi situs **pertama** tidak bisa lewat F0-B
  (`POST /publication/site/requests` menolak versi < 1: "Persetujuan publikasi pertama belum
  didukung"), sementara kebijakan `public.site.publish` yang aktif memblokir perintah langsung.
  Dengan kebijakan itu Pemilik tidak pernah bisa menerbitkan situs. Seed demo karena itu **tidak**
  memasang kebijakan `public.site.publish`/`unpublish` dan menonaktifkan yang sempat dibuat;
  Pemilik menerbitkan situs dengan perintah langsung (tetap teraudit). Apakah toko sungguhan
  mewajibkan persetujuan Pemeriksa untuk publikasi situs adalah keputusan klien; bila ya, jalur
  publikasi pertama perlu dibuat dulu (GAP, belum dijadwalkan).

## Langkah setelah merge

1. Buat proyek Vercel `tbpsr-katalog` dari repo yang sama: Root Directory `apps/public-web`,
   framework Next.js, Node 24, env `INTERNAL_API_BASE=https://tbpsr-demo.vercel.app`, build
   preview dilewati.
2. Di proyek `tbpsr-demo` tambahkan env `DEMO_PUBLIC_HOSTNAMES=tbpsr-katalog.vercel.app`, lalu
   deploy ulang.
3. Owner menjalankan seed dengan `-e DEMO_PUBLIC_HOSTNAME=tbpsr-katalog.vercel.app`.
4. Pemilik mengisi **Pengaturan situs**, memilih **Publikasi katalog/cabang**, lalu
   **Terbitkan situs**.

## Bukti

- `apps/operations-web/test/proxy-public-host.test.ts`: nama tercantum diterima hanya pada baca
  katalog publik dalam mode EMBEDDED; nama lain, jalur lain, POST, dan mode DIRECT tetap memakai
  host asal; env kosong = tidak ada yang diterima.
- `infra/demo/test/seed.test.mjs`: pendaftaran alamat dilewati tanpa env, dibuat sekali lalu
  diulang tanpa efek, menolak nama OPERATIONS dan nama tidak sah; izin dan kebijakan publikasi.
