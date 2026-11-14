# Status modul dan tahapan lokal

Tanggal 11 Oktober 2026. Status di bawah membedakan bagian yang telah terbukti dari penerimaan seluruh modul. Daftar rinci memuat 315 kriteria dan 93 persyaratan dari PRD serta addendum, dengan sumber dan nomor baris pada [acceptance-inventory.md](acceptance-inventory.md).

Inventaris saat ini: 40 kriteria **Selesai diuji**, 140 **Sedang dikerjakan**, 66 **Tertahan keputusan**, 69 **Belum dimulai**. Kriteria selesai memakai bukti historis dengan batas slice yang tertulis; angka ini bukan persentase penyelesaian usaha. Pengujian baru menambah bukti, bukan menghapus klausul penerimaan yang belum ditutup.

| Modul | Status keseluruhan | Bagian yang tersedia atau diuji | Batas penerimaan berikutnya |
|---|---|---|---|
| Keamanan dan konteks perusahaan | Sedang dikerjakan; fondasi tertentu selesai diuji | Auth, scope, hostname dan pengaman database existing; regresi native lulus | Semua alur bisnis baru harus memakai kontrol yang sama; review browser lintas modul belum lengkap |
| Persetujuan | Sedang dikerjakan; fondasi tertentu selesai diuji | Maker/checker, eksekusi dan kedaluwarsa pada slice existing | Kontrak approval Sales/manual price masih diperlukan |
| Produk dan satuan | Sedang dikerjakan | Master produk/SKU, satuan dasar, konversi serta barcode existing diuji native | Penerimaan menyeluruh seluruh variasi dan browser terhadap data canonical perlu diselesaikan |
| Stok, penyesuaian, opname dan transfer | Sedang dikerjakan | Posting, penyesuaian, opname, transfer serta batas integritas existing diuji native | Alur lintas penjualan/delivery/retur dan latihan browser menyeluruh belum lengkap |
| Pembelian | Sedang dikerjakan | PO, penerimaan dan slice purchasing existing diuji native | Posting utang/pembayaran, retur dan penutupan Finance belum selesai |
| Pelanggan | Sedang dikerjakan | Master, kontak/alamat, siklus aktif serta kontrak harga existing diuji native | Keterkaitan piutang/credit limit dan browser penuh belum diterima |
| Pricing | Sedang dikerjakan; integrasi Sales tertahan keputusan | Foundation, lifecycle, resolver, kontrak pelanggan serta evaluasi manual diuji native | Nama izin/satuan limit, approval baris, alokasi diskon/pembulatan dan snapshot Sales harus dikunci; hasil evaluasi manual belum menjadi harga transaksi sah |
| Penjualan dan kasir | Belum dimulai untuk alur transaksi penuh; aturan tertentu tertahan keputusan | Dokumen alur tersedia | Draft/order, otorisasi, snapshot, reservasi, posting dan penerimaan browser end-to-end belum selesai |
| Pembayaran, utang/piutang dan kas | Belum dimulai untuk modul transaksi penuh; konfigurasi usaha tertahan keputusan | Dokumen tersedia, purchasing invoice masih irisan/draft | Saldo awal, konfigurasi akun/metode pembayaran serta posting/double-posting/rekonsiliasi belum diterima; jangan mengarang nilai nyata |
| Delivery dan retur | Belum dimulai untuk alur modul penuh | Dokumen alur dan ketergantungan stok tersedia | Eksekusi fisik, otorisasi, reversal dan kaitan finansial belum diterima |
| Laporan | Belum dimulai untuk modul laporan penuh | Dokumen kebutuhan tersedia | Sumber ledger canonical, filter/scope, total dan drill-down perlu dibangun serta dibandingkan dengan transaksi sintetis |
| Katalog publik tanpa checkout | Sedang dikerjakan; katalog baca selesai diuji | Browser → Next → API → PostgreSQL untuk enam rute pada tiga ukuran, kasus negatif, 18 gambar demo | Penerbitan admin, SHOW_PRICE, status stok, asset/logo/peta/promo serta pemeriksaan rate-limit lanjutan belum diterima |
| Backup, pemulihan dan cutover | Sedang dikerjakan; pemulihan logis sintetis selesai diuji | Tiga backup/restore terpisah, 77 tabel dan 29 migrasi tiap database cocok | Pemulihan usaha/mesin penuh, waktu pemulihan, pemetaan data lama serta keputusan cutover belum diterima; UAT tidak dipulihkan |

## Tahapan yang konkret

1. **Pemeriksaan awal dan perlindungan WIP — selesai untuk tahap ini.** Checkout serta keputusan owner diperiksa; 37 berkas WIP awal cocok dengan manifest Batch 1B.4. Tidak ada reset, stage, commit, push, merge, atau perubahan pada UAT/relay.
2. **Pengujian terisolasi dan inventaris — selesai sebagai alat dasar; penerimaan tetap bertahap.** Regresi 340 tes dan backup/restore dapat diulang tanpa menerima URL database aktif. Inventaris harus diperbarui setiap ada bukti atau keputusan baru.
3. **Katalog baca dan review tampilan — selesai diuji dalam batas bagian ini.** PUB-API-001–005, enam rute, negatif, jam/kontak, serta galeri sudah tersedia. Lihat [bukti katalog](public-read-verification.md) dan [panduan demo](../../09-runbooks/LOCAL_CLIENT_REVIEW.md).
4. **Penerbitan admin katalog — implementasi independen berikutnya, belum dimulai pada tahap ini.** Bangun PUB-ADM-001–014 sesuai addendum dengan preview tidak tersimpan, izin/scope, ETag, idempotensi, audit dan outbox. Uji publish/unpublish oleh akun sintetis yang sah serta penolakan akun tanpa izin. Jangan mengubah akun usaha nyata.
5. **Lengkapi kebijakan publik — belum diterima.** Hubungkan daftar harga publik dan ketersediaan canonical, asset publik accepted/clean, logo resmi, peta serta promo. Jika kontrak teknis memerlukan perubahan di luar yang disepakati, siapkan usulan dan keputusan sebelum diterapkan.
6. **Sales/kasir serta Finance — sebagian tertahan kontrak/konfigurasi.** Lengkapi kontrak teknis yang dicatat pada [keputusan lanjutan](keputusan-lanjutan.md), lalu bangun transaksi sintetis dari draft sampai posting, pembatalan/reversal, pembayaran, piutang/utang dan kas. Draft atau modul independen dapat dibangun tanpa menebak kebijakan usaha.
7. **Delivery, retur dan laporan — belum dimulai.** Hubungkan ke stok/Finance yang telah diterima, uji perubahan parsial, kegagalan, duplikasi permintaan, scope dan total ledger dari browser nyata.
8. **Pemulihan dan demonstrasi lintas modul — belum diterima.** Simulasikan backup/restore setelah rangkaian transaksi, lalu demonstrasikan skenario utuh dari awal sampai laporan. Catat semua klausa yang belum teruji sebelum menyatakan versi lokal selesai.

Hosting, domain, tunnel, publikasi GitHub, perluasan akses permanen dan mengaktifkan AI Factory tetap di luar tahap lokal ini. Akses jaringan lokal hanya rencana sampai ada persetujuan spesifik atas perubahan konfigurasi.
