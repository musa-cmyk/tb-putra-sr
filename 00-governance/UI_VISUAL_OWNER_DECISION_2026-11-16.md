# Keputusan Owner — Tampilan Aplikasi Operasional (UI-SHELL-1)

Status: **ACTIVE — keputusan Owner 16 November 2026**.

Sumber: Owner mencoba demo dengan akun kasir, pemeriksa dan gudang (16 Nov 2026): fungsi dinilai
sudah baik, tetapi tampilan kurang rapi. Owner meminta tata letak dan visual dirapikan lebih dulu,
dengan warna **kombinasi hitam dan merah, bukan hijau**.

## Keputusan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| UI-SHELL-1a | Warna | Hitam + merah; hijau tidak lagi dipakai sebagai warna merek | Token `--black #000000`, `--red #c8102e`; tombol utama hitam, merah untuk penanda halaman aktif, judul, fokus dan tindakan berbahaya. Kuning/oranye tetap untuk peringatan agar artinya tidak berubah. |
| UI-SHELL-1b | Tata letak | Dirapikan | Navigasi samping hitam yang dikelompokkan per pekerjaan (Penjualan, Kas & pembayaran, Gudang, Pembelian, Data induk, Pemeriksaan, Pengaturan, Akun); di layar kecil menjadi tombol **Menu**. Beranda berisi pintasan kerja sesuai izin pengguna. |

## Batas

- Hanya tampilan. Tidak ada perubahan API, database, izin, atau aturan bisnis.
- Tautan navigasi hanya muncul bila izinnya ada, persis seperti sebelumnya; otorisasi tetap di
  server.
- Huruf Archivo (SIL Open Font License 1.1) disimpan di repository (`apps/operations-web/app/fonts/`),
  tidak diambil dari layanan luar saat aplikasi berjalan.
- Mode gelap tetap tersedia; cetak tetap hitam di atas putih tanpa navigasi.

## Belum termasuk (tahap berikutnya)

- Gambar produk di setiap barang: butuh keputusan tempat penyimpanan foto dan siapa yang boleh
  mengunggah.
- Menyederhanakan teks teknis di halaman (mis. kode layar, ID panjang, catatan pengembang).
