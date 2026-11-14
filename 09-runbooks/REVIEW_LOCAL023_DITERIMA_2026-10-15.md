# Review LOCAL023 — harga manual dan diskon lokal

Gunakan matriks `evidence/local-completion/LOCAL023_ACCEPTANCE_2026-10-15.md` untuk batas penerimaan terbaru. Panduan ATT sebelumnya tetap menjadi bukti tahap historis. LOCAL023 menilai perubahan harga/diskon pada aggregate Sales tersimpan, bukan konfirmasi, invoice atau transaksi final.

Untuk klien, buka galeri yang sudah tersedia pada komputer pengguna:

- `.local/REVIEW_HARGA_MANUAL_GABUNGAN_2026-10-15.html`: harga dan diskon draf.
- `.local/REVIEW_UI_BATAS_POTONGAN_2026-10-15.html`: konfigurasi batas sintetis dengan hak terpisah.
- `.local/REVIEW_LAMPIRAN_HARGA_DEMO_2026-10-15.html`: unggah, antrean, bukti accepted dan unduhan yang pulih.

Tampilkan melalui berbagi layar bila diperlukan. Semua gambar memakai data sintetis. Tidak ada akun atau sesi demo permanen, hosting, tunnel atau akses LAN baru. Galeri tidak menyalakan layanan dan tidak menjalankan transaksi. Confirm, POST, kas/kredit/stok dan akun usaha tetap mengikuti paket/izin masing-masing.

## Mengulang hanya jika diperlukan

Dari root checkout, gunakan Node/dependency/image existing. Kampanye berat dijalankan bergantian. Bukti valid cukup dibaca; jangan mengulang untuk menaikkan angka tes.

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-file-crash.mjs
```

Perintah ini membuat fixture/database baru, menyiapkan PNG aman, menutup proses fixture, lalu menjalankan worker dan pemantau. Worker dikompilasi dengan esbuild terpasang agar compiler tidak memakai RAM ketika scan. Tidak ada instalasi atau pull. PostgreSQL milik kampanye dapat di-restart setelah fixture; label/image/volume/loopback diverifikasi kembali. Anggaran fase dan guard ClamAV existing tetap berlaku.

Harness sengaja menghentikan hanya child Node miliknya ketika SCANNING. Ia membuktikan lock masih dipegang saat worker hidup, recovery ditolak ketika scanner masih aktif, kemudian menghentikan hanya scanner yang cocok label/image/mount berkas run tersebut. Recovery berpindah ke FAILED tanpa menghapus bytes, idempotent, lalu antrean baru dipindai sampai CLEAN. Assertion berikutnya memeriksa hash/snapshot, otoritas, fencing worker lama dan rollback audit. Injection generasi/audit diberi label simulasi; penghentian proses dan scan PNG memakai runtime nyata.

Jika percobaan berhenti sebelum crash pada intake QUEUED, `verify-sales-file-crash.mjs --resume=<run>` dapat memakai checkpoint milik harness yang sudah berhenti. Ia tidak menerima database eksternal. Marker, volume, image dan loopback diverifikasi sebelum start; password koneksi PostgreSQL sintetis dirotasi acak tanpa membaca password lama. Log/proof percobaan lama diarsipkan. Bila crash sudah PASS tetapi assertion belum, hanya assertion dilanjutkan. Bila keduanya PASS, perintah menolak pengulangan.

Jangan memakai launcher crash ini sebagai alat penghentian proses umum. Recovery aplikasi adalah method internal `recoverInterrupted`, tanpa endpoint publik atau daemon. Worker yang hidup/scan aktif, Docker yang tidak dapat diverifikasi, scope/sesi/izin yang tidak sah, dan CLEAN ditolak. Gangguan mesin/database lain dan pemulihan seluruh toko tetap dinilai pada LOCAL041.

## Arti bukti scanner negatif

Istilah lama “malware PNG nyata” dikoreksi. Bukti yang dipakai adalah log fixture antivirus standar EICAR existing di tmpfs Linux tanggal 13 Oktober, dicocokkan dengan log container dan image pinned. Bukti itu dipakai kembali; tidak ada fixture baru, unduhan, malware nyata, atau file uji berbahaya di Windows. Scan PNG bersih terbaru, receipt, hash/MIME/size, penolakan ownership dan kegagalan adapter dibuktikan pada kampanye masing-masing. Jangan menyebut log historis itu pengujian PNG berbahaya hari ini.

Semua database, objek, cadangan, log dan volume dipertahankan. Layanan milik kampanye dihentikan setelah tes. Tidak ada perubahan UAT/data/grant bisnis, push, merge atau deploy.
