# Data uji impor (DEMO-RESET-1)

Data contoh untuk mencoba menu **Pengaturan → Impor data lama** di demo. Semua kode berawalan
`UJI-`, jadi mudah dikenali. Bukan data toko sungguhan.

Isi file dan urutan impor (jenis data di layar impor):

| Urutan | File | Jenis data | Isi |
|---|---|---|---|
| 1 | `1-pelanggan.csv` | Pelanggan | 25 pelanggan (UMUM dan KONTRAKTOR) |
| 2 | `2-barang.csv` | Barang | 40 barang, harga di daftar `HARGA-UMUM` |
| 3 | `3-stok-awal.csv` | Stok awal | stok di `RAK-UTAMA` (Toko Pusat) dan sebagian di `RAK-SMU` |
| 4 | `4-deposit-awal.csv` | Deposit awal | 6 pelanggan |
| 5 | `5-piutang-awal.csv` | Piutang awal | 10 nota lama, cabang `PST`/`SMU` |
| 6 | `6-pemasok.csv` | Pemasok | 8 pemasok |
| 7 | `7-utang-awal.csv` | Utang awal | 8 faktur pemasok |

Kode jenis pelanggan, kategori, satuan, lokasi, daftar harga, dan cabang mengikuti data contoh
seed demo. Setiap file harus disetujui Pemeriksa sebelum disimpan; harga barang juga.

Setelah selesai mencoba, data dibersihkan dengan **reset demo**
(`09-runbooks/DEMO_ONLINE_RENDER_SUPABASE.md`, bagian "Reset demo").
