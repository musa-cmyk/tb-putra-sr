# DLV-00 — Tahan stok pesanan antar di mode usaha, 2026-11-30

## Keputusan Owner (2026-11-29)

Pertanyaan: penjualan ANTAR baru bisa dikonfirmasi di mode DEMO, karena penahanan stok antar
(L025-RSV-01, `LOCAL025_RESERVATION_INTENT_OWNER_DECISION_2026-10-15.md`) hanya disetujui "untuk
demo yang disetujui" dan "belum memasang default usaha". Apakah penahanan stok saat konfirmasi
penjualan antar juga diberlakukan untuk mode usaha?

Jawaban Owner: **"Ya, berlakukan"** — stok pesanan antar ditahan saat konfirmasi (ON_CONFIRM),
dilepas hanya lewat pembatalan (MANUAL_RELEASE); aturannya dibuat Pemilik dan disetujui Pemeriksa,
sama seperti di demo.

Keputusan ini memperluas L025-RSV-01 ke mode usaha (SIP-05). Aturan lain L025-RSV-01 tidak
berubah: satu kebijakan per perusahaan, maker-checker F0-B, tanpa persetujuan sendiri, riwayat
tidak bisa diubah, penolakan bila stok tidak cukup.

## Isi

- `SalesReservationPolicyService`: tiga pemeriksaan `runtime.assert()` (hanya database DEMO
  LOCAL024) diganti `runtime.mode(trx, companyId)`, yang lolos untuk DEMO terverifikasi **atau**
  aktivasi usaha (LIVE) yang sudah disetujui, dan menolak selain itu. Penjaga database sudah
  memakai `sales_runtime_permitted()` (000066) yang mengizinkan keduanya; tidak ada migration.
- Fitur lain yang masih khusus DEMO (berkas penjualan, batas harga manual, persetujuan harga di
  bawah minimum) tidak diubah.
- Seed demo (`infra/demo/seed/config.mjs` `ensureDeliveryReservation`): setelah penjualan usaha
  aktif, Pemilik membuat kebijakan ON_CONFIRM/MANUAL_RELEASE dan Pemeriksa menyetujuinya. Hanya
  dijalankan seed demo; produksi tidak pernah menjalankan seed demo.

## Bukti uji

- PostgreSQL mode usaha `sales-delivery-fee.postgres.integration.test.ts` uji 04 PASS: tanpa
  kebijakan, konfirmasi antar ditolak; kebijakan dibuat Pemilik + disetujui Pemeriksa; penjualan
  antar + ongkir Rp15.000 dikonfirmasi, stok 7 ditahan (ACTIVE); posting → faktur dan piutang
  Rp15.100; surat jalan SJ dibuat dari faktur itu. File: 4/4 PASS.
- Regresi DEMO: `sales-reservation-policy` 8/8, `sales-delivery-reservation` 16/16,
  `sales-delivery-posting` 4/4, `delivery-orders` 6/6 PASS.
- `pnpm demo:test` 19/19 PASS (uji statis seed). Menjalankan seed demo penuh: NOT RUN (butuh
  server API dan akun demo).

## Temuan lama (bukan dari perubahan ini)

`sales-delivery-recovery`, `sales-reservation-upgrade-race`, dan `sales-delivery-http` (uji 03)
gagal juga **tanpa** perubahan ini (diuji dengan membatalkan sementara perubahan). Ketiganya tidak
termasuk daftar `test:postgres` sehingga tidak dijalankan CI. Contoh: `sales-delivery-http` uji 03
mengharapkan kasir ditolak (403) saat membaca daftar reservasi stok, tetapi menerima 200. Perlu
diperiksa terpisah (kemungkinan uji usang atau perubahan izin baca reservasi).
