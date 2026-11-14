# Pemulihan DRAFT setelah restart PostgreSQL — 15 Oktober 2026

**Selesai diuji untuk irisan lokal sintetis ini: 1 tes end-to-end native, 7 titik pemeriksaan PASS.** Seluruh LOCAL041 dan NFR-06 belum diterima. Progres tetap **52,25%**, rubrik LOCAL-DENOMINATOR-v1 serta denominator 100 poin/42 paket tetap. Acuan nilai tetap [penerimaan LOCAL024](LOCAL024_ACCEPTANCE_2026-10-15.md).

Pekerjaan ini dipilih secara independen dari keputusan harga manual yang masih terbuka. Dasarnya PRD NFR-06 dan operational recovery, PRD-SYS-008/011, serta bagian database MIG-AC-020. Batasnya resource DRAFT LOCAL024 walk-in/pickup pada database sintetis baru. Ini bukan impor/cutover nyata, restart Windows, pemulihan seluruh aplikasi/mesin atau penetapan provider backup/RPO/RTO produksi.

## Alur dan bukti

1. Runner existing membuat satu container PostgreSQL/image lokal yang sudah tersedia, hanya loopback, dengan volume dan label purpose/run unik. Ownership database diperiksa sebelum migration dan fixture. Kasir sintetis tetap hanya Sales read/create/update.
2. Buat DRAFT lalu edit melalui writer canonical; simpan backup custom PostgreSQL ke berkas lokal sintetis dan cocokkan SHA-256 sesudah dibaca kembali.
3. Pastikan target pemulihan belum ada dan berbeda dari sumber. Restore ke database baru; kecualikan TOC DATABASE/PROPERTIES agar sumber/marker sumber tidak disentuh. Periksa marker target dan checksum seluruh 35 migration.
4. Bandingkan jumlah dan SHA-256 isi terurut seluruh **87 tabel** dengan sumber. Tutup semua pool database yang dipakai tes, verifikasi container/image/volume/loopback, lalu restart hanya container milik run ini.
5. Periksa ownership lagi dan temukan port loopback terkini. Docker dapat mengganti port sementara saat restart. Buat koneksi dan instance layanan baru; pastikan `pg_postmaster_start_time()` berbeda, seluruh tabel tetap cocok, dan DRAFT terbaca dengan UUID/nomor/versi/nominal yang sama.
6. Replay create dan update memakai key asli: hasil persis sama dan seluruh tabel tetap cocok. Update dengan versi lama, retry key sama dengan isi berbeda, dan company palsu ditolak; tidak ada sisa write. Buat order baru: nomor berikutnya `DEMO-SAL-000002`, UUID berbeda.
7. Sambungkan kembali sumber melalui port terkini yang sudah terverifikasi. Seluruh 87 tabel sumber tetap cocok dengan baseline, termasuk setelah transaksi baru pada target. Tutup pool dan hentikan container milik runner; pertahankan volume/backup/bukti.

Bukti `.local/local024-native/20261015010301584_53878a/`: `tests.json` (1 passed, 0 failed), `restart-recovery-proof.json` (PASS, 7 checks, 87 tables, 35 migrations, sourceUnchanged/poolsClosed=true), `runner.json` (PASS, stopped=true), `restart-recovery.dump` (hanya data sintetis). Angka restart sampai koneksi terverifikasi pada run ini **8.094 ms**; ini observasi sekali tes, bukan target RTO yang disahkan atau pengukuran keseluruhan restore.

Percobaan awal `.local/local024-native/20261015010131524_c9b6e5/` dipertahankan. Restore/tabel/migration cocok, lalu tes berhenti karena asumsi port sementara tetap: 58629 menjadi 58635. Perbaikannya membaca ulang port hanya dari container yang sama dan tetap terikat 127.0.0.1, bukan mengubah firewall atau menggunakan port tetap. Berkas tes baru itu saja dijalankan ulang sampai lulus; kampanye lama tidak diulang. Lint sempat menemukan dua assertion TypeScript berlebih; keduanya dihapus dan lint terarah lulus.

## Cara menjalankan dan batas penerimaan

Dari root checkout, dengan Node/Docker/image existing dan kapasitas yang lolos guard:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-restart-recovery.mjs
```

Runner tidak menerima URL atau target dari argumen. Ia memverifikasi hash runner canonical terlindungi, membuat salinan sementara dengan pilihan satu berkas tes/marker bukti berbeda, mempertahankan guard kapasitas/loopback/ownership/redaksi/cleanup, lalu menghapus hanya salinan miliknya. Tidak memerlukan pemasangan dependency, image pull, kredensial usaha, hosting, domain atau akses jaringan baru.

| Bagian | Status |
|---|---|
| Restore database sintetis baru lalu restart proses PostgreSQL milik tes | Selesai diuji |
| Isi seluruh tabel/migration, fresh pool/services, replay, negatif, sequence dan sumber tetap utuh | Selesai diuji |
| Encrypted backup/key management, PITR, retensi/jadwal dan RPO/RTO disahkan | Belum dikerjakan/tertahan konfigurasi produksi; bukan bagian rehearsal ini |
| Restart komputer/mesin lain, failover host, file/aset, full aplikasi/browser sesudah restart | Belum teruji pada irisan ini |
| Seluruh LOCAL041, NFR-06 dan MIG-AC-020 untuk semua modul/data impor | Belum diterima |

Perubahan hanya dua berkas tes/runner baru beserta laporan/JSON ini. Tidak mengubah kode aplikasi, kontrak, migration, grant, konfigurasi usaha atau database UAT. Tidak melakukan commit/push, CI tambahan, merge/deploy atau menjalankan relay. Seluruh **35 berkas pekerjaan sebelumnya** cocok dengan baseline SHA-256 `.local/LOCAL041_RESTART_BEFORE_2026-10-15.json`; head tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, staging kosong.
