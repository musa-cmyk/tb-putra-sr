# DLV-02 — Ongkir di penjualan, 2026-11-29 (sebagian; menunggu keputusan Owner)

Dasar: keputusan Owner 2026-11-26 DLV-02 (ongkir ditetapkan saat penjualan dibuat, bawaan Rp 0,
boleh diisi manual, ikut masuk faktur; `OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`);
persetujuan Owner 2026-11-29 ("oke boleh lanjut, urut", daftar no. 2). Workflow 03-E §21 (ongkir
adalah tagihan komersial yang masuk Sales/Invoice) dan BR-09.10 (ongkir yang sudah dicatat pada
penjualan tidak berubah karena master berubah). SIP-01/02 (tanpa pajak, total bayar dibulatkan ke
Rp100 HALF_UP).

## Isi

- `delivery_fee` (opsional) pada buat/ubah draf penjualan. Hanya untuk DELIVERY; pada PICKUP
  nilai selain 0 ditolak (`FEE_REQUIRES_DELIVERY`), dan mengganti penyerahan ke ambil sendiri
  menghapus ongkir. Bila tidak diisi saat mengubah draf, ongkir yang tersimpan dipakai lagi.
- Perhitungan usaha (LIVE): total bayar = barang + ongkir, lalu dibulatkan ke Rp100; selisihnya
  di `rounding_adjustment`. Ongkir sendiri tidak pernah diubah oleh pembulatan.
- Profil DEMO (pajak contoh) menolak ongkir, karena belum ada aturan pajak untuk ongkir.
- Konfirmasi dan posting menerima ongkir hanya untuk DELIVERY; faktur `original_amount` = total
  pesanan (sudah termasuk ongkir), piutang sama.
- Migration 000085: penjaga `guard_sales_demo_confirm_header` disalin dari 000082 dengan satu
  perubahan (ongkir boleh selain 0 hanya untuk DELIVERY), ditambah CHECK
  `sales_orders_fee_delivery_only`.
- Struk 80 mm: baris "Ongkir" sendiri; baris "Penyesuaian" menjadi "Pembulatan" dan kini hanya
  berisi selisih pembulatan. Respons cetak struk menambah `totals.delivery_fee`.
- Layar konfirmasi kasir: isian "Ongkir (Rp)" saat Diantar; ongkir tersimpan ditampilkan.
  Diperbaiki juga: tombol konfirmasi tidak lagi memblokir kredit + antar (server sudah
  mengizinkan sejak DLV-02a).

## Temuan yang memerlukan keputusan Owner

Reservasi stok penjualan antar saat konfirmasi (L025-RSV-01) hanya disetujui **untuk demo**
(`LOCAL025_RESERVATION_INTENT_OWNER_DECISION_2026-10-15.md`: "untuk demo yang disetujui";
usulan: "belum memasang default usaha"). Di kode, kebijakan reservasi memanggil
`SalesDraftRuntime.assert()` yang hanya lolos pada database DEMO LOCAL024. Akibatnya, di mode
usaha (LIVE) — dipakai demo online dan nanti produksi — **konfirmasi penjualan antar ditolak**
(`409 DEPENDENCY_UNAVAILABLE`, dibuktikan dengan uji sementara pada database sekali pakai).
Seluruh jalur pengiriman yang sudah dibangun (DLV-02a/b/c) baru berjalan di mode DEMO, dan ongkir
(khusus mode usaha) belum bisa diuji sampai faktur.

Keputusan yang dibutuhkan: apakah reservasi antar saat konfirmasi (ON_CONFIRM, dilepas manual
lewat pembatalan) juga berlaku untuk mode usaha, dengan kebijakan dibuat Pemilik dan disetujui
Pemeriksa.

## Bukti uji

- Unit `sales-live-calculation.test.ts` 14/14 PASS (ongkir + pembulatan, persamaan total,
  bawaan Rp0, aturan PICKUP/DELIVERY, format input, DEMO menolak).
- PostgreSQL `sales-delivery-fee.postgres.integration.test.ts` 3/3 PASS pada mode usaha (draf
  antar dengan ongkir, ubah/ganti/hapus ongkir, PICKUP ditolak, database menolak ongkir pada
  ambil sendiri); `sales-live` 5/5 PASS (regresi).
- Web unit: struk (ongkir + pembulatan) dan layar penjualan 101+5 PASS.
- Kontrak OpenAPI: lint bersih, 46/46 PASS, client diperbarui.
- NOT RUN: konfirmasi → posting → faktur dengan ongkir di mode usaha (terhalang temuan di atas).
