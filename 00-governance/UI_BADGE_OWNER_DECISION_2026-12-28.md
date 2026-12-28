# Keputusan Owner — Angka di Menu, Ikon Tema, Nama Cabang (UI-BADGE-01)

Status: **ACTIVE — permintaan Owner 28 Desember 2026**. Melengkapi NOTIF-01 (10 Desember 2026) dan
UI-COLOR-01 (28 Desember 2026).

## Angka di menu samping

Lonceng dan menu samping memakai satu daftar yang sama. Angka hanya muncul bila ada yang perlu
dikerjakan, paling banyak ditulis `99+`. Kuning berarti menunggu; merah berarti kurang atau
terlambat.

| Menu | Yang dihitung | Tampil untuk akun yang boleh | Warna |
|---|---|---|---|
| Persetujuan | Permintaan yang menunggu keputusan akun ini | Membaca persetujuan | Kuning |
| Persediaan | Barang di bawah stok minimum | Membaca stok | Merah |
| Umur piutang | Pelanggan yang lewat jatuh tempo | Membaca piutang seluruh perusahaan | Merah |
| Pembelian | Faktur supplier yang lewat jatuh tempo | Membaca utang supplier | Merah |
| Pengiriman | Surat jalan yang belum berangkat | Menyiapkan atau memberangkatkan | Kuning |
| Transfer gudang | Transfer yang belum diterima atau siap dikirim | Menerima atau mengirim, di cabangnya | Kuning |
| Retur | Retur yang belum diterima atau belum diselesaikan | Menerima atau menyelesaikan | Kuning |
| Penyesuaian stok | Sudah disetujui, belum dibukukan | Membukukan | Kuning |
| Stok opname | Sedang dihitung, atau disetujui dan belum dibukukan | Menghitung atau membukukan | Kuning |

- Angka mengikuti cakupan akun, bukan cabang yang sedang dipilih. Akun seluruh perusahaan melihat
  jumlah semua cabang.
- Persetujuan, stok dan piutang dibaca tiap menit. Yang lain dibaca saat halaman dibuka dan sekitar
  tiga menit sekali, satu per satu, supaya tidak membebani sistem.

## Tema dan cabang

- Tombol tema hanya ikon: matahari untuk terang, bulan untuk gelap.
- Di bawah nama pengguna tertulis cabang dan loket yang dipilih, misalnya "Toko Pusat, Kasir 1".

## Batas

Hanya tampilan. Tidak ada perubahan API, database, izin, atau aturan bisnis.
