# PICKUP-01 — Retur dijemput toko, 2026-12-07

Dasar: jawaban **sementara** Owner 2026-12-07 (R-2 di `claude/TBPSR_CLIENT_QUESTIONS.md`): retur di
luar toko harus diajukan dulu (diterima/tidak), ongkir mengikuti zona.

## Isi

- Form **Ajukan retur**: pilihan **Penyerahan barang** — "Pelanggan membawa ke toko" (bawaan)
  atau "Dijemput toko - Zona X (ongkir jemput Rp …)". Zona dari ZONE-01.
- Pengajuan retur tetap diputuskan **Pemeriksa** (RET-03, tidak berubah); ringkasan untuk
  Pemeriksa menampilkan "Dijemput toko; ongkir jemput Rp …". Ditolak = tidak dijemput.
- Ongkir jemput **dikunci saat pengajuan** (perubahan tarif zona sesudahnya tidak berpengaruh)
  dan **dipotong saat retur diselesaikan**, setelah biaya restocking (FEE-01): kredit faktur =
  nilai retur − biaya restocking − ongkir jemput. Berlaku untuk tunai, transfer balik, dan deposit.
- Ongkir jemput yang sama atau lebih besar dari nilai retur ditolak saat pengajuan.
- Layar Selesaikan menampilkan baris "Ongkir jemput - ditahan toko". Laporan penjualan mengurangi
  retur sebesar nilai − biaya restocking − ongkir jemput.

Perlu dikonfirmasi klien: apakah retur jemput juga kena biaya restocking (sekarang: ya, keduanya
dipotong), dan apakah ongkir jemput sama dengan tarif antar zona (sekarang: sama).

## API dan database

- `POST /api/v1/sales-returns` menerima `pickup_zone_id`; detail retur menambah `pickup`,
  `pickup_fee`; pratinjau dan hasil penyelesaian menambah `pickup_fee`.
- Migration **000105** (aditif): `sales_returns.pickup_zone_id/pickup_fee`, kolom `pickup_fee` pada
  penyelesaian dan transfer balik, aturan jumlah dan pemeriksaan saat commit memperhitungkan ongkir
  jemput (harus sama dengan yang dikunci pada pengajuan). Retur lama: 0.

## Bukti uji

- PostgreSQL: `sales-return.postgres.integration.test.ts` uji 21 (ongkir melebihi nilai ditolak,
  dikunci saat pengajuan, 20.02 − 5.00 = 15.02 ke deposit, kredit piutang −15.02) — 24/24 lulus.
- Web: `sales-returns.test.tsx` 13/13.
