# Keputusan Owner — Batal Penjualan yang Sudah Diposting (VOID-01), 2026-11-22

Status: ACTIVE. Dasar: keputusan Owner 19 Nov 2026 di
`STORE_SETUP_OWNER_DECISION_2026-11-19.md` — NEXT-01 (urutan kedua: "Cetak struk & batal
transaksi"), NEXT-02 (boleh menambah API/tabel lewat PR) — dan jawaban Owner 22 Nov 2026:

| Pertanyaan | Keputusan Owner |
|---|---|
| Siapa yang menyetujui batal | **Pemeriksa/Supervisor**; kasir hanya mengajukan dan tidak boleh menyetujui pengajuannya sendiri |
| Batas waktu batal (BR-SAL-10, sebelumnya belum dikunci) | **Hari yang sama** (tanggal faktur = hari ini, zona Asia/Jakarta) |
| Uang kembali diambil dari mana | **Laci kas yang sedang buka** — laci kasir yang mengajukan, di loket penjualan itu |

Mengikuti Lock API SAL-09 (`POST /api/v1/sales-orders/{orderId}/void`, izin `sales.order.void`,
POSTED → VOID), BR-00.02, BR-04.11 (setelah stok keluar/pembayaran, koreksi lewat reversal),
BR-13.03 (alasan wajib), Workflow 03-A §15 dan skenario S08 ("void setelah bayar tunai: reversal
cash + stock"), serta matriks peran 03-A §20 (Void posted sale: kasir *Request*, supervisor *Approve*).

## Aturan

- Hanya penjualan **ambil sendiri** yang **sudah diposting** pada **hari yang sama**. Penjualan antar,
  penjualan kredit, dan pembayaran non-tunai menyusul di tahap pembayaran non-tunai/pengiriman.
- Kasir mengajukan dari halaman penjualan (tombol **Batalkan penjualan**) dengan alasan dari modul
  `sales.void` (catatan wajib bila alasannya meminta). Pengajuan **tidak mengubah apa pun**:
  penjualan tetap POSTED sampai disetujui.
- Bila pembeli sudah membayar tunai, kasir harus punya **laci kas terbuka** di loket itu dengan uang
  cukup. Laci itu dicatat pada pengajuan.
- Pemeriksa menyetujui lewat menu **Persetujuan** (F0-B, pemeriksa independen, tanpa persetujuan
  diri sendiri). Ringkasan yang dibaca Pemeriksa memakai bahasa biasa: nomor penjualan/faktur,
  pelanggan, pengaju, alasan, total, uang yang dikembalikan, laci kas, barang, dan akibatnya.
- Saat disetujui, **dalam satu transaksi**:
  1. stok kembali lewat satu posting `REVERSAL` dari pengeluaran penjualan itu, dengan harga pokok asal;
  2. piutang: entri `INVOICE_VOID` (−total faktur) dan, bila sudah dibayar, `VOID_REFUND` (+jumlah
     dibayar) sehingga saldo faktur menjadi nol;
  3. kas: satu pergerakan `SALES_VOID_REFUND` (−jumlah dibayar) di laci yang dicatat, dan saldo
     harapan laci berkurang sebesar itu;
  4. faktur POSTED → **REVERSED**, pesanan POSTED → **VOID**; nomor dokumen tidak pernah dipakai ulang.
- Tidak ada baris yang dihapus atau diedit isinya. Struk pembayaran tunai tetap POSTED sebagai bukti
  uang pernah diterima; pengembaliannya tercatat sebagai pergerakan kas baru.
- Persetujuan ditolak dengan aman (tanpa perubahan) bila: penjualan berubah sejak diajukan (mis. ada
  pembayaran baru), sudah lewat hari, laci kas sudah tidak terbuka, atau uang laci tidak cukup.
  Pemeriksa lalu menolak pengajuan itu dan kasir mengajukan ulang.
- Pengajuan yang ditolak/dikembalikan/dibatalkan/kedaluwarsa menjadi **LAPSED** saat kasir
  mengajukan lagi; paling banyak satu pengajuan aktif per penjualan.
- Penutupan laci kas mengenali pengembalian uang batal penjualan (harus cocok dengan catatan batal
  yang POSTED); sumber lain yang tidak dikenal tetap menolak penutupan.

## Database (migration 000077, hanya tambah)

- Izin katalog `sales.order.void` (tanpa grant otomatis; Pemilik mendapatkannya lewat SETUP-03).
- Tabel saksi `sales_order_voids` (tidak bisa dihapus; isi pengajuan tidak bisa diubah; REQUESTED →
  POSTED hanya di transaksi aktivasi; REQUESTED → LAPSED hanya setelah pemeriksa mengakhiri tanpa
  setuju). Pemeriksaan saat commit memastikan permintaan APPROVED, pesanan VOID, faktur REVERSED,
  saldo piutang faktur nol, uang laci = jumlah dibayar, dan stok kembali lewat REVERSAL dari
  posting penjualan itu sendiri.
- Penjaga pesanan (salinan 000066 + satu cabang): POSTED → VOID hanya dengan saksi batal transaksi itu.
- Penjaga faktur: POSTED → REVERSED hanya dengan saksi batal; faktur REVERSED final.

## Jejak

- Audit `sales.order.void_requested`, `sales.order.voided`, `sales.invoice.reversed`; outbox
  `sales.order.void_requested` dan event katalog `sale.voided`.

## Data demo

- Peran kasir demo mendapat `sales.order.void`; kebijakan persetujuan `sales.order.void` dengan
  langkah peran Pemeriksa; dua alasan contoh (`Salah input transaksi`, `Pembeli batal membeli`).
- Produksi tidak menjalankan seed demo; toko asli menambah alasan dan kebijakan lewat menu.

## Batas

- Batal sebagian (sebagian barang) adalah **retur**, tahap terpisah.
- Penjualan yang dibayar non-tunai, penjualan kredit, dan penjualan antar belum bisa dibatalkan di sini.
