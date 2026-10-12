# Checkpoint berhenti — 11 Oktober 2026

Status: **berhenti atas instruksi terbaru Bos; jangan lanjut sebelum Bos meminta kembali**. Instruksi berhenti diterima ketika pengulangan uji yang sudah dimulai sedang berjalan. Tidak memulai batch/modul/tes baru setelah instruksi. Run tersebut selesai secara normal dan membersihkan sumber daya sendiri.

Workspace sebenarnya: `D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation`. Branch `feat/pricing-foundation`; HEAD `a65f74356aa2b2abc66d54c45f5b94789ba8907e`. Perubahan tersimpan sebagai WIP pada disk; tidak dilakukan commit, push GitHub, merge, hosting, domain, deploy, tunnel, pengubahan firewall/jaringan atau pengaktifan relay. UAT, akun/izin bisnis nyata dan backup yang dipertahankan tidak diubah.

## Hasil terakhir yang telah selesai

- Bukti terbaru: `.local/local-review/2026-10-11T15-15-38-526Z-a206892e9a/evidence.json` **PASS: 75 lulus, 0 gagal, 0 dilewati**.
- Katalog anonim diuji dengan API/PostgreSQL sungguhan dan browser pada 360/820/1280 piksel. Publikasi produk/SKU dan cabang (PUB-ADM-005..014) diuji dari browser admin pada 1280 piksel, melalui login dan proxy API nyata tanpa interception respons API.
- Negatif meliputi izin/company/branch scope, DENY, master nonaktif, slug historis/bentrok, jadwal/calendar/peta tidak sah, versi lama, retry dan idempotency konflik, dua perintah bersamaan, serta rollback ketika outbox gagal. Preview tertunda tidak diterima setelah isian berubah; browser juga menunjukkan konflik versi cabang lalu memuat ulang dengan benar.
- Preview dan publikasi tidak membuat ledger stok, reservasi atau pelanggan. Penarikan SKU terakhir/produk/cabang segera memengaruhi pembacaan anonim. Audit/outbox/idempotency berada dalam transaksi perubahan.
- Tiga database sintetis dipulihkan ke target baru: **77 tabel cocok, 30 migration terverifikasi**, termasuk kebutuhan extension. Sumber pemulihan tetap sama; sumber kode tidak berubah selama run.
- Container dan volume uji milik run telah dibersihkan. Pemeriksaan CIM/container setelah run tidak menemukan proses uji proyek atau container `local-review-disposable` aktif. Helper browser menunggu proses API/web miliknya berhenti sebelum tes selesai. Proses UAT/proses lain tidak dihentikan.
- Build API, operations-web dan public-web lulus. Lint terarah serta OpenAPI lint lulus; klien TypeScript telah dibangkitkan ulang. **49** pemeriksaan kontrak/migrasi lulus pada tahap cabang. **11** pemeriksaan isolasi sebelumnya tetap berlaku. Bukti **340** regresi native terdahulu hanya berlaku pada cakupan/source saat diuji; angka tersebut tidak dijumlahkan sebagai persentase kelengkapan versi.
- Run gagal dipertahankan: 14.41, 14.43 dan 15.11. Yang terakhir gagal karena selector alert berbenturan dengan pengumuman Next dan dua kasus uji bersarang; perbaikannya tercakup run PASS terakhir.

## Perubahan yang tersimpan

Migration 000029 visibility opt-in dan 000030 katalog permission publikasi; tidak memberikan peran/izin bisnis. Modul `apps/api/src/modules/public-catalog/` kini memuat pembacaan anonim, publikasi produk/SKU dan cabang, serta proyeksi whitelist bersama. Kontrak `public-catalog.yaml`, `publication-products.yaml`, `publication-branches.yaml` terhubung ke OpenAPI root dan generated client. UI admin berada di `/admin/publication/products` dan `/admin/publication/branches`. Fixture/native/browser tests, runner `--publication`, galeri mandiri dan runbook lokal disimpan. Logo resmi disalin tanpa perubahan; tema publik navy/merah. Pekerjaan Pricing/customer sebelumnya dipertahankan.

## Yang belum selesai atau belum diuji

