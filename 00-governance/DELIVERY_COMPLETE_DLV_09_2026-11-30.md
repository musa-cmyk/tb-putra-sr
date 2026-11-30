# DLV-09 — Bukti terima dan HPP saat barang diterima, 2026-11-30

Dasar: persetujuan Owner 2026-11-30 ("setuju" untuk bukti terima). Keputusan Owner 2026-11-26:
DLV-01 (bukti terima = nama penerima + waktu server + 1 foto), DLV-03 (kirim sebagian boleh),
COST-01 (HPP rata-rata tertimbang; laba kotor dari nilai modal yang tercatat di buku stok saat
barang keluar). Lock API DLV-09 / CMD-10 "Complete delivery" (POD wajib; terkirim ≤ berangkat;
inventory in_transit → external; outbox `delivery.completed`); workflow 03-E langkah 07–08.
Bergantung pada DLV-05/06/07 (`DELIVERY_DISPATCH_DLV_07_2026-11-30.md`).

## Isi

- `POST /api/v1/delivery-orders/{id}/pod-photo` (berkas mentah, Idempotency-Key): satu foto
  JPEG/PNG/WebP ≤ 512 KB (jenis dikenali dari isi berkas), hanya saat OUT_FOR_DELIVERY. Disimpan di
  database (`attachments` + `attachment_contents`, isi tidak bisa diubah) dan diikat ke surat jalan
  (`delivery_pod_photos`). Layar mengecilkan foto di perangkat (pengecil foto produk).
- `POST /api/v1/delivery-orders/{id}/complete` (`expected_version`, `recipient_name`,
  `photo_attachment_id`, `items[{delivery_order_item_id, delivered_qty}]`, `notes` opsional):
  - foto wajib milik surat jalan ini; setiap baris wajib dijawab; terkirim ≤ berangkat; minimal
    satu barang diterima (bila tidak ada, itu "kirim gagal" — tahap berikutnya);
  - jam terima = jam server; `proof_of_delivery` tidak bisa diubah;
  - barang yang diterima keluar dari lokasi IN_TRANSIT sebagai `SALE_ISSUE` (referensi
    `DELIVERY_COMPLETION`) dengan modal rata-rata yang terbawa dari gudang saat berangkat — inilah
    HPP penjualan antar (COST-01). Modal yang belum diketahui tetap tercatat kosong, tidak ditebak;
  - semua diterima → DELIVERED; sebagian → PARTIAL_DELIVERED, sisanya tetap "dalam perjalanan"
    sampai dikembalikan ke gudang (tahap berikutnya); percobaan kirim 1 ditutup dengan hasil sama.
- `GET /api/v1/delivery-orders/{id}/pod-photo`: foto bukti terima (diperiksa sidik jarinya) untuk
  pembaca surat jalan atau petugas yang menyelesaikan pengiriman.
- Dokumen surat jalan menambah `proof_of_delivery` dan `items[].id`.
- Migration 000087: izin katalog `delivery.complete` (tanpa grant produksi); tabel
  `delivery_pod_photos`, `delivery_order_completions`, `delivery_order_completion_items`
  (tidak bisa diubah/dihapus); penjaga `proof_of_delivery` (lahir bersama penyelesaian di
  transaksi yang sama, foto surat jalan ini, jam = jam penyelesaian); penjaga header/baris/percobaan
  disalin dari 000086 dengan tambahan transisi penyelesaian; pemeriksaan akhir transaksi (semua
  baris dijawab, posting SALE_ISSUE dari IN_TRANSIT cocok dengan jumlah, status sesuai).
- Layar: bagian "Bukti terima" di rincian surat jalan (nama penerima, foto dari kamera, jumlah
  diterima per barang, catatan); setelah selesai menampilkan penerima, jam server, dan fotonya.
- Seed demo: Gudang mendapat `delivery.complete` (demo saja).

## Bukti uji

- PostgreSQL mode usaha `sales-delivery-fee.postgres.integration.test.ts` 6/6 PASS (uji 06:
  bukan foto ditolak; tanpa izin ditolak; foto disimpan; foto asing, lebih dari berangkat, nol
  semua, versi lama ditolak; selesai sebagian dengan nama dirapikan dan jam server; ulang dengan
  kunci sama tidak mencatat dua kali; SALE_ISSUE −2 dari IN_TRANSIT dengan modal sama seperti
  saat berangkat (fixture tanpa modal → tetap kosong, tidak ditebak); sisa 1 masih dalam
  perjalanan; foto terbaca utuh; tidak bisa diselesaikan lagi; database menolak ubah bukti,
  jumlah, dan status).
- Web unit `delivery-pod.test.tsx` 3/3 + pengiriman lain, total 16/16 PASS.
- E2E `delivery-orders-ui.spec.ts` 8/8 PASS desktop + HP 360 (foto PNG asli dikecilkan browser
  menjadi JPEG ≤ 512 KB, dikirim mentah, lalu selesai; axe tanpa pelanggaran).
- Kontrak OpenAPI: lint bersih, 46/46 PASS, client diperbarui. `pnpm demo:test` PASS.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Kirim gagal (DLV-08) dan kembali ke gudang (DLV-10) untuk sisa yang masih dalam perjalanan;
  tutup surat jalan (DLV-11).
- Laporan laba kotor (COST-01) yang membaca HPP penjualan ambil sendiri dan antar.
