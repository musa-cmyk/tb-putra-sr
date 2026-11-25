# PAY-LIST-02 — Struk transfer/QRIS di daftar pembayaran, 2026-11-26

Dasar: keputusan Owner NC-01 (kasir langsung mencatat lunas transfer/QRIS) dan NEXT-02. Celah di
roadmap: "daftar struk non-tunai". Sebelumnya daftar Pembayaran (PAY-01) hanya memuat bukti tunai,
sehingga pembayaran transfer/QRIS tidak bisa dicari atau dibuka lagi setelah dicatat.

- `GET /api/v1/payment-receipts` kini memuat bukti tunai dan bukti transfer/QRIS (PAY-NC-01b),
  masing-masing untuk satu faktur. Setiap baris membawa `payment_kind` (`CASH`/`NONCASH`);
  `meta.coverage` menjadi `INVOICE_RECEIPT_SLICE`.
- Cakupan tetap sama: cabang/loket bukti dibaca dari sesi kas (tunai) atau dari loket yang
  tercatat pada draf non-tunai; DENY dihormati; pemeriksaan cakupan ulang per baris tetap jalan.
- Filter nomor bukti, faktur, kode metode, pelanggan, status, dan waktu berlaku untuk keduanya.
- Halaman rincian `/payments/receipts/{id}?kind=noncash` menampilkan bukti transfer/QRIS (metode,
  rekening, nomor referensi, faktur, sisa tagihan). Hanya baca.
- Tanpa migration, izin, atau grant baru. Batal/pengembalian pembayaran non-tunai belum ada.