Seluruh versi lokal **belum selesai**. Admin pengaturan situs PUB-ADM-001..004, lampiran/gambar canonical accepted/clean, SHOW_PRICE, promo/analytics/sitemap lengkap, penyiapan bisnis, penjualan/kasir, pembayaran/piutang/utang/kas, delivery/retur, laporan akhir serta cakupan migrasi/cutover penuh masih memerlukan implementasi/penerimaan sesuai inventaris. API cabang mendukung jadwal dan pengecualian; perubahan libur/rentang khusus melalui editor serta admin pada ponsel/tablet belum diuji dari browser. Pemulihan mesin penuh dan waktu pemulihan usaha belum diuji.

Kontrak teknis yang sudah diturunkan dari PRD/addendum/K-PRC-02 dapat diselesaikan ketika pekerjaan dibuka kembali; tidak membutuhkan izin ulang semata untuk engineering. Nominal limit bisnis belum diberikan, sehingga batas aman nol tetap berlaku dan pembuat tidak dapat menyetujui sendiri. Pajak, pembayaran, rekening, saldo awal dan tanggal cutover nyata belum ditetapkan. Demo penyiapan yang diminta owner belum dibuat; saat dilanjutkan harus memakai nilai fiktif berlabel Data contoh/Simulasi tanpa posting nyata.

Kontak/alamat/jam demo mengikuti keputusan owner hanya pada fixture: WhatsApp 0856-4210-5222 (6285642105222), alamat Kalioso/Glonggong/Nogosari/Boyolali/Jawa Tengah 57378, setiap hari 08.00–16.00 WIB, harga Hubungi toko dan stok Konfirmasi ke toko. Tautan Maps persis `https://maps.app.goo.gl/z5AEZZBR24Wjz6nh9?g_st=ac`; tujuan pin/alamat belum dicocokkan independen karena browser peninjauan tidak tersedia. Tidak mengirim pesan atau menghubungi toko.

## Kuota dan kredit

Pembacaan resmi pada **15.16.21 UTC**: jendela mingguan Codex terpakai 14%, tersisa **86%**; jendela lain tidak tersedia. Saldo kredit tambahan yang dilaporkan tool: **0**. Biaya kredit per bagian tidak tersedia; perubahan persentase akun bukan biaya suatu bagian. Tidak membeli kredit atau mereset kuota.

## Cara meninjau tampilan setelah laptop hidup lagi

Tidak perlu server untuk galeri. Tekan **Windows+E**, tempel folder:

`D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation\.local`

Lalu klik dua kali **review-klien-mandiri.html**. Ini satu berkas berisi 18 gambar publik pada tiga ukuran, tanpa script/iframe atau referensi gambar internet. Berkas asli dan bukti tetap di `.local\local-review\2026-10-11T15-15-38-526Z-a206892e9a\review-klien-mandiri.html`. Galeri dapat ditinjau di laptop atau lewat berbagi layar; tidak ada akses eksternal dibuka atau file dibagikan otomatis. Gambar tidak menjalankan tombol transaksi/pencarian.

Jika Bos meminta **melanjutkan dan menjalankan ulang demo teruji**, gunakan PowerShell setelah Docker Desktop berjalan; ini belum dijalankan lagi saat berhenti:

```powershell
Set-Location -LiteralPath 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
$env:LOCAL_REVIEW_DOCKER = 'C:\Users\LENOVO\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe'
pnpm.cmd --filter @tbpsr/api build
pnpm.cmd --filter @tbpsr/operations-web build
pnpm.cmd --filter @tbpsr/public-web build
node tools/local-review/verify-local.mjs --publication
node tools/local-review/make-gallery.mjs --standalone
```

Runner hanya membuat database sendiri pada loopback, menjalankan demo browser otomatis, menyimpan bukti lalu menutup server/container miliknya. Perintah terakhir menampilkan lokasi galeri terbaru. Untuk sekadar meninjau tampilan, cukup membuka HTML yang sudah tersedia; jangan menjalankan migrasi/restore ke UAT atau menyalin akun/data bisnis.

Pekerjaan telah berhenti dan sumber daya uji sudah ditutup. **Dari sisi tugas ini aman mematikan laptop melalui Shut down biasa.** Lanjutkan hanya setelah permintaan baru Bos.
