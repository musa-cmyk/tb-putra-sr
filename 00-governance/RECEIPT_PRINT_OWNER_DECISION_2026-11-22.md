# Keputusan Owner — Cetak Struk Penjualan 80 mm (PRINT-01), 2026-11-22

Status: ACTIVE. Dasar: keputusan Owner 19 Nov 2026 di
`STORE_SETUP_OWNER_DECISION_2026-11-19.md` — NEXT-01 (urutan kedua: "Cetak struk & batal
transaksi"), NEXT-02 (boleh menambah API/tabel lewat PR), NEXT-03 (printer **thermal 80 mm**).
Mengikuti Feature Matrix SAL-17 dan Workflow 03-A §16/S11.

## Aturan

- Struk hanya bisa dicetak untuk penjualan yang **sudah diposting** (faktur POSTED/LOCKED).
- Isi struk diambil dari faktur di server (toko, cabang, alamat, nomor faktur, tanggal, kasir,
  pelanggan, barang, total, pembayaran, uang diterima, kembali, sisa tagihan), bukan dari browser.
- **Setiap cetakan dicatat** di tabel baru `document_prints` (hanya tambah; tidak bisa diubah atau
  dihapus) dengan nomor salinan, pengguna, waktu, tata letak, dan alasan bila diisi. Cetakan
  pertama bertanda **ASLI**, berikutnya **SALINAN KE-n**. Nomor faktur tidak pernah berubah.
- Mencetak **tidak mengubah** penjualan, stok, piutang, atau uang. Printer gagal tidak membatalkan
  penjualan; kasir cukup mencetak ulang (S11).
- Membuka halaman cetak tidak mencatat apa pun; cetakan baru tercatat hanya saat tombol
  **Cetak struk** ditekan. Mengulang setelah hasil belum pasti memakai kunci yang sama sehingga
  tidak menambah salinan.
- Izin baru `sales.invoice.print` (migration 000076, tanpa grant otomatis). Pemilik mendapatkannya
  lewat SETUP-03; peran kasir demo diberi izin ini.
- Audit `sales.invoice.printed` / `sales.invoice.reprinted` dan event outbox `document.printed`.

## Batas

- Tata letak yang tersedia: `THERMAL_80`. Nota A5/PDF dan surat jalan menyusul bila diminta.
- Mencetak lewat menu browser (Ctrl+P) di luar tombol aplikasi tidak bisa dicegah oleh aplikasi
  web; jejak resmi tetap catatan `document_prints`.
- Batal transaksi (void/reversal) adalah PR terpisah karena mengubah stok dan uang.
