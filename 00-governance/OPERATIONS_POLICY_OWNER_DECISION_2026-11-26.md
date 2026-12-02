# Keputusan Owner — HPP, Pengiriman, Retur, Foto Publik, Refund Non-tunai (2026-11-26)

Status: **DIPUTUSKAN OWNER** (lewat percakapan 2026-11-26 07.55–08.05 WIB). Usulan awal disusun
dengan bantuan AI lain (Gemini), lalu dicek terhadap aturan LOCKED oleh Claude; pilihan akhir
diambil Owner. Dokumen ini mengisi parameter yang berstatus PENDING/CONFIG; tidak mengubah aturan
LOCKED.

## COST-01 — Metode HPP (BR-06.11) dan laba kotor (BR-12.12)

- Metode HPP satu kebijakan tingkat perusahaan: **rata-rata tertimbang** (weighted average).
- Laba kotor = penjualan bersih − HPP. HPP sebuah penjualan diambil dari nilai yang tercatat di
  `inventory_ledger` saat barang dikeluarkan (posting penjualan); nilai itu tidak berubah oleh
  pembelian berikutnya.
- Bila sebagian barang belum punya nilai modal (stok lama tanpa harga), laporan menampilkan
  "modal belum diketahui" untuk penjualan itu, tidak dianggap nol.

## DLV-01..03 — Pengiriman (BR-09.12)

- **DLV-01 Bukti terima:** wajib nama penerima + waktu dari server + pengguna/sopir (BR-09.06) +
  **satu foto** barang di lokasi penurunan. Tanda tangan tidak wajib.
- **DLV-02 Ongkir:** ditetapkan **saat penjualan dibuat** dan ikut masuk faktur (BR-09.02,
  BR-09.10). Bawaan Rp 0; kasir boleh mengisi ongkir manual (atau zona bila nanti dibuat).
  Faktur yang sudah diposting tidak diubah untuk ongkir.
- **DLV-03 Kirim sebagian:** **diizinkan** (BR-09.05). Satu faktur dapat memiliki beberapa
  surat jalan; dicatat jumlah faktur, jumlah terkirim, dan sisa kirim.

## RET-01..04 — Retur penjualan (BR-10.11, BR-10.12)

- **RET-01 Batas waktu:** 7 hari kalender. Dihitung dari tanggal barang diterima (barang dikirim)
  atau tanggal faktur (barang dibawa sendiri). Wajib nomor faktur asli (BR-10.02).
- **RET-02 Barang tidak bisa diretur:** kemasan semen/mortar/dempul/lem/nat yang sudah
  sobek/terbuka/basah/mengeras; cat tinting dan cat yang segelnya dibuka; besi/hollow/kayu/triplek
  yang sudah dipotong atau ditekuk; kabel/selang/karpet/talang yang dipotong per meter; barang
  pesanan khusus (indent). Ditandai per produk dengan penanda "boleh diretur" (tambahan aditif
  pada master produk; lewat PR yang dicek Owner, NEXT-02). Kondisi fisik tetap diperiksa per
  baris saat barang diterima (BR-10.04).
- **RET-03 Persetujuan:** **semua retur** wajib disetujui Pemeriksa (mulai Rp 0) sebelum uang
  keluar dari laci kas atau utang dipotong. Tanpa persetujuan sendiri (F0-B).
- **RET-04 Penyelesaian:** faktur kredit memotong utang lebih dulu (BR-10.07). Belum ada biaya
  restocking; ongkir retur belum diatur (bawaan: pelanggan membawa barang kembali ke toko).

## IMG-01 — Foto produk di web publik (PUBLIC_WEB_ADDENDUM)

- Produk yang dipublikasikan tetap tampil walau belum berfoto. Foto produk yang diunggah pengguna
  berizin dianggap foto publik yang disetujui dan tampil otomatis; produk tanpa foto memakai gambar
  pengganti berlogo TB Putra SR.
- Foto demo buatan AI hanya untuk demo; produksi mulai bersih.

## RFD-01 — Pengembalian uang penjualan transfer/QRIS

- Uang dikembalikan dengan **transfer balik** oleh Pemilik/Keuangan, **disetujui Pemeriksa**,
  dengan nomor referensi transfer dicatat. Tidak memakai laci kas.

## Urutan pengerjaan

Mengikuti NEXT-01 tahap 4: pengiriman → retur → laporan laba kotor; masing-masing slice kecil
lewat PR satu per satu.
