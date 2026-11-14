# Keputusan Owner — Aktivasi Penjualan Usaha (SIP-05)

Status: **ACTIVE — keputusan Owner 14 November 2026**, melengkapi
`SALES_INVOICE_POSTING_OWNER_DECISION_2026-11-14.md` (SIP-01..04).

Sumber: jawaban Owner di sesi Claude (14 Nov 2026) atas dua pertanyaan pilihan.

## Latar belakang

Seluruh penulis Sales (draft, konfirmasi, persetujuan, posting) sengaja hanya berjalan
pada database sintetis LOCAL024 (penanda `local024-draft-disposable`), dengan komentar
kode "Tidak ada flag/env/endpoint untuk mengaktifkan writer pada runtime usaha".
Untuk dipakai di toko, kunci itu harus dibuka secara terkendali.

## Keputusan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| SIP-05a | Cara membuka kunci | **Lewat persetujuan di aplikasi.** | Konfigurasi "aktivasi penjualan usaha" per perusahaan, diajukan pembuat (maker) dan disetujui pemeriksa independen (checker) melalui F0-B. Tidak ada saklar env/server. Penonaktifan memakai jalur persetujuan yang sama. Riwayat aktivasi immutable. |
| SIP-05b | Pemeriksa | **Ada orang kedua** dengan akun sendiri. | Self-approval tetap dilarang (pembuat ≠ pemeriksa). Tidak perlu jalur darurat satu orang. |

## Isi konfigurasi aktivasi (diusulkan, diuji per PR)

- Profil hitung usaha: **tanpa pajak** (SIP-01) dan **pembulatan total ke Rp100 HALF_UP** (SIP-02).
- Penomoran faktur `INV/{KODE_CABANG}/{YYYYMM}/{0001}` per cabang, reset bulanan (SIP-03);
  penomoran pesanan memakai pola yang sama dengan awalan sendiri, dipilih pembuat saat
  mengajukan dan terlihat oleh pemeriksa.
- Izin dasar Sales (`sales.order.read/create/update`) masuk katalog resmi; pemberian izin
  ke peran tetap tindakan admin terpisah.
- Runtime DEMO (database sintetis) tetap ada untuk pengujian dan tidak dapat dipakai
  bersama data usaha.

## Tahapan

1. Konfigurasi aktivasi + persetujuan (belum berdampak ke penulis Sales).
2. Penulis Sales membaca aktivasi per perusahaan: penjaga database dan layanan menerima
   "DEMO terverifikasi **atau** aktivasi usaha aktif"; profil hitung dan penomoran usaha.
3. Antarmuka kasir.

Setiap tahap: PR terpisah, CI hijau, review dan merge oleh Owner.

## Status implementasi

| Tahap | Branch / PR | Isi |
|---|---|---|
| 1 | `feat/sales-live-activation` (#23) | Tabel aktivasi + persetujuan F0-B, katalog izin. |
| 2 | `feat/sales-live-runtime` | Migrasi 000066: fungsi `sales_runtime_permitted(company)` = DEMO terverifikasi **atau** aktivasi usaha yang disetujui; penjaga header Sales (konfirmasi, posting, pembatalan) memakainya; penomoran cabang usaha hanya sesuai aktivasi. Layanan: draf/konfirmasi/pembatalan/posting/baca memakai mode per perusahaan; profil usaha tanpa pajak + Rp100; nomor `{AWALAN}/{KODE_CABANG}/{YYYYMM}/{0001}`. Harga di bawah minimum (bukti file) dan pengiriman/reservasi tetap DEMO saja. |
| 3 | #25 | Tombol posting di halaman kasir. |
| 4 | `feat/sales-activation-ui` | Halaman admin `/admin/sales-runtime`: status menyala/belum, riwayat aktivasi, buat draf (awalan SO/INV, mulai berlaku, alasan), ajukan nyalakan/matikan; persetujuan tetap di menu Persetujuan oleh pemeriksa lain. API baru `GET /sales-runtime-activations` (izin `sales.runtime.configure`, hanya baca). |
