# Review demo laporan stok CSV lokal

Cakupan: [addendum owner](../00-governance/STOCK_DEMO_REPORT_ADDENDUM_v1.0.md). [Hasil dan batas](../evidence/local-completion/LAPORAN_STOK_CSV_DEMO_2026-10-14.md).

Buka `.local\review-stock-csv-mandiri.html` dari File Explorer pada checkout `pricing-foundation`. Galeri memuat tiga gambar sintetis 360/820/1280 dan preview CSV; klik **Perbesar**. Tanpa server, akun atau internet. Pengguna dapat berbagi layar manual. Galeri menunjukkan snapshot demo pada waktunya, bukan saldo usaha terkini. Review klien belum dilakukan.

Runtime stok default unavailable. Pengujian Windows ini menggunakan dependency/Docker/Chromium existing, satu tahap berat bergantian, loopback dan target disposable yang diverifikasi. Jangan tes ulang hanya untuk melihat galeri. Untuk source yang berubah:

```powershell
node node_modules/vitest/vitest.mjs run apps/api/test/security/stock-report.schema.test.ts apps/api/test/security/stock-scan-negative.test.ts --maxWorkers=1 --no-file-parallelism
node tools/local-review/verify-stock-demo.mjs
```

Runner native membuat target baru dan menjalankan 001..017, menyimpan bukti/volume lalu menutup layanan. Gate browser helper lokal: `node --import tsx .local/stock-browser-continuous.ts`, hanya setelah marker target/build milik sesi terbukti sah. Ia menggunakan salinan build, akun sintetis, monitor RAM/commit/disk, memulihkan hash password fixture, lalu menutup browser/API/web/PG. Bukan launcher usaha siap operasional; jangan mengganti URL/grant/root agar menunjuk UAT atau data usaha.

Pemulihan: `node tools/local-review/verify-stock-recovery.mjs <run_disposable_yang_sah>`. Target database dan namespace file selalu baru, sumber harus berhenti dan ownership/image/volume tepat. Tidak restore sumber/UAT, prune atau purge. Bukti yang sudah lulus: `.local/demo-stock/20261014030639730_bc9cd7/`.

Profil stok: awal Docker/PG 5 GiB Available, native 3 GiB, scanner 5 GiB (limit 4 GiB + reserve 1 GiB), reserve berjalan 1 GiB. Available sudah mengurangi stack aktif; guard impor tetap 6 GiB. Batas disk/growth original dan scanner definition/bytes/provider tetap wajib. Tidak ada update/install otomatis, grant usaha, retensi usaha, jaringan eksternal, commit/push/merge/deploy. Akses jaringan lokal untuk klien tetap rencana dengan persetujuan konfigurasi terpisah.
