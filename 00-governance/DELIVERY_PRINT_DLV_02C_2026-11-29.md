# DLV-02c — Cetak surat jalan A5, 2026-11-29

Dasar: NEXT-01 tahap 4 (pengiriman); persetujuan Owner 2026-11-29 ("oke boleh lanjut, urut",
daftar no. 1 "Cetak surat jalan A5"). Workflow 03-E §13 (surat jalan dicetak dari Delivery Order,
bukan dari layar cetak bebas; isi minimum; template A5/setengah halaman; cetak ulang menyimpan
penghitung, pengguna, waktu; dokumen lama tidak berubah diam-diam), kriteria 03-E #13 dan
DLV-BR-14 (nomor unik, cetak ulang tercatat). Bergantung pada DLV-02b
(`DELIVERY_ORDERS_DLV_02B_2026-11-26.md`).

## Isi

- `POST /api/v1/delivery-orders/{id}/prints` (Idempotency-Key wajib; `layout` hanya `A5`;
  `reason` boleh kosong): mencatat satu cetakan dan mengembalikan isi surat jalan dari server
  (nomor, faktur, penjualan, tanggal kirim, gudang asal, pelanggan, penerima + telepon, alamat
  snapshot, catatan, barang + jumlah + satuan, data toko/cabang).
- Salinan pertama bertanda **ASLI**; berikutnya **SALINAN KE-n**. Mengulang permintaan dengan
  kunci yang sama tidak menambah salinan.
- Surat jalan yang **dibatalkan tidak bisa dicetak** (`STATE_CONFLICT`). Mencetak tidak mengubah
  surat jalan, stok, atau uang.
- Migration 000084: izin katalog `delivery.order.print` (tanpa grant produksi); tabel
  `delivery_order_prints` (append-only: UPDATE/DELETE/TRUNCATE ditolak); penjaga INSERT:
  cabang dan nomor harus sama dengan surat jalannya, surat jalan batal ditolak. Audit
  `delivery.order.printed` / `delivery.order.reprinted` + outbox `document.printed`.
- Layar: tautan "Cetak surat jalan" di panel surat jalan (bila belum dibatalkan dan punya izin);
  halaman `/delivery/{id}/print`. Lembar A5 tegak hitam-putih: kop toko, judul + nomor +
  ASLI/SALINAN, data kirim, tabel barang dengan kolom "Cek", tiga kotak tanda tangan (gudang,
  sopir, penerima), baris "dicetak oleh".
- Seed demo: DEMO_KASIR dan DEMO_GUDANG mendapat `delivery.order.print` (demo saja).

## Bukti uji

- PostgreSQL `delivery-orders.postgres.integration.test.ts`: 6/6 PASS (uji 06: salinan 1, ulang
  aman, salinan 2 dengan alasan dirapikan, audit cetak/cetak ulang, versi surat jalan tetap,
  batal ditolak, tanpa izin ditolak, layout lain ditolak, riwayat tidak bisa diubah/dihapus,
  nomor palsu dan surat jalan batal ditolak database).
- Web unit `delivery-print.test.tsx` 2/2 PASS (isi minimum, tanda SALINAN).
- E2E `delivery-orders-ui.spec.ts` desktop + HP 360 PASS: buka dari panel, cetak ASLI, cetak
  ulang SALINAN KE-2, kunci berbeda per tekan, pratinjau cetak hanya menampilkan lembar, axe
  tanpa pelanggaran.
- Kontrak OpenAPI: lint bersih, contract test 46/46 PASS, client diperbarui.

## Catatan

- Nama sopir belum terisi otomatis (penugasan sopir belum dibangun); kolom tanda tangan sopir
  diisi tangan.
- Uji e2e DLV-02b sebelumnya memakai tanggal kirim tetap 27 Nov 2026 sehingga gagal setelah
  tanggal itu lewat; diperbaiki menjadi "besok" (hanya uji), juga di cabang
  `feat/delivery-orders`.

## Di luar slice ini

- Logo di kop surat jalan (menunggu PR logo masuk).
- Ongkir di penjualan (DLV-02), berangkat + stok keluar (DLV-07), bukti terima (DLV-01/09).
