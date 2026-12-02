# RPT-SALES-01 — Laporan penjualan (pratinjau RPT-01), 2026-11-26

Dasar: keputusan Owner NEXT-01 urutan kerja (4) "pengiriman, retur, laporan" dan NEXT-02 (boleh
menambah API lewat PR yang dicek Owner). Owner meminta pekerjaan dilanjutkan tanpa menunggu
GitHub (2026-11-26). PR ini usulan; keputusan akhir ada pada review Owner.

## Isi

- `GET /api/v1/reports/sales-summary` (hanya baca, BR-12.01). Izin `report.read` dan
  `sales.order.read`; bagian uang masuk hanya bila ada `payment.receipt.read`.
- Periode dalam hari Asia/Jakarta, paling lama 31 hari. Dasar tanggal dinyatakan (BR-12.02):
  penjualan = tanggal posting faktur; uang masuk = tanggal posting bukti bayar; batal = tanggal
  posting pembatalan.
- Faktur yang dibatalkan (REVERSED) tidak masuk penjualan dan ditampilkan terpisah (BR-12.03).
- Metrik yang dibedakan (BR-12.05): penjualan terbukukan, dibayar langsung vs kredit/tempo, uang
  masuk per cara bayar, potongan harga, pembatalan dan uang kembali. Pengiriman (fulfilled) dan
  retur belum ada modulnya.
- Cakupan cabang mengikuti akun (BR-12.07): akun seluruh perusahaan dapat memilih cabang;
  akun satu cabang hanya melihat cabangnya; DENY dihormati.
- Versi metrik `SALES-SUMMARY-1` (BR-12.10). CSV di halaman membawa periode, cabang, waktu data,
  pengguna, dan versi metrik (BR-12.08). Laporan formal/asinkron lewat report-jobs belum.
- Tidak ada migration, izin, atau grant baru.

## Menunggu keputusan Owner

- **HPP dan laba kotor tidak ditampilkan.** Metode HPP (BR-06.11) dan rumus laba (BR-12.12)
  masih PENDING. Rekomendasi dokumen: rata-rata tertimbang (sudah dipakai di persediaan).
