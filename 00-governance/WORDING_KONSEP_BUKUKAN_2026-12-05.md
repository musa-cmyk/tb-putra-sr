# Istilah tampilan "konsep" dan "bukukan", 2026-12-05

Dasar: keputusan Owner 2026-12-05 nomor 5 (`OWNER_DECISION_2026-12-05.md`): istilah "draft" dan
"posting" di layar diganti bahasa sederhana.

## Isi

Hanya teks layar berbahasa Indonesia di `apps/operations-web` (dan uji yang membacanya):

| Sebelumnya | Sekarang |
|---|---|
| draft / draf | konsep |
| diposting | dibukukan |
| memposting | membukukan |
| posting (kata benda: referensi, waktu, jumlah, saat …) | pembukuan |
| Posting … (tombol: penjualan, selisih stok, stok, penerimaan) | Bukukan … |
| status DRAFT / POSTED | Konsep / Dibukukan |

**Tidak berubah:** kode status di database dan API (`DRAFT`, `POSTED`), nama izin, nama kolom,
teks bahasa Inggris, dan teks yang dicatat di audit.

## Bukti uji

- Uji web operasional seluruhnya: 102 berkas, 1124 uji lulus (dijalankan dari root setelah build).
- Uji browser memakai label baru; dijalankan di CI penuh sebelum PR dibuka.
