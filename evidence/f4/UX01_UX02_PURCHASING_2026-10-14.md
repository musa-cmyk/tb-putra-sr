# UX-01/UX-02 Purchasing: hasil verifikasi lokal

Basis verifikasi: `36d0ec52b4e3e4271bae640f97d801795b838a27`, branch `feat/pricing-foundation`. Tanggal 14 Oktober 2026. Cakupan mengikuti issue UX-01 (#6) dan UX-02 (#7); status issue tidak diubah oleh laporan ini.

## Masalah dan perubahan

Pemilih produk, SKU dan pemasok sebelumnya hanya membaca halaman pertama sebanyak 100 item. Pemilih kini memakai pencarian eksplisit dan cursor API existing, satu halaman maksimal 100 item per tindakan. Pilihan tersimpan dapat dipertahankan sebagai satu opsi tambahan; hasil lama tidak mengganti pencarian/scope sekarang. Loading, hasil kosong, error, permission dan konteks perusahaan ditangani sesuai kontrak existing. Nilai pemasok kosong tetap string dan label/select memiliki hubungan yang tepat.

Detail PO/GR sebelumnya menampilkan pesan menunggu ketika approval sudah EXPIRED/CANCELLED. Detail kini menjelaskan persetujuan kedaluwarsa/dibatalkan dan dokumen belum diaktifkan. Predicate command, otorisasi server, state transition, posting/ledger, payload bisnis, barcode/unit frozen, API dan schema tidak diubah.

## Bukti pengujian

| Pemeriksaan | Hasil dan batas |
| --- | --- |
| Reproduksi UX-01 sebelum perbaikan | Tiga kasus item ke-101 gagal sesuai bug yang dicari; setup import yang sempat gagal tidak dihitung sebagai reproduksi |
| Unit lookup terbaru | 14 PASS, termasuk tiga pemilih item ke-101/nama kontrol, search/cursor, pilihan tersimpan, response lama, scope/company, permission/error, locked PO, unit reset dan response oversized |
| Regresi status/scanner | 12 kasus PASS dipakai ulang dari run gabungan valid. Empat kasus baru UX-02 mencakup PO/GR × EXPIRED/CANCELLED. Run lookup berulang tidak dijumlah ganda |
| TypeScript, lint, format dan build Operations | PASS. Build memakai salinan terisolasi; lima source/tes cocok SHA-256 dengan source final |
| Browser/API/PostgreSQL nyata | 21 pemeriksaan PASS pada database sintetis PostgreSQL 17.9/33 migrasi. Build, fixture dan migrasi valid dipakai ulang |
| Paginasi/search/keyboard | Posisi ke-101 dapat dipilih pada tiga pemilih, SKU/unit efektif benar, pilihan bertahan saat hasil kosong, Enter tidak mengirim draft, respons nyata yang terlambat tidak mengganti hasil kini |
| Akses dan state negatif | Wrong-company ditolak HTTP 403; DENY fresh menyembunyikan pilihan lama. Empat detail terminal memiliki pesan tepat dan tidak menawarkan aktivasi; dua posting GR terminal ditolak HTTP 409 |
| Data tersimpan dan rekonsiliasi | Draft sintetis disimpan melalui browser; pemasok/SKU/revisi satuan cocok pada API dan PostgreSQL. Fingerprint 13 tabel tetap sama setelah pembacaan dan command ditolak; simpan draft hanya mengubah PO/baris, tanpa perubahan stok/ledger |
| Axe/layout | 11 pemeriksaan/gambar: lookup pada 360/820/1280, empat detail terminal pada 360/1280; nol pelanggaran Axe dan tanpa overflow viewport. Dua gambar representatif ditinjau visual |

Run lokal final: `browser-only-2026-10-14T00-50-03-625Z`, dalam grup `2026-10-13T23-02-06-798Z-ux`. Bukti mentah, hash, fingerprint, galeri dan log tersimpan lokal; tidak termasuk publikasi akun, cookie, credential, dump atau database. Galeri mandiri `.local/review-purchasing-ux-mandiri.html` berisi 11 PNG sintetis untuk review operator tanpa server/akun/internet. Lihat [panduan review](../../09-runbooks/LOCAL_CLIENT_REVIEW.md).

## Lingkungan, integritas dan batas penerimaan

Pengujian Purchasing tidak menjalankan scanner. Anggaran fase helper lokal dipisahkan dari guard impor/ClamAV: Available awal 5 GiB, setelah Docker 3 GiB, sebelum browser 2 GiB, reserve berjalan 1 GiB; pengukuran Available/Committed berkala. Ini profil awal pengujian, bukan batas universal. Guard impor serta OS/Docker tetap utuh.

Minimum Available yang diamati pada 11 sampel berkala sekitar 5,55 GiB; minimum pembacaan setelah tahap sekitar 5,54 GiB. Maksimum committed teramati 11,17 GiB dari limit 31,42 GiB. Sampel tidak membuktikan puncak instan atau RSS setiap proses; suhu/RPM tidak tersedia. Tidak ada OOM atau stop karena tekanan memori pada run sukses ini.

Seluruh layanan tes ditutup; volume/bukti dipertahankan. Hash/grant fixture sintetis dipulihkan. Lima WIP lama tetap utuh. Tidak memakai UAT/data/akun/grant bisnis nyata atau mengubah jaringan. Publikasi source/tes/dokumentasi UX-01/UX-02 dan CI cabang kerja diberi izin terpisah oleh owner; hasil CI harus dinilai pada SHA yang dikirim, bukan diasumsikan dari hasil lokal.

**Belum diuji dalam sesi ini:** worker expiry/cancel lifecycle (state terminal memakai fixture valid), review klien dan teknologi bantu/manual keyboard menyeluruh, injeksi tekanan/OOM serta CI source final pada saat laporan lokal ditulis. CI dan review klien merupakan bukti terpisah. Tidak menerima keseluruhan modul Purchasing atau modul toko lain hanya karena dua perbaikan UX ini lulus.

Rubrik `LOCAL-DENOMINATOR-v1` tetap 100 poin/42 paket: 43,5 poin paket selesai diuji + 5,75 kredit parsial = **49,25%** estimasi. Dua perbaikan UX menguatkan bukti paket existing; tidak menambah paket baru atau mengubah kredit modul yang belum diterima. Tidak merge, deploy, menutup issue atau mulai runtime laporan stok pada tahap ini.
