# Keputusan Owner — Warna Status dan Gerak (UI-COLOR-01, UI-MOTION-01)

Status: **ACTIVE — permintaan Owner 28 Desember 2026**. Melengkapi UI-SHELL-1 (16 November 2026):
hitam dan merah tetap warna merek untuk navigasi, judul, fokus dan tombol utama.

Sumber: Owner menilai tampilan terlalu datar. Owner meminta warna yang berbeda untuk aktif, gagal,
sedang dimuat, sudah keluar dan menunggu; warna grafik saat naik dan turun; dan gerak yang lebih
hidup tanpa memberatkan sistem.

## Warna status

| Warna | Arti | Contoh |
|---|---|---|
| Hijau | Aktif, disetujui, selesai | Aktif, Terbuka, Diterima, Dibukukan |
| Kuning | Menunggu seseorang | Menunggu, Diajukan, Dikembalikan untuk revisi |
| Biru | Sedang berjalan atau dimuat | Dalam pengiriman, Sedang dihitung, Memuat |
| Ungu | Barang sudah keluar | Sudah keluar, Terjual, Transfer keluar |
| Merah | Gagal, ditolak, terlambat berat | Gagal, Ditolak, Kedaluwarsa, Kredit ditahan |
| Abu-abu | Tidak berjalan | Konsep, Ditutup, Nonaktif, Dibatalkan |

- Setiap status tetap memakai tulisan dan punya bentuk ikon sendiri, jadi terbaca tanpa warna.
- Arti kode status ada di satu tempat (`toneOf` di `packages/ui`). Kode yang belum dikenal abu-abu.
- Grafik: hijau bila naik dari hari sebelumnya, merah bila turun, abu-abu bila tetap; disertai kata
  Naik, Turun, Tetap.

## Usulan yang ikut dipasang

- Satu warna untuk tiap bagian kerja di menu, pintasan dan kartu ringkasan: penjualan merah, kas dan
  pembayaran hijau, gudang oranye, pembelian biru, pemeriksaan ungu, data induk toska.
- Tombol Bayar dan Setujui hijau; Tolak bergaris merah.

## Gerak

- Hanya posisi, ukuran dan transparansi yang bergerak. Perpindahan halaman paling lama sekitar 0,3
  detik; garis grafik 0,75 detik, sekali saat tampil.
- Tidak ada gerak yang berulang selain garis biru di atas halaman selama data dimuat.
- Perangkat yang meminta "kurangi gerakan" tidak mendapat gerak sama sekali.

## Batas

Hanya tampilan. Tidak ada perubahan API, database, izin, atau aturan bisnis.
