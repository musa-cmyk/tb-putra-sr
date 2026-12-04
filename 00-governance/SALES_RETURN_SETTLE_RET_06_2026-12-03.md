# RET-06 — Penyelesaian retur penjualan: potong piutang dulu, sisanya tunai dari laci, 2026-12-03

## Keputusan Owner

- 2026-11-26 RET-04 (`OPERATIONS_POLICY_OWNER_DECISION_2026-11-26.md`): faktur kredit
  **memotong utang dulu**.
- 2026-12-03 (jawaban atas pertanyaan laporan pagi):
  1. Uang pengembalian dikeluarkan **kasir dari uang transaksi** (laci kas kasir yang sedang
     dibuka).
  2. **Cukup persetujuan awal** Pemeriksa saat retur diajukan; tidak ada persetujuan kedua saat
     uang dikembalikan.
- 2026-11-26 RFD-01: pembayaran transfer/QRIS dikembalikan lewat transfer balik oleh
  Pemilik/Keuangan dan disetujui Pemeriksa. Karena itu slice ini **hanya** mengembalikan tunai untuk
  faktur yang dibayar tunai; faktur yang punya pembayaran transfer/QRIS ditolak dengan pesan yang
  jelas sampai RFD-01 dibuat.

Dasar lain: Lock API RET-06 (`settlements`), workflow 03-F §13-§15, BR-10.06 (nilai dari faktur),
permintaan retur (`SALES_RETURN_REQUEST_RET_01_03_2026-12-03.md`), penerimaan barang
(`SALES_RETURN_RECEIVE_RET_04_05_2026-12-03.md`).

## Isi

- `GET /api/v1/sales-returns/{id}/settlement` (izin baru `return.sales.settle`): pratinjau nilai
  retur, sisa utang pelanggan di faktur, bagian yang memotong utang, uang tunai yang keluar, laci
  kas yang dipakai, dan alasan bila belum bisa.
- `POST /api/v1/sales-returns/{id}/settle` (`return.sales.settle`, Idempotency-Key,
  `expected_version`):
  - hanya retur yang **semua barangnya sudah diterima** (RECEIVED); sekali per retur;
  - **potong utang dulu**: bagian = paling kecil antara nilai retur dan sisa utang faktur;
  - **sisanya tunai** dari laci kas kasir sendiri yang terbuka di cabang retur; ditolak bila laci
    belum dibuka atau uangnya tidak cukup;
  - piutang: `RETURN_CREDIT` (−nilai retur) dan, bila ada uang keluar, `RETURN_REFUND` (+uang
    tunai). Sisa utang faktur turun tepat sebesar potongan;
  - catatan faktur: potongan dihitung sebagai bagian yang **sudah lunas** (`paid_amount_cache`),
    sehingga aturan lama **dibayar + sisa = nilai faktur** tetap berlaku untuk semua pembayaran
    berikutnya; status bayar PAID/PARTIAL ikut menyesuaikan;
  - kas: satu pergerakan `SALES_RETURN_REFUND` (−uang tunai) di laci kasir; saldo laci yang
    diharapkan ikut turun;
  - retur menjadi **SETTLED** (Selesai).
- Penyesuaian bagian lama yang diperlukan:
  - **Tutup kas** mengenali pengembalian uang retur (dicocokkan dengan catatan penyelesaian),
    sama seperti pengembalian uang batal penjualan. Tanpa ini laci tidak bisa ditutup.
  - **Batal penjualan** (VOID-01) ditolak bila faktur sudah punya retur yang masih berlaku
    (alasan baru `HAS_RETURN`), supaya uang dan stok tidak dikembalikan dua kali.
- Migration 000092: izin katalog `return.sales.settle` (sensitif, tanpa grant produksi); tabel
  `sales_return_settlements` (tidak bisa diubah/dihapus; potongan + uang = nilai retur; potongan =
  paling kecil antara nilai dan sisa utang); penjaga status retur (Selesai hanya lewat
  penyelesaian di transaksi yang sama); pemeriksaan akhir transaksi (barang sudah diterima semua;
  isi buku piutang tepat; uang tunai keluar hanya bila utang faktur sudah nol; catatan faktur sama
  dengan buku piutang; uang keluar dari laci milik kasir yang menyelesaikan, laci masih terbuka,
  saldo laci cocok dengan pergerakannya).
- Layar `Penjualan → Retur`: tombol **Selesaikan** pada retur yang barangnya sudah diterima;
  pratinjau potongan utang dan uang tunai; pesan "Serahkan Rp … tunai kepada pelanggan".
- Seed demo: Kasir mendapat `return.sales.settle` (demo saja).

## Bukti uji

- PostgreSQL usaha `sales-return.postgres.integration.test.ts` 15/15 PASS:
  - faktur belum lunas (Rp100,00 setelah pembulatan): retur Rp30,03 memotong utang, tanpa uang
    keluar; faktur jadi dibayar Rp30,03 / sisa Rp69,97 / PARTIAL; ulang dengan kunci sama sama
    hasilnya; selesai dua kali ditolak; tanpa izin ditolak; database menolak ubah penyelesaian;
  - penjualan tunai Rp100,00 dibayar lewat jalur pembayaran tunai sungguhan; retur Rp10,01
    dikembalikan tunai dari laci kasir (saldo laci 200,00 → 189,99); piutang faktur tetap 0;
    batal penjualan untuk faktur itu ditolak (`HAS_RETURN`); laci ditutup dengan hitungan 189,99
    → CLOSED.
- Uji lama yang terdampak: tutup kas + penjagaan pembayaran tunai 33/33 PASS; unit API 873/873;
  LOCAL024 (database sekali pakai di komputer kerja) batal penjualan + laporan penjualan +
  pembayaran non-tunai 19/19 PASS.
- Web `sales-returns.test.tsx` 6/6; e2e `sales-returns-ui.spec.ts` 6/6 (desktop + HP 360, axe
  tanpa pelanggaran). Kontrak OpenAPI 46/46; seed demo unit 20/20.
- Seed demo penuh: NOT RUN.

## Di luar slice ini

- Pengembalian transfer/QRIS (RFD-01).
- Tutup retur yang barangnya tidak dibawa semua (RET-07).
- Laporan penjualan (RPT-SALES-01) belum mengurangi retur dari penjualan; laporan laba kotor
  (COST-01) perlu memperhitungkan retur.
