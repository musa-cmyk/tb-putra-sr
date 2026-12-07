# FEE-01 — Biaya restocking retur, 2026-12-07

Dasar: jawaban **sementara** Owner 2026-12-07 (R-1 di `claude/TBPSR_CLIENT_QUESTIONS.md`): retur
di toko membawa nota dipotong 10–20%. Persen diatur di layar sehingga mudah diganti setelah klien
memberi keterangan.

## Isi

- **Pengaturan toko → Biaya restocking retur** (`/master/return-fees`, izin baru
  `master.return_fee.manage`, Pemilik): dua persen, **barang utuh/layak jual** dan **barang
  rusak/kemasan terbuka**, masing-masing 0–50%. Belum diatur = 0% (sama seperti sebelumnya).
  Usulan nilai awal Owner: 10% dan 20%.
- Saat retur diselesaikan, biaya dihitung dari nilai barang yang diterima menurut kondisinya
  (pecahan per baris, dibulatkan sekali ke sen). **Nilai retur − biaya** yang memotong utang
  faktur atau dikembalikan (tunai, transfer balik, atau deposit); biaya ditahan toko.
- Layar Selesaikan retur menampilkan baris "Biaya restocking (layak jual x%, rusak y%)".
- Transfer balik (RFD-01) mengunci persen saat diajukan; pembayaran memakai persen itu.
- Laporan penjualan: retur mengurangi penjualan sebesar **nilai retur − biaya** (biaya tetap
  pendapatan toko).

## Database (migration 000104, aditif)

Izin katalog (tanpa grant produksi); tabel `return_fee_settings` (satu baris per perusahaan,
versi naik satu, tidak bisa dihapus); fungsi `sales_return_restocking_fee`; kolom biaya + persen di
`sales_return_settlements` dan `sales_return_refund_transfers`; aturan jumlah diganti menjadi
potong + kembali = nilai − biaya; pemeriksaan saat commit menghitung ulang biaya dari persen yang
disimpan dan kondisi barang, dan kredit piutang = nilai − biaya. Penyelesaian lama: biaya 0.

## Bukti uji

- PostgreSQL: `sales-return.postgres.integration.test.ts` uji 20 (izin, batas 50%, versi,
  10%/20% campuran: 30.03 → biaya 4.00 → 26.03 ke deposit; kredit piutang −26.03) — 23/23 lulus
  (uji lama tetap lulus dengan biaya 0).
- Web: `return-fee.test.tsx` 2/2, `sales-returns.test.tsx` 12/12; demo seed 21/21.
