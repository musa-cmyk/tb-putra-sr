# IMP-04 — Impor data lama: deposit pelanggan awal dari template CSV, 2026-12-08

Lanjutan IMP-01..03, alur MCA yang sama: unggah → periksa → pratinjau → **Pemeriksa menyetujui
file** → simpan atomik → cocokkan.

Keputusan Owner 2026-12-08: piutang awal dibuat sebagai **nota lama yang bisa dilunasi di kasir**
(perubahan bagian pembayaran, disetujui Owner). Karena itu no.43 dibagi dua: **no.43 deposit awal
(dokumen ini)** dan **no.43b piutang awal** (nota lama + pelunasan di kasir).

## Isi

- Menu **Impor data lama** → **Jenis data: Deposit pelanggan awal** → unduh `deposit-awal.csv`.
- Satu baris = satu pelanggan. Kolom: `kode_pelanggan*` (sudah ada, impor pelanggan dulu),
  `saldo_deposit*` (mis. `250000`, `250.000`, `Rp 1.500,50`; harus lebih dari 0).
- Ditolak: pelanggan belum ada, pelanggan muncul dua kali di file, jumlah tidak valid, dan
  **pelanggan yang sudah punya riwayat deposit** — deposit awal hanya untuk pelanggan yang belum
  pernah setor; tambahan sesudahnya memakai **Setor deposit**.
- Simpan: setiap baris menjadi satu catatan **OPENING_BALANCE** di buku deposit pelanggan (sumber
  kebenaran saldo deposit). Saldo langsung bisa dipakai bayar / ditarik dengan aturan deposit yang
  sudah ada. Tidak ada gerakan kas (uangnya sudah diterima toko sebelum aplikasi dipakai).
- Impor ulang file yang sama: "Sudah ada". Jumlah berbeda untuk pelanggan yang sudah diimpor
  ditolak (pakai Setor/Tarik deposit).
- Riwayat deposit pelanggan menampilkan "Saldo awal (impor)" (juga label "Dari retur" untuk
  catatan RETURN_REFUND yang sebelumnya tampil sebagai kode).

## API dan database

- `import_type: OPENING_DEPOSIT` pada rute MCA; template `GET /api/v1/migration-templates/OPENING_DEPOSIT`.
- Migration **000109** (aditif):
  - `import_type` TEMPLATE boleh `OPENING_DEPOSIT`; baris staging `opening_deposit` boleh menunjuk
    `customer_deposit_ledger` (penjaga jenis↔tabel diperluas, sama perusahaan);
  - indeks unik: **satu** OPENING_BALANCE per pelanggan;
  - pemeriksa catatan deposit: OPENING_BALANCE hanya sah bila menunjuk baris impor
    `opening_deposit` dari batch TEMPLATE yang sudah disetujui dan sedang/sudah disimpan, pelanggan
    sama (dicocokkan lewat kode), jumlah sama (dibaca saat file diunggah), positif, tanpa baris
    pembayaran, dan pelanggan belum punya riwayat deposit lain.

## Bukti uji

- `template-import-deposit.postgres.integration.test.ts` 2/2 (sel salah, duplikat, pelanggan
  dengan riwayat ditandai; 2 deposit awal, saldo benar, pengunggah tidak bisa menyetujui,
  rekonsiliasi MATCHED, impor ulang 0 baru, jumlah lain ditolak, database menolak catatan deposit
  awal tanpa baris impor yang disetujui).
- Tes impor lain tetap lulus; web `template-import.test.tsx` 5/5.
