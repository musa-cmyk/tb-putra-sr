# LOCAL025 bagian 8 — satu kampanye lampiran tertahan guard scanner

Status **TERTAHAN SUMBER DAYA**, bukan penerimaan baru. G2 bagian 7 tetap diterima lokal sintetis; seluruh LOCAL025 belum selesai dan progres tetap 53%. Paket keputusan kredit telah disalin ke teks percakapan sebelum kampanye, termasuk formula G1 tanpa overlap, dampak CASH/CREDIT, serta penegasan bahwa urutan demo tanpa override tidak menghapus acceptance akhir PRD.

## Yang dilakukan

Source aplikasi, aturan kredit, makna harga/tanggal, migrasi, UAT dan grant usaha tidak diubah. Dua berkas baru hanya menyiapkan pengujian dan launcher terarah:

- `apps/api/test/security/sales-order-approval-file.postgres.integration.test.ts`
- `tools/local-review/verify-sales-order-approval-file.mjs`

Pemeriksaan tipe, lint dan format kedua berkas lulus. Launcher memverifikasi kembali source/bukti bagian 7, memakai database baru milik run di loopback, tanpa build web atau instalasi. Puncak tambahan disk dibatasi 224 MiB dan cadangan 128 MiB; batas proyek tetap 7 GiB pertumbuhan D dan D bebas minimal 10 GiB. Scanner existing tidak dimodifikasi, termasuk guard RAM dan disk-nya. Hanya satu kampanye dijalankan.

Run **`20261016044432332_e77841`**, bukti di `.local/local024-native/20261016044432332_e77841/`:

| Fase | Hasil | Makna |
|---|---|---|
| Fixture | PASS, 1 tes | Satu PNG sintetis diunggah privat dan QUEUED pada parent pickup CASH sintetis; metadata/state disimpan |
| Scan | BLOCKED, proses keluar 1 | Worker menolak pada `phase=capacity`, DEPENDENCY_UNAVAILABLE/503; ClamAV belum memeriksa PNG |
| Assert subject baru/G2 | NOT RUN | Unduhan checker, probe pembuat saat PENDING, serta pemakaian ulang file setelah G2 belum dibuktikan oleh run ini |

`runner.json` asli tetap **FAIL**, bukan ditulis ulang menjadi PASS. `sales-file-worker-proof.json` mencatat kegagalan capacity. Source uji yang dijalankan, bundle/manifest worker, file QUEUED, state fixture, log, database dan volume dipertahankan. Tidak membuat receipt CLEAN buatan, mengambil password lama, memakai database UAT atau membuat kampanye kedua.

## Penyebab penahanan yang ditemukan

Preflight awal memenuhi anggaran proyek: sisa pertumbuhan sekitar 426,9 MiB lebih besar dari puncak+cadangan 352 MiB. Namun pemeriksaan awal belum memasukkan batas yang lebih ketat di source scanner existing `apps/api/src/modules/migration-demo/demo-resource-guard.ts`:

- `demoStorageBudget.maxGrowthD = 6 * GiB`;
- `capacityAllowsScan` mensyaratkan pertumbuhan D tidak melampaui nilai tersebut;
- RAM scan minimal 6 GiB, C bebas minimal 12 GiB dan D bebas minimal 10 GiB tetap berlaku.

Pertumbuhan proyek sudah sekitar 6,58 GiB, sehingga syarat disk scanner 6 GiB pasti tidak terpenuhi walaupun cap proyek 7 GiB masih cukup. Sampel RAM saat fase scan juga hanya sekitar 5,86–5,94 GiB, di bawah syarat 6 GiB. Worker menunggu melalui helper existing lalu menolak; tidak menurunkan guard atau mengaktifkan scanner.

Ini bukan bukti kegagalan bisnis lampiran dan bukan regresi G2. Tidak ada unduhan atau pemulihan G2 baru yang boleh diklaim lulus dari fase yang belum dijalankan.

Instruksi turn ini melarang perubahan kode/kebijakan aplikasi. Karena itu penyesuaian guard disk tidak dilakukan, termasuk lewat monkey-patch atau overlay untuk melewatinya. Parent dapat menilai apakah perlu instruksi teknis terpisah untuk menyelaraskan batas D scanner dengan izin 7 GiB yang sudah ada; ini tidak perlu dianggap permintaan menaikkan cap proyek lagi. RAM scan harus tetap diperiksa ulang ketika beban lain sudah lebih longgar. Tidak memulai ulang tanpa arahan dan preflight yang sah.

## Harga/UOM dan tanggal

Tidak ada perubahan `order_at` atau waktu evaluasi harga. Dokumen `.local/USULAN_KONSISTENSI_SUMBER_ORDER_AT_2026-10-16.md` menelusuri SAL-04, CMD-02, PRD-SYS-007, BR-02.05/11, BR-03.06/07, DEC-F1A-01 dan DEC-002. Fakta: PATCH memakai sumber pada order_at awal, confirm memakai waktu server sekarang. Supersession ditolak aman berdasarkan bukti bagian 6; refresh sumber lalu melanjutkan order lama belum dibuktikan.

Usulan untuk ditinjau: refresh eksplisit pada DRAFT/RETURNED dengan provenance waktu sumber terpisah dan server-authoritative, tanpa mengganti business order_at atau aturan tax transaction date. Writer, lookup, proposal manual, audit dan confirm harus konsisten. Alternatif existing ialah draf baru dengan sumber baru dan histori draf lama dipertahankan. Keduanya tidak diterapkan atau dianggap otomatis memenuhi acceptance positif refresh.

## Batas penerimaan dan langkah berikutnya

Paket G1/G3/G4 tetap usulan. Menonaktifkan override pada demo pertama hanya urutan implementasi; jalur positif override yang sah tetap harus diterima pada cakupan akhir terkait. CASH tidak diblok karena tunggakan pelanggan saja, tetapi seluruh aturan CASH lain tetap berlaku. Tidak memakai cache nol atau ledger buatan.

Gap lampiran subject baru tetap terbuka karena assert NOT RUN. Dugaan penolakan pembuat saat parent PENDING juga belum terkonfirmasi runtime. Dukungan attachment untuk reason CANCEL bukan syarat baru G2; alasan yang belum didukung tetap ditolak aman. Build web baru tetap tidak dijalankan karena estimasi 628 MiB melebihi sisa anggaran.

Semua proses berat dan container milik kampanye sudah berhenti. Snapshot akhir dan angka minimum selama kampanye ada di checkpoint JSON. Manifest bagian 7 diverifikasi kembali dan tidak diubah. Tidak ada push, merge, deploy, perubahan jaringan, UAT, grant usaha atau penghapusan bukti.
