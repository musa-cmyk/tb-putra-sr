# Keputusan Owner — Demo Online di Vercel (DEMO-ONLINE-2)

Status: **ACTIVE — keputusan Owner 25 November 2026**. Mengubah DEMO-ONLINE-1b
(`DEMO_ONLINE_OWNER_DECISION_2026-11-15.md`) untuk penyedia saja; batas keamanan DEMO-ONLINE-1
tetap berlaku.

## Latar

Render meminta kartu (verifikasi) dan Owner tidak punya kartu, sehingga demo berjalan di laptop
Owner (Docker + Tailscale Funnel). Client hanya bisa mencoba saat laptop menyala. Owner memilih
**Vercel paket gratis (Hobby)** untuk sementara, dengan menerima risiko bahwa ketentuan Hobby
ditujukan untuk pemakaian pribadi/non-komersial (proyek demo bisa dihentikan Vercel; database di
Supabase tidak terpengaruh).

## Keputusan

| ID | Topik | Keputusan |
|---|---|---|
| DEMO-ONLINE-2a | Penyedia | Vercel Hobby (operations-web) + Supabase `tbpsr-demo` yang sama dengan demo laptop, biaya Rp0 |
| DEMO-ONLINE-2b | Bentuk | API berjalan **di dalam** fungsi operations-web (`OPERATIONS_API_AUTH_MODE=EMBEDDED`), bukan server terpisah |
| DEMO-ONLINE-2c | Lingkungan | `APP_ENV=staging` saja; mode EMBEDDED ditolak di lingkungan lain |
| DEMO-ONLINE-2d | Rahasia | Kunci dan alamat database ditempel Owner sendiri di pengaturan Vercel (isi file rahasia demo laptop); tidak lewat chat atau repository |
| DEMO-ONLINE-2e | Migrasi | Hanya deployment produksi Vercel (cabang utama) yang menjalankan rilis database; deployment pratinjau tidak dibangun |

## Batas keamanan

1. Header host yang dirutekan tetap hanya dipercaya dari loopback: permintaan disuntikkan ke API
   di dalam proses dari alamat `127.0.0.1`, sama seperti demo laptop.
2. Proxy operations-web menghapus salinan header dari browser lalu menandai permintaan dengan kunci
   yang diturunkan dari kunci HMAC token; route API hanya menjawab permintaan bertanda dan selain
   itu 404.
3. Worker (outbox, laporan latar) tidak berjalan di Vercel, sama seperti default demo Render.
4. Email lupa kata sandi hanya bekerja bila Owner menambahkan pengaturan SMTP di Vercel.
