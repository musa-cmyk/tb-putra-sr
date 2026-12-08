# IMP-03 — Impor data lama: stok awal dari template CSV, 2026-12-08

Lanjutan IMP-01/IMP-02, alur MCA yang sama: unggah → periksa → pratinjau → **Pemeriksa menyetujui
file** → simpan atomik → cocokkan.

## Isi

- Menu **Impor data lama** → **Jenis data: Stok awal** → unduh `stok-awal.csv`.
- Satu baris = satu SKU di satu lokasi gudang. Kolom: `sku*` (sudah ada, impor barang dulu),
  `lokasi*` (kode atau nama lokasi bertipe gudang), `jumlah*` (satuan dasar SKU), `harga_pokok`
  (modal per satuan dasar).
- Jumlah: `120`, `1.500` (titik = ribuan), `1,5` atau `1.5` (desimal), tidak boleh 0/negatif dan
  mengikuti jumlah desimal satuannya (mis. PCS harus bulat).
- Harga pokok kosong = **modal belum diketahui** (aturan SIP-04: modal tidak pernah ditebak); laba
  barang itu baru terhitung setelah ada pembelian bermodal.
- Ditolak: SKU/lokasi belum ada, lokasi bukan gudang (dalam perjalanan, rusak, dll.), SKU+lokasi
  sama dua kali di file (kode dan nama lokasi dianggap sama), dan **SKU yang sudah punya riwayat
  stok di lokasi itu** — stok awal hanya untuk barang yang belum pernah bergerak; koreksi sesudahnya
  memakai **Penyesuaian stok**.
- Simpan: setiap baris menjadi satu catatan **OPENING_BALANCE** lewat layanan buku stok
  (ledger kanonik → saldo → modal rata-rata), dengan jejak asal `TEMPLATE` + `OPENING|SKU@LOKASI`.
  Semua baris dalam satu transaksi; tanggal catatan = saat disimpan.
- Impor ulang file yang sama: "Sudah ada", tidak ada catatan kedua. Jumlah berbeda untuk SKU+lokasi
  yang sudah diimpor ditolak (pakai Penyesuaian stok).
- Tidak ada pengajuan harga; persetujuan cukup satu kali untuk file.

## API dan database

- `import_type: OPENING_STOCK` pada rute MCA; template `GET /api/v1/migration-templates/OPENING_STOCK`.
- Migration **000108** (aditif): `import_type` TEMPLATE boleh `OPENING_STOCK`; baris staging
  `opening_stock` boleh menunjuk `inventory_postings` (penjaga jenis↔tabel diperluas, sama
  perusahaan). Tidak memakai `external_identifiers`: jejak asal catatan stok (unik per perusahaan)
  adalah identitas impor ulang.

## Bukti uji

- `template-import-opening.postgres.integration.test.ts` 3/3 (format angka; sel salah dan
  duplikat ditandai tanpa menyentuh buku stok; 2 stok awal dengan/tanpa modal, saldo dan modal
  rata-rata benar, pengunggah tidak bisa menyetujui, rekonsiliasi MATCHED, impor ulang 0 baru,
  jumlah berbeda ditolak).
- Tes impor pelanggan dan barang tetap lulus; web `template-import.test.tsx` 4/4.
