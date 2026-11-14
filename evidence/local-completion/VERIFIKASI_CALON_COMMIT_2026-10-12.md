# Verifikasi calon commit milestone lokal

Proyek TB Putra SR; cabang `feat/pricing-foundation`; base `a65f74356aa2b2abc66d54c45f5b94789ba8907e`. Owner mengizinkan commit/push cabang kerja privat setelah pemeriksaan relevan hijau, lalu verifikasi remote dan CI sebelum modul berikutnya. Tidak mengizinkan merge main, force push, hosting/deploy, mutasi UAT, token baru, atau perluasan akses permanen.

## Cakupan yang dikirim

Fondasi Pricing 1B.1..1B.4: daftar harga/versi, maker-checker, penggantian versi, kontrak pelanggan, resolver internal dan evaluasi manual yang tetap menolak pemakaian Sales tanpa binding/konfigurasi yang sah. Publikasi teks/visibilitas produk, SKU dan cabang PUB-ADM-005..014; PUB-API-001..005 dengan whitelist, tenant hostname tepercaya, opt-in canonical dan respons no-store. Migration 000026..000030, OpenAPI/client, UI, fixture/test sintetis, runner terisolasi, logo asli tanpa perubahan dan panduan review lokal.

PUB-ADM-005..014 belum dianggap penerimaan lengkap atas gambar. Admin pengaturan situs, gambar canonical accepted/clean, SHOW_PRICE, promo/analytics/sitemap lengkap, penyiapan keuangan dan Sales/pembayaran/kas/delivery/retur/laporan lanjutan belum selesai. Batas usaha, pajak, rekening, saldo awal dan cutover nyata tetap belum ditetapkan; tidak diberi nilai buatan atau diaktifkan pada UAT.

## Hasil pemeriksaan

| Pemeriksaan | Hasil dan bukti |
|---|---|
| Build seluruh paket | PASS; `.local/push-build-2026-10-12.json` dan log |
| Lint dan typecheck seluruh paket | PASS; 24 task masing-masing; typecheck JSON/log tersimpan, lint tercatat pada hasil tool sesi pagi |
| OpenAPI dan generated client | PASS; lint kontrak dan hasil generate sementara cocok dengan source generated |
| Format canonical LF | PASS atas 468 berkas; `.local/push-canonical-format-2026-10-12.json`; deklarasi generated/JSON lokal yang ditahan bukan calon payload |
| Audit produksi | Nol advisori; `.local/push-audit-2026-10-12.json` |
| Coverage lengkap | PASS: 952 lulus, 0 gagal, 449 opt-in skip; `.local/push-coverage-osfix-results.json` dan `.local/coverage-osfix/` |
| Browser seluruh suite | PASS: 118/118, satu worker, production build, tanpa kompilasi dev bersamaan; `.local/push-e2e-prod3/results.json` dan report |
| Native existing | Run pagi 336 lulus/4 timeout; kelompok pembelian diulang sendiri PASS 45/45 dengan batas 5 detik, termasuk semua kasus gagal. Kode runtime sama; source mismatch awal hanya dua deklarasi generated Next yang kini dikecualikan. Tidak menyembunyikan run gagal |
| Publikasi nyata browser/API/PG | Bukti 11 Oktober PASS 75/75 tetap berlaku pada source aplikasi yang sama: 62 native/publication dan 13 policy; `.local/local-review/2026-10-11T15-15-38-526Z-a206892e9a/evidence.json` |
| Pemulihan | Tiga database sintetis: 77 tabel/fingerprint cocok, 30 migrasi, sumber tetap; `.local/local-review/2026-10-12T02-01-35-788Z-b11cf1e180/evidence.json`; container/volume dibersihkan |
| Pengaman isolasi dan kontrak CI | 13 dan 4 lulus; pemeriksaan akhir source tambahan dicatat sebelum staging |

Angka di atas bukan persentase kelengkapan versi dan tidak dijumlahkan tanpa menghapus kasus berulang. E2E suite 118 memakai interception API untuk UI; alur publikasi native terpisah menggunakan API/database sungguhan tanpa interception. Coverage unit/integration: lines 75,80%, statements 73,99%, functions 73,92%, branches 68,03%; browser/native terpisah tidak menjadi angka line coverage ini.

## Penjelasan 449 skip

- 402 kasus menjalankan PostgreSQL/publication dengan opt-in environment yang sengaja tidak diberikan pada campaign coverage; terbukti pada campaign native terpisah.
- Empat concurrency customer-children tidak didukung harness embedded. Keempat judulnya cocok dengan kasus PASS pada native PostgreSQL, bukan pemeriksaan yang hilang.
- **43 belum diulang pada gate milestone ini:** native customer-reviewer authority 34, inventory configuration CLI dua, receipt-policy CLI dua, runtime UAT CLI/HTTP empat, Pub/Sub emulator satu. Source jalur tersebut tidak berubah. Konteks UAT/emulator bukan bagian campaign coverage dan tidak diarahkan ke UAT yang dipertahankan. Pengujian ini perlu dipertimbangkan lagi pada penerimaan keseluruhan/runtime/cutover; jangan menyebut seluruh versi full green.

Peta skip rinci tersimpan di `.local/push-skip-map-2026-10-12.json`. Bug lingkungan awal bukan kegagalan aplikasi: sandbox Windows menolak `os.userInfo()` pada loader `tsx`; diagnostik identik di luar sandbox lulus. Automatic approval review mengizinkan pengulangan lokal di luar sandbox dengan environment bersih. Tidak ada penolakan keamanan yang dibypass, assertion/batas waktu diturunkan, atau pengaturan sistem diubah. Bukti FAIL dipertahankan.

## Payload dan CI

Calon payload diperiksa kembali untuk rahasia, file runtime/database/backup dan perubahan penulis lain. `.local`, dump, screenshot/galeri, trace, generated Next declarations serta JSON inventaris/checksum/verifikasi lokal tidak dikirim. Logo frontend harus cocok byte dengan asset asli. Perubahan sah lain tetap berada di disk dan tidak di-reset/stash/restore.

Workflow `local-milestone.yml` hanya untuk cabang kerja ini; menggunakan tahap existing CI, data ephemeral, `contents: read`, checkout tanpa kredensial tersimpan, concurrency repository yang sama dan satu worker pada native/browser. Nama berbeda dari workflow yang diawasi Telegram existing, sehingga tugas ini tidak mengaktifkan relay. Workflow lama/main tetap. Tidak membuat PR atau menjalankan deployment.

Kuota sebelum campaign besar terakhir: 85% tersisa; kredit tambahan 0. Biaya per bagian tidak tersedia. SHA hasil commit, remote dan CI diperiksa setelah payload lolos; hasil remote dicatat terpisah karena SHA belum ada saat dokumen ini ditulis.
