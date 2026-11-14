# Satu waktu header untuk posting opname banyak baris

12 Oktober 2026. Basis `9e52a7f211be7ad42143b9e9fab2233cc966abb1`, branch kerja `feat/pricing-foundation`. [CI 38275500379](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38275500379) FAIL pada coverage: satu kasus opname gagal, 987 PASS/506 opt-in SKIP. PostgreSQL 340 dan gate sebelum coverage lulus; gate sesudah coverage belum dijalankan. Kegagalan ini tidak dianggap akibat koneksi atau diabaikan sebagai flake.

## Penyebab dan perbaikan

F2-A.4 opname menghasilkan satu posting batch untuk seluruh variance nonzero. InventoryPostingService mengharuskan seluruh baris mempunyai occurred_at dan header canonical yang sama. StockOpnameService sebelumnya memanggil `new Date().toISOString()` di dalam map per baris; ketika clock melewati milidetik antarbaris, header berbeda dan transaksi ditolak dengan `INCONSISTENT_POSTING_HEADER`.

Tes reproduksi menggerakkan constructor Date satu milidetik pada setiap pembacaan. Sebelum perbaikan, kasus submit/approve/post positive-negative variance gagal deterministik dengan error yang sama: 1 FAIL/11 SKIP karena filter satu kasus. Jam dipulihkan melalui finally. Reproduksi dan output tersimpan di percakapan serta `.local/stock-opname-clock-repro.md`; log CI tetap dapat dibaca pada job 114899841533.

Perbaikan mengambil satu waktu setelah validasi/snapshot dan sebelum membentuk commands, lalu memakai waktu itu pada semua baris. Validasi header InventoryPostingService, locking, atomicity, permission/scope, approval, idempotency dan ledger tetap. Ini mengembalikan kontrak canonical batch, tidak memilih aturan usaha, backdate atau nilai stok baru.

## Bukti dan batas

- Pascaperbaikan: **21/21** tes opname/posting PGlite PASS, termasuk kasus jam bergerak, efek stock/audit/outbox, retry dan rollback existing. Lint, typecheck dan build API PASS; `.local/stock-clock-checks/` menyimpan log/results.
- Isolasi runner **13/13 PASS**. Mode baru `--opname` memilih satu file native secara tetap agar suite lokal lama yang tidak terdampak tidak diulang. Guard container/volume/run/loopback dan larangan URL/target existing tetap.
- Native targeted `.local/local-review/2026-10-12T16-31-14-992Z-8905bb66ca/evidence.json`: **3 PASS/0 FAIL/0 SKIP**, concurrency post exactly-once, drift blocking dan multi-line rollback; tiga pemulihan **80 tabel/31 migrasi cocok**, source unchanged, source mismatch nol, cleanup container/volume milik run selesai.
- Lokalisasi Sales tidak berubah: bukti lokal 14/14 pada run `2026-10-12T16-01-33-897Z-4a24ade3f6` tetap relevan dan tidak diulang. Source UI sama; tidak menganggap hasil coverage 987/1 sebagai CI hijau. CI exact-SHA perbaikan berikut diperlukan untuk gate seluruh commit.

Empat berkas: layanan opname, regresi test opname, pilihan targeted runner, laporan ini. Tidak ada migration/configuration/grant baru atau perubahan database aktif. Data hanya sintetis; main, UAT, lima WIP lama, hosting/domain/jaringan/daya dan relay tetap. Tidak ada perubahan workflow, worker, batas 30 menit atau pelemahan assertion. Progres tetap sekitar 49%; perbaikan integritas ini bukan alasan memberi kredit modul transaksi baru.
