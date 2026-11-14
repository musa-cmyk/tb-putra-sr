# Review pilihan pelunasan pesanan lokal - LOCAL025 bagian 3

Buka `.local/REVIEW_PILIHAN_PELUNASAN_2026-10-15.html` pada browser komputer pengguna atau saat berbagi layar. Semua angka, pelanggan dan akun pada bukti adalah sintetis. Galeri tidak membuka akses jaringan dan tidak membutuhkan akun klien atau hosting.

Urutan demo interaktif pada lingkungan sintetis yang telah disiapkan pengembang:

1. Login kasir contoh, pilih konteks cabang/gudang/counter, lalu buat dan simpan draf pickup dari kasir. Draf yang belum memilih cara pelunasan tetap boleh disimpan; belum boleh dikonfirmasi.
2. Buka `/sales/confirm`, isi UUID order, lalu **Muat order**.
3. Pilih **Cara pelunasan pesanan**, lalu **Hitung ulang draf dan simpan pilihan**. Memilih dropdown saja belum mengubah pilihan tersimpan. Tombol menghitung ulang draf sesuai harga standar pada waktu draf; tinjau total hasilnya.
4. Pilihan **Kredit** dapat tercatat sebagai rencana, tetapi konfirmasinya masih tertutup sampai profil pelanggan, sumber piutang dan aturan kredit lengkap. Ini tidak membuat piutang atau menganggap exposure nol.
5. Untuk jalur pickup yang diuji, simpan **Tunai**. Pilihan ini belum menerima uang. Jika harga manual diperlukan, buka **Harga draf**, ajukan dan terapkan pada versi terbaru; bawah minimum tetap membutuhkan checker independen.
6. Kembali ke `/sales/confirm`, muat ulang order, tinjau cara pelunasan, total dan versi, lalu konfirmasi. Status CONFIRMED dibaca dari database; payment status tetap NOT_STARTED dan barang belum dikeluarkan.

Menyimpan perubahan pilihan setelah penerapan harga manual membuat versi baru dan menghitung ulang draf. Pengajuan/penerapan lama tetap menjadi histori; tidak otomatis dipakai sebagai izin pada versi baru. Lakukan proses harga manual lagi bila diperlukan. Pesanan CONFIRMED tidak menyediakan perubahan pilihan melalui halaman ini.

Jangan menggunakan data/akun usaha atau database UAT. Layanan kampanye berhenti sesudah pengujian. Galeri langsung dapat ditinjau; demo interaktif memerlukan lingkungan sintetis baru oleh pengembang. Password acak tidak dibagikan otomatis. Rencana LAN memerlukan persetujuan terpisah jika mengubah konfigurasi; tidak ada tunnel, firewall, hosting atau domain yang dibuka.

Perintah pengembang, dari root checkout dan dijalankan satu per satu:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-settlement-intent.mjs native
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-settlement-intent.mjs http
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-settlement-intent.mjs browser
```

`http-delta` mengulang hanya tiga kasus baru bila regresi existing masih valid. Jangan mengulang scan PNG atau kampanye berat yang tidak terpengaruh. Runner memeriksa marker, label, loopback, nama DB, hash source dan kapasitas; hanya database sintetis baru yang mendapat migration 000042. Volume/log/berkas dipertahankan setelah berhenti.

Lihat `evidence/local-completion/LOCAL025_BAGIAN_3_2026-10-15.md` dan manifest untuk batas penerimaan. Reservasi delivery ON_CONFIRM sudah disetujui owner tetapi belum diimplementasikan bagian ini. Nilai expiry wajib belum dipilih; kredit/uang/POST/invoice/backup menyeluruh belum diterima. Progres tetap 53%.
