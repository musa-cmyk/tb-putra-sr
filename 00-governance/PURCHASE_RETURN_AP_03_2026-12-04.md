# AP-03 — Retur pembelian ke pemasok, 2026-12-04

Dasar: keputusan Owner 2026-12-04 nomor 2 (retur pembelian dibuat **sekarang**). Kontrak:
PRD-PUR-007, BR-08.09 (stok berkurang saat barang dikirim; penyelesaian ke pemasok terpisah
tetapi tertaut), Lock API PUR-16/17, alur Return bagian 17–19, Lock Database `purchase_returns`
dan `purchase_return_items`, F4-DEC-014 (memakai port fisik retur yang sudah ada).

## Isi

- `POST /api/v1/purchase-returns` (izin `purchase.return.create`): ajukan retur dari **satu
  penerimaan barang yang sudah diposting**. Jumlah per baris paling banyak = diterima − pembalikan
  − retur terkirim − permintaan retur lain yang masih hidup. Alasan (modul PURCHASING) wajib.
  **Stok belum bergerak.** Nilai retur dihitung dari modal baris penerimaan.
- `POST /api/v1/purchase-returns/{id}/dispatch` (izin `purchase.return.dispatch`,
  `expected_version`): barang diserahkan ke pemasok. Sekali dan atomik:
  - stok keluar dari lokasi penerimaan (inventory `PURCHASE_RETURN`) dan bukti fisik retur;
  - **barang yang belum ditagih** → hanya mengurangi sisa yang bisa ditagih (`NOT_INVOICED`);
  - **barang yang sudah ada di tagihan yang dibukukan** → hutang tagihan itu berkurang sebesar
    jumlah × harga tagihan (`PAYABLE_OFFSET`, buku hutang `RETURN_CREDIT`);
  - barang di tagihan yang **belum dibukukan** → ditolak (bukukan dulu);
  - tagihan yang **sudah lunas** → ditolak (nota kredit/refund pemasok belum dibuat).
- `GET /api/v1/purchase-returns` dan `/{id}` (izin `purchase.return.read`).
- Layar: tombol **Ajukan retur** di rincian penerimaan barang yang sudah diposting; halaman
  Pembelian → **Retur pembelian** dengan tombol **Kirim ke pemasok**.
- Pembuatan tagihan pemasok memperhitungkan barang yang sudah diretur.

## Database (migration 000098, aditif)

Izin katalog `purchase.return.read/create/dispatch` (tanpa grant produksi); tabel
`purchase_returns` dan `purchase_return_items` dengan penjaga (fakta permintaan tetap; hanya
REQUESTED → DISPATCHED/CANCELLED); pemeriksaan saat commit: setiap baris punya bukti fisik dari
posting stok retur ini, dan potongan hutang = buku hutang `RETURN_CREDIT`.

**Tambahan kontrak:** nilai penyelesaian `NOT_INVOICED` di samping CREDIT_NOTE/REFUND/
PAYABLE_OFFSET yang dikunci (untuk barang yang belum pernah ditagih; tidak ada uang yang
bergerak). Mohon persetujuan Owner atas tambahan ini.

## Asumsi yang perlu diketahui Owner

- Retur pembelian dari penerimaan barang **tanpa persetujuan Pemeriksa** (alur mewajibkan
  persetujuan hanya untuk nilai besar/tanpa penerimaan; batasnya CONFIG BR-08.11 belum ada).
- Pemasok yang menolak barang retur (DISPUTED), penggantian barang, nota kredit dan refund pemasok
  belum dibuat.
- Barang dari tagihan berpajak belum didukung (ditolak dengan pesan jelas).

## Demo (bukan produksi)

Peran Gudang demo mendapat `purchase.return.read/create/dispatch`.

## Bukti uji

- PostgreSQL `purchase-return.postgres.integration.test.ts` 3/3: lebih dari yang diterima ditolak,
  tanpa izin ditolak, permintaan tidak mengubah stok dan memegang jumlahnya, ulang aman, versi lama
  ditolak, kirim → stok berkurang dan sisa tagihan berkurang, tidak bisa dikirim dua kali,
  database menolak ubah/hapus; dari tagihan dibukukan → hutang 100 jadi 60, stok 6; tagihan lunas →
  ditolak, stok dan hutang tetap.
- Suite pembelian/hutang lain tetap lulus (108/108). Web `purchase-returns.test.tsx` 2/2; kontrak
  46/46.
