# DLV-08/10/11 — Kirim gagal, barang kembali ke gudang, tutup surat jalan, 2026-11-30

Dasar: persetujuan Owner 2026-11-30 ("setuju" untuk kirim gagal dan barang kembali ke gudang,
lalu surat jalan ditutup). Keputusan Owner 2026-11-30 atas pertanyaan "barang yang kembali jadi
apa": **"Jadi stok bebas"** — barang yang tidak diterima pelanggan masuk lagi ke stok gudang dan
boleh dijual ke siapa saja; hak pelanggan atas uang atau sisa barang diselesaikan lewat retur /
refund penjualan (tahap berikutnya), bukan dengan menahan stok lagi.
Lock API DLV-08 `POST .../attempts` (`delivery.attempt.create`), DLV-10
`POST .../return-to-warehouse` (`delivery.return`), DLV-11 `POST .../close` (`delivery.close`);
workflow 03-E langkah 09 ("stock kembali hanya setelah physical return verified").
Bergantung pada DLV-09 (`DELIVERY_COMPLETE_DLV_09_2026-11-30.md`).

## Isi

- `POST /api/v1/delivery-orders/{id}/attempts` (`expected_version`, `outcome: FAILED`,
  `reason_code_id`, `note` opsional; Idempotency-Key): hanya saat OUT_FOR_DELIVERY dan tidak ada
  barang yang diterima. Alasan dari modul `delivery.fail` (catatan wajib bila alasannya meminta).
  Percobaan kirim 1 ditutup FAILED; status FAILED. **Stok tidak bergerak** — barang tetap tercatat
  "dalam perjalanan".
- `POST /api/v1/delivery-orders/{id}/return-to-warehouse` (`expected_version`): untuk FAILED atau
  PARTIAL_DELIVERED. Semua sisa (berangkat − diterima) pindah dari lokasi IN_TRANSIT ke lokasi
  gudang asal baris penjualan sebagai pasangan `DELIVERY_RETURN` (TRANSFER_OUT/TRANSFER_IN,
  jumlah sama persis; modal rata-rata ikut kembali). Tidak ada reservasi baru: stok bebas.
  `returned_qty_base` per baris diisi; status RETURNED.
- `POST /api/v1/delivery-orders/{id}/close` (`expected_version`): untuk DELIVERED atau RETURNED;
  status CLOSED, tidak bisa diubah lagi. PARTIAL_DELIVERED harus dikembalikan dulu.
- Dokumen surat jalan menambah `failure`, `returned_at`, `closed_at`, `fail_reasons`, dan
  `items[].returned_qty_base`.
- Migration 000088: izin katalog `delivery.attempt.create`, `delivery.return`, `delivery.close`
  (tanpa grant produksi); jenis posting `DELIVERY_RETURN` (ikut aturan zero-sum); tabel saksi
  `delivery_order_failures`, `delivery_order_returns`, `delivery_order_return_items`,
  `delivery_order_closures` (tidak bisa diubah/dihapus); penjaga header/baris/percobaan disalin
  dari 000087 dengan tambahan transisi gagal, kembali, tutup; pemeriksaan akhir transaksi untuk
  pengembalian (setiap sisa kembali dari IN_TRANSIT ke lokasi gudang baris penjualan, jumlah cocok).
- Layar: bagian "Kirim gagal, barang kembali, tutup" di rincian surat jalan.
- Seed demo: Gudang mendapat ketiga izin; tiga alasan contoh `delivery.fail` (demo saja).

## Bukti uji

- PostgreSQL mode usaha `sales-delivery-fee.postgres.integration.test.ts` 8/8 PASS:
  - uji 07: terkirim sebagian (2 dari 3) → belum bisa ditutup; kasir ditolak; versi lama ditolak;
    tidak bisa dicatat gagal; kembali ke gudang: IN_TRANSIT −1, WAREHOUSE +1 (DELIVERY_RETURN),
    stok dalam perjalanan 0, stok gudang +1 dengan reservasi tidak berubah (stok bebas); ulang
    dengan kunci sama tidak memindah dua kali; tidak bisa dikembalikan lagi; ditutup; database
    menolak ubah jumlah kembali dan status.
  - uji 08: surat jalan kedua (2 sak) berangkat; kasir ditolak; alasan modul lain ditolak; alasan
    yang meminta catatan tanpa catatan ditolak; versi lama ditolak; belum gagal → belum bisa
    dikembalikan; gagal dengan catatan dirapikan; ulang kunci sama sama hasilnya; stok tetap di
    perjalanan; foto bukti terima dan tutup ditolak saat gagal; database menolak ubah alasan;
    kembali ke gudang +2; ditutup; riwayat gagal tidak bisa dihapus; outbox
    `delivery.failed`/`delivery.returned`/`delivery.closed`.
- Web unit `delivery-return-steps.test.tsx` 5/5; semua uji pengiriman 21/21 PASS.
- E2E `delivery-orders-ui.spec.ts` 10/10 PASS desktop + HP 360 (gagal → kembali → tutup; axe tanpa
  pelanggaran).
- Kontrak OpenAPI lint bersih, 46/46 PASS, client diperbarui.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Kirim ulang (percobaan ke-2) — Lock API belum mengunci. Sesuai keputusan Owner, barang yang
  kembali tidak dikirim ulang otomatis; jumlahnya tetap terhitung di surat jalan yang ditutup.
- Penyelesaian dengan pelanggan atas barang yang tidak diterima (retur/refund penjualan RET/RFD).
- Lokasi karantina untuk barang rusak saat kembali (keputusan Owner: stok bebas).
