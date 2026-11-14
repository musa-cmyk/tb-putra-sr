# Review lokal harga dan diskon draf

Untuk meninjau tampilan, buka `.local/REVIEW_HARGA_MANUAL_GABUNGAN_2026-10-15.html` dari checkout `pricing-foundation`. Galeri memakai tangkapan browser aplikasi sebenarnya dengan data sintetis. Galeri dapat ditampilkan melalui berbagi layar pada komputer pengguna. Tidak memerlukan hosting, domain, akun klien, tunnel atau perubahan firewall.

Urutan penjelasan kepada klien:

1. Buka gambar usulan harga: nomor draf dipilih dari dokumen tersimpan; jumlah barang berasal dari server. Isi harga, diskon nominal, alasan dan catatan. Diskon seluruh draf dialokasikan proporsional oleh server.
2. Periksa ringkasan. Harga yang masih memenuhi aturan dapat diterapkan ke draf. Harga setelah diskon di bawah minimum harus diajukan dan diperiksa orang lain yang mempunyai izin khusus.
3. Tunjukkan tampilan ponsel setelah harga disimpan dan halaman dimuat ulang.
4. Tunjukkan penolakan ketika draf berubah serta ketika izin dicabut. Hak pada layar tidak menggantikan pemeriksaan di server.

Data, nominal, pajak contoh dan akun pada pengujian hanya fixture sintetis. Ini belum penjualan final dan tidak mengubah stok, reservasi, pembayaran atau data usaha/UAT. Alasan yang mensyaratkan lampiran tetap diblokir jika bukti berkas terverifikasi belum tersedia.

## Mengulang verifikasi di komputer pengembang

Gunakan terminal PowerShell pada root checkout. Node, dependency dan image PostgreSQL yang sudah terpasang dipakai langsung. Jangan menjalankan instalasi/pull otomatis, jangan mengganti target dengan database UAT, dan jalankan kampanye berat satu per satu.

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-browser.mjs
```

Runner menyalakan database sintetis baru, API serta Next hanya pada loopback, melakukan login akun fixture, menjalankan Chromium, lalu menghentikan layanan yang dimilikinya. Port berubah setiap kali; tidak ada akun/tautan masuk permanen untuk dibagikan. Salinan web berada di `.local/pos-operations-build/` sehingga berkas generated/WIP checkout tidak ditimpa. Bukti, tangkapan layar, database dan volume sintetis dipertahankan dalam `.local/local024-native/<run>/`; jangan menghapusnya saat review.

Perintah pengujian terarah yang tersedia:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-combined-limit.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-price.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-http.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-browser.mjs --approval-only
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-browser.mjs --negative-only
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-recovery.mjs
```

Pemulihan hanya memulihkan dump ke database sintetis baru dan me-restart container pengujian yang ownership-nya cocok. Jangan memulihkan dump ini ke database aktif. Hasil pengujian yang masih valid cukup dibaca ulang; tidak perlu mengulang semua kampanye saat hanya menjelaskan tampilan kepada klien.

Untuk review interaktif bersama klien, operator perlu menyiapkan sesi pendamping pada lingkungan sintetis terpisah. Galeri di atas sudah tersedia sekarang. Akses komputer lain melalui jaringan lokal masih berupa opsi rencana yang memerlukan izin bila mengubah konfigurasi; jangan membuka bind non-loopback atau aturan jaringan secara otomatis.

Paket ini belum menutup seluruh LOCAL023/LOCAL025. UI pengelolaan konfigurasi, pipeline berkas nyata, penjualan final dan penerimaan lintas modul tetap dicatat terpisah. Progres keseluruhan tetap 52,25% sampai paket lengkap diterima.
