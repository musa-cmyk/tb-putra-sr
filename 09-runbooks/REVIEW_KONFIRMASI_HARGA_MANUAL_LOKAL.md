# Review konfirmasi harga manual lokal - LOCAL025 bagian 2

Semua angka dan identitas pada tahap ini adalah data sintetis. Buka `.local/REVIEW_KONFIRMASI_MANUAL_2026-10-15.html` pada browser komputer pengguna, atau tampilkan galeri saat berbagi layar. Galeri memuat tangkapan layar aplikasi Operations yang benar-benar tersambung ke API dan PostgreSQL terpisah. Tidak membutuhkan hosting, akun klien baru, tunnel, atau pengaturan jaringan.

Urutan demo pada lingkungan sintetis yang disiapkan pengembang:

1. Login kasir contoh dan pilih cabang, gudang, serta counter.
2. Simpan draf pickup walk-in melalui kasir. Catat UUID draf untuk halaman review ini.
3. Buka **Harga draf**, pilih draf, isi harga dan alasan beserta catatan wajib, lalu **Periksa dan simpan proposal**.
4. Jika tidak memerlukan persetujuan, klik **Terapkan ke draf**. Harga di bawah minimum harus melalui checker independen sesuai policy sintetis; izin kasir tidak menggantikannya.
5. Dalam sesi kasir yang sama, buka `/sales/confirm`, isi UUID, klik **Muat order**, tinjau total, kemudian **Konfirmasi order contoh**. Server memeriksa ulang sumber harga, diskon, alasan, bukti dan izin terbaru.
6. Muat kembali order untuk melihat status **CONFIRMED** yang tersimpan. Status ini belum membuat invoice, menerima uang, mencatat piutang, atau mengeluarkan stok.

Jangan memakai akun/data usaha atau mengubah UAT untuk mengikuti panduan ini. Layanan uji otomatis berhenti setelah kampanye, sehingga galeri adalah cara review yang langsung tersedia. Demo interaktif memerlukan penyiapan ulang lingkungan sintetis oleh pengembang; password acak tidak ditulis ke panduan atau dibagikan otomatis. Akses LAN hanya boleh direncanakan terpisah apabila membutuhkan perubahan konfigurasi jaringan.

Perintah pengujian pengembang dari root checkout, memakai Node/dependency yang sudah terpasang. Jalankan satu per satu; tidak perlu mengulang bukti yang masih valid tanpa perubahan terkait:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm-manual.mjs native
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm-manual.mjs http
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-sales-confirm-recovery.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm-manual.mjs recovery
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm-file.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-confirm-manual.mjs browser
```

Runner membuat database/container baru dengan label, marker, nama DB dan port loopback yang diperiksa. Volume, berkas dan bukti dipertahankan setelah container dihentikan. Tidak ada instalasi baru atau migrasi UAT. Fase file memakai volume definisi antivirus existing; guard scanner 6 GiB tetap berlaku. Guard browser memakai kebutuhan tambahan per fase ditambah cadangan 1 GiB.

Lihat laporan `evidence/local-completion/LOCAL025_BAGIAN_2_2026-10-15.md` untuk SHA, manifest, hasil dan kegagalan tes yang dipertahankan. Persetujuan timing reservasi delivery serta intent tunai/kredit sudah dicatat pada `00-governance/LOCAL025_RESERVATION_INTENT_OWNER_DECISION_2026-10-15.md`; bagian ini belum mengimplementasikannya. LOCAL025 dan seluruh toko belum diterima penuh; progres tetap 53%.
