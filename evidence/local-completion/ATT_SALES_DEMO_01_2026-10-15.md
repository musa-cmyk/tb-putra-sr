# Lampiran harga demo lokal — 15 Oktober 2026

ATT-SALES-DEMO-01 sudah disetujui owner dan alur demo yang ditetapkan sudah diuji. Pipeline PNG privat, pemeriksaan nyata, harga dua baris, checker independen dan pemulihan bytes/database/snapshot lulus. Ini belum menutup seluruh LOCAL023/LOCAL025 atau versi lokal toko. Progres keseluruhan tetap **52,25%**, denominator LOCAL-DENOMINATOR-v1.

## Hasil dan bukti

| Pemeriksaan | Hasil | Bukti lokal |
| --- | --- | --- |
| Native PostgreSQL, HTTP dan berkas | 14 kasus unik PASS pada empat kampanye terarah, bukan 14 tes dalam satu run | Daftar run pada JSON pendamping; kasus nyata terakhir: `.local/local024-native/20261015120634157_e7c8d4/` |
| Unit PNG, OpenAPI/client, runtime dan protokol scanner | 31 kasus unik PASS; 15 kontrak tidak dihitung dua kali | `.local/att-sales-unit-contract.json` (hanya 3 PNG), `.local/att-sales-contract-runtime-regression.json` (28) |
| Browser upload dan antrean | PASS; JPEG ditolak, PNG disimpan/diantrekan, alasan wajib tetap diblokir sampai accepted | `.local/local024-native/20261015121321200_788c05/sales-file-browser-upload-proof.json` |
| Scan atas upload browser yang sama | PASS, ClamAV 1.5.4, definisi 28154 bertanda tangan sah dan segar, container jaringan none/4 GiB/exit 0 | `.local/local024-native/20261015121321200_788c05/sales-file-worker-proof.json`, `sales-clamav-container-proof.json`, log scan |
| Browser review maker/checker | PASS, hash sama, satu UUID dua baris, F0-B independen, harga tersimpan versi 2 | `.local/local024-native/20261015121321200_788c05/sales-file-browser-review-proof.json` |
| Galat unduhan lalu pulih | PASS; tamper ditolak 409, bytes asli dipulihkan, hash cocok dan pesan galat lama hilang | `.local/local024-native/20261015121321200_788c05/sales-file-browser-download-review-proof.json` |
| Aksesibilitas dan tampilan | 5 pemeriksaan Axe, 0 temuan; desktop/390 px tanpa overflow, 0 pageerror yang tercatat pada page yang dipantau | Proof browser per fase, empat screenshot galeri terbaru |
| Backup dan pemulihan | PASS, 39 migration/91 tabel cocok; 2 objek privat dipulihkan ke namespace baru; metadata tanpa bytes ditolak | `.local/local024-native/20261015121321200_788c05/sales-file-recovery-proof.json`, manifest backup, dump dan restore-list |
| Statis dan build | PASS sesuai JSON pemeriksaan akhir; tidak mengulang tes yang buktinya masih sah | `.local/att-sales-final-checks.json` |

Kasus negatif mencakup tipe/ukuran/nama/hash/CRC, capability kedaluwarsa, missing/dua UUID, parent/perusahaan salah, DENY/sesi dicabut/scope salah, stale order, scanner unavailable/rejected tersimulasi, atomic rollback dan concurrency. Metadata accepted dan receipt immutable. Setelah scan, setiap penggunaan membaca ulang bytes/hash dan izin; tidak memulai scanner baru hanya untuk membaca.

Kegagalan awal tetap disimpan: fixture permission catalog, alasan wajib pencabutan sesi dan hostname ganda saat resume diperbaiki. Batas sesi aktif juga sempat menolak login tambahan dengan 429; harness kemudian menutup hanya sesi browser fixture yang sudah berakhir, tanpa melonggarkan batas atau menghapus riwayat. Percobaan scan yang ditolak guard RAM tetap FAIL, tidak diubah menjadi PASS. Browser/scan kemudian dipisah menjadi proses berurutan dan dilanjutkan dari checkpoint yang sama; unggah dan scan yang sudah valid tidak diulang. Guard scanner 6 GiB dan anggaran disk tetap sama. Definisi resmi diperbarui dari 28152 ke 28154, kemudian tanda tangan/freshness diverifikasi; tidak ada gambar dikirim keluar.

## Perubahan dan kompatibilitas

Migration additive **000039_sales_demo_file_intents.sql** diterapkan hanya pada database sintetis milik runner. Intake mempunyai lifecycle, FK company-safe, OCC, idempotency, audit/outbox dan guard accepted. Runtime Sales terpisah/default closed; transport privat terikat actor, PNG maksimal 1 MiB, satu UUID per proposal, parent order tersimpan. Endpoint create/list/upload/complete/cancel/download/content dan OpenAPI/client ditambahkan. UI maker/checker membaca status dan unduhan privat. Tidak mengubah core F0-B atau memberi hak transaksi final.

Manifest mencatat hash seluruh 37 berkas source/tes/kontrak/runbook yang terlibat. Dari 132 baseline yang diarsipkan, **121 tetap identik**, 11 menerima integrasi yang diperlukan. Komponen detail persetujuan sebelumnya bersih menerima integrasi baru. HEAD tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, branch feat/pricing-foundation, staging 0. Tidak ada commit/push/CI, merge, deploy, hosting, tunnel, perubahan data/grant usaha, UAT atau penghapusan bukti pada tahap ini.

## Status penerimaan dan batas

| Bagian | Status |
| --- | --- |
| Pipeline file demo, browser nyata, penolakan dan pemulihan target baru | Selesai diuji untuk kontrak ATT-SALES-DEMO-01 yang dinyatakan di atas |
| LOCAL023 lengkap bersama dependensi confirm | Sedang dikerjakan; tetap terbuka |
| Konfigurasi/akun/harga/izin usaha nyata | Tertahan keputusan dan izin spesifik; fixture demo tidak menjadi konfigurasi usaha |
| LOCAL025 confirm harga/pajak/reservasi/kredit; LOCAL026 POST final | Belum dimulai dalam tahap ini |
| Proses mati tepat saat SCANNING | Belum dimulai; tidak ada lease otomatis atau bukti pemulihan crash in-flight |

Pemulihan membuktikan dump ke database baru, semua tabel cocok, bytes privat dipulihkan, checker dari service baru dapat mengunduh hash yang sama dan snapshot tetap mengacu file yang sama. Ini bukan bukti restore ke mesin lain atau semua jenis crash. Pengujian malware nyata melalui PNG, concurrency produksi dan skala produksi belum dilakukan. Kegagalan scanner tersimulasi tidak disebut deteksi malware nyata.

## Review klien dan menjalankan lokal

Buka `.local/REVIEW_LAMPIRAN_HARGA_DEMO_2026-10-15.html` pada komputer pengguna, atau tampilkan melalui berbagi layar. Petunjuk dan perintah berada di [runbook](../../09-runbooks/REVIEW_LAMPIRAN_HARGA_DEMO_LOKAL.md). Runner memakai data sintetis, loopback dan dependency/image existing. Semua layanan milik kampanye dihentikan; bytes, database, volume dan cadangan dipertahankan. Belum ada sesi demo permanen, akun klien atau akses dari komputer lain. Akses LAN yang mengubah konfigurasi memerlukan izin tersendiri.
