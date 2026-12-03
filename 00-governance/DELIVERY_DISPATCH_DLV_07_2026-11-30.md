# DLV-05/06/07 — Tugaskan sopir, siap dimuat, berangkat (stok keluar), 2026-11-30

Dasar: NEXT-01 tahap 4 (pengiriman); persetujuan Owner 2026-11-29 ("oke boleh lanjut, urut", daftar
no. 3 "barang berangkat + stok keluar") dan 2026-11-30 ("bisa lanjut ke part selanjutnya?"). Lock
API DLV-05 (assign, `delivery.assign`), DLV-06 (ready, `delivery.prepare`), DLV-07 (dispatch,
`delivery.dispatch`: "Move stock to IN_TRANSIT and open attempt"); state table READY → dispatch →
OUT_FOR_DELIVERY; workflow 03-E langkah 04–06 (sopir ditetapkan, gudang pick & pack lalu READY,
serah terima ke sopir lalu stok keluar); BR-09.03/09.04 (stok keluar gudang saat berangkat).
Bergantung pada DLV-00 (`LIVE_DELIVERY_RESERVATION_DLV_00_2026-11-30.md`).

## Isi

- `POST /api/v1/delivery-orders/{id}/assign` (`expected_version`, `driver_employee_id`,
  `vehicle_reference` opsional): hanya sebelum berangkat (WAITING/PREPARING/READY); sopir =
  karyawan aktif cabang itu; penugasan lama ditutup (`unassigned_at`), riwayat tetap.
- `POST /api/v1/delivery-orders/{id}/ready` (`expected_version`): WAITING/PREPARING → READY,
  tanpa gerak stok.
- `POST /api/v1/delivery-orders/{id}/dispatch` (`expected_version`): READY → OUT_FOR_DELIVERY,
  wajib sopir aktif. Dalam satu transaksi: jumlah surat jalan pindah dari lokasi gudang penjualan
  ke lokasi perusahaan IN_TRANSIT sebagai pasangan nol-jumlah (`DELIVERY_DISPATCH`,
  TRANSFER_OUT/TRANSFER_IN, nilai rata-rata ikut pindah); reservasi penjualan terpakai sebesar
  jumlah itu (PARTIAL/CONSUMED) dan `reserved_qty` saldo turun; `dispatched_qty_base` baris =
  jumlah rencana; percobaan kirim 1 dibuka (`IN_PROGRESS`). Idempoten; versi lama ditolak.
- Lokasi IN_TRANSIT adalah milik sistem dan **tidak pernah dibuat** oleh jalur mana pun
  sebelumnya (API lokasi hanya mengelola lokasi gudang). Berangkat pertama membuatnya tepat satu
  per perusahaan (`DALAM-PERJALANAN`, dikunci per perusahaan, dicatat audit
  `stock_location.system_created`).
- Dokumen surat jalan menambah `assignment`, `dispatched_at`, dan `drivers` (karyawan aktif
  cabang, hanya untuk yang boleh menugaskan sebelum berangkat).
- Migration 000086: izin katalog `delivery.assign`, `delivery.prepare`, `delivery.dispatch`
  (tanpa grant produksi); jenis posting `DELIVERY_DISPATCH` + penjaga nol-jumlah; tabel saksi
  `delivery_order_ready_marks`, `delivery_order_dispatches`, `delivery_order_dispatch_items`
  (tidak bisa diubah/dihapus); penjaga penugasan, percobaan, header (menambah WAITING/PREPARING →
  READY dan READY → OUT_FOR_DELIVERY dengan saksi transaksi yang sama), baris (hanya
  `dispatched_qty_base` 0 → rencana saat berangkat), reservasi penjualan (pemakaian hanya oleh
  berangkat di transaksi yang sama), dan pemeriksaan akhir transaksi (sopir aktif, posting
  cocok, semua baris, percobaan 1).
- Layar: bagian "Langkah pengiriman" di rincian surat jalan (sopir + kendaraan, Tandai siap
  dimuat, Berangkatkan); tombol hanya untuk yang berizin dan status yang tepat.
- Seed demo: Gudang mendapat tiga izin; Pemilik demo mendapat `admin.employee.read/create`;
  satu karyawan "Sopir (contoh)" dibuat lewat API (demo saja).

## Bukti uji

- PostgreSQL mode usaha `sales-delivery-fee.postgres.integration.test.ts` 5/5 PASS (uji 05:
  berangkat ditolak sebelum siap/tanpa sopir; sopir tak dikenal ditolak; siap; tugaskan; tanpa
  izin dan versi lama ditolak; berangkat → gudang −3 / dalam perjalanan +3, reservasi PARTIAL 3,
  percobaan 1 IN_PROGRESS, lokasi sistem dibuat tepat satu; ulang dengan kunci sama tidak
  memindahkan stok lagi; setelah berangkat tidak bisa berangkat lagi/ganti sopir; database menolak
  jalan pintas status dan jumlah; outbox ready/assigned/dispatched).
- Web unit `delivery-dispatch-steps.test.tsx` 3/3 + delivery lain, total 13/13 PASS.
- E2E `delivery-orders-ui.spec.ts` desktop + HP 360 PASS (tugaskan → siap → berangkat, axe
  tanpa pelanggaran).
- Kontrak OpenAPI: lint bersih, 46/46 PASS, client diperbarui. `pnpm demo:test` 19/19 PASS.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Bukti terima (nama + jam server + 1 foto, DLV-01/09) dan pengakuan HPP saat barang diterima
  (in_transit → keluar), kirim gagal, kembali ke gudang (DLV-08/10), tutup (DLV-11).
- Batal surat jalan yang sudah READY (workflow: perlu pemeriksa bila kemasan sudah disegel).
- Transfer stok antar gudang juga butuh lokasi IN_TRANSIT; kini tersedia setelah pengiriman
  pertama, tetapi penyiapan lokasi sistem saat perusahaan dibuat sebaiknya ditambahkan terpisah.
