# IMP-02 — Impor data lama: barang, SKU, satuan, harga jual dari template CSV, 2026-12-08

Lanjutan IMP-01 (`LEGACY_IMPORT_IMP_01_2026-12-08.md`), alur MCA yang sama: unggah → periksa →
pratinjau → **Pemeriksa menyetujui file** → simpan atomik → cocokkan.

Keputusan Owner 2026-12-08 (sementara, lihat `claude/TBPSR_CLIENT_QUESTIONS.md`):

- **Persetujuan harga sekali untuk semua.** Mesin harga (K-PRC, LOCKED) mewajibkan setiap harga
  punya bukti persetujuan F0-B sendiri — dipakai lagi oleh kasir dan bukti penjualan. Karena itu
  setiap harga dari file tetap menjadi versi konsep + pengajuan sendiri, dan Pemeriksa
  menyetujuinya **dengan satu tombol "Setujui semua harga"**. Aturan harga tidak diubah.
- **Harga minimum kosong = harga jual** (kasir tidak bisa menurunkan harga tanpa persetujuan).

## Isi

- Menu **Impor data lama** → pilih **Jenis data: Barang, satuan, harga jual** → unduh `barang.csv`.
- Satu baris = satu SKU. Kolom: `kode_barang*`, `nama_barang*`, `kategori*`, `merek`, `alias`,
  `bisa_diretur` (ya/tidak, kosong = ya), `sku*`, `satuan*` (satuan dasar), `harga_jual`,
  `harga_minimum`, `daftar_harga`. Barang dengan beberapa SKU mengulang kolom barangnya (harus sama).
- Kategori, merek, satuan boleh ditulis **kode atau nama** yang sudah ada di Master.
- Harga boleh ditulis `65000`, `65.000`, `Rp 65.000`, `65.000,50`. Minimum tidak boleh melebihi
  harga jual. `daftar_harga` wajib bila ada harga; daftar harga kontrak pelanggan tidak bisa dipakai.
- Pemeriksaan lain: sku berulang di file, kode barang/sku sudah dipakai di aplikasi, data master
  belum ada. Baris salah → tidak ada yang tersimpan.
- Simpan: barang dan SKU (satuan dasar) dibuat lewat layanan Master barang; harga dibuat sebagai
  konsep lewat layanan Daftar harga + pengajuan persetujuan (pembuat = yang menyimpan).
- **Harga mulai berlaku pukul 00.00 WIB berikutnya yang minimal 12 jam lagi** (mesin harga tidak
  mengizinkan harga mundur). Pemeriksa harus menyetujui sebelum jam itu; bila terlambat, harga
  yang tertinggal diisi lewat menu Daftar harga.
- Impor ulang file yang sama: semua baris "Sudah ada", tidak ada barang/harga baru.
- Satuan tambahan (konversi, mis. dus = 12 pcs) dan barcode **belum** termasuk; diisi di aplikasi.

## API dan database

- `import_type: PRODUCT` pada rute MCA; template `GET /api/v1/migration-templates/PRODUCT`.
- Baru: `POST /api/v1/migration-batches/{batchId}/price-approvals` (MIG-API-014, izin
  `migration.approve`): mencatat persetujuan F0-B untuk setiap harga yang menunggu dari batch ini.
  Pratinjau batch barang menambah `prices: {total, pending, approved}`.
- Migration **000107** (aditif): `import_type` TEMPLATE boleh `PRODUCT`. Penjaga harga tidak berubah.
- `PricingService.save` bisa berjalan di dalam transaksi impor; usulan aktivasi harga dipakai
  bersama oleh endpoint harga yang lama (perilaku sama).

## Bukti uji

- `template-import-product.postgres.integration.test.ts` 3/3 (format rupiah; semua sel salah
  ditandai tanpa pengajuan; 2 barang/3 SKU/2 harga konsep, pengunggah tidak bisa menyetujui harga,
  Pemeriksa menyetujui 2 harga sekali tekan + ulang tanpa dobel, harga aktif, rekonsiliasi MATCHED,
  impor ulang 0 baru).
- `template-import.integration.test.ts` 4/4 (pelanggan, tidak berubah). Web `template-import.test.tsx` 3/3.
