# Matriks integrasi snapshot Sales — 15 Oktober 2026

**Tambahan 7/7 kasus native PASS.** Menutup celah bukti pengikatan snapshot/versi pada alur yang sedang dikerjakan. Tidak menambah fitur, endpoint, migration, grant atau kode aplikasi. Pertanyaan cakupan batas gabungan/terpisah tetap **PENDING** dan tidak diputuskan oleh pengujian ini.

Progres tetap **52,25%**, denominator 100 poin/42 paket dan rubrik LOCAL-DENOMINATOR-v1 tetap. Angka tersebut tetap mengacu [penerimaan LOCAL024](LOCAL024_ACCEPTANCE_2026-10-15.md); tidak memberi kredit tambahan untuk jumlah tes. Seluruh LOCAL023/025 dan alur harga manual belum diterima.

## Acuan dan batas

SB-01/04/05 pada keputusan owner `00-governance/SALES_MANUAL_BINDING_OWNER_DECISION_2026-10-15.md`, K-PRC-02, PRD-SAL-004, PRD-SYS-005/008/011, AC-GEN-003/004/008/009 dan persiapan AC-CMD-02-02/03. Batasnya writer DRAFT LOCAL024 dan tiga pembaca internal existing: baris canonical, kalkulasi diskon, alasan/lampiran. Snapshot tetap `usable_for_sale=false`; tidak ada proposal, approval atau harga final yang diterapkan.

Tes memakai order/baris/akun/alasan sintetis pada PostgreSQL disposable loopback terverifikasi. Writer canonical dipakai untuk create/edit/delete-line/replay dan race. Data setup serta perubahan writer yang sengaja berhasil terjadi sebelum baseline pemeriksaan readonly; bukan diklaim sebagai operasi tanpa write. Fault sesi/lokasi/scope sintetis di-rollback. Tidak menggunakan data atau grant usaha/UAT.

## Hasil setiap kasus

| Kasus | Bukti yang ditutup | Hasil |
|---|---|---|
| CONSISTENT_FRAME | Tiga pembaca pada transaksi yang sama memakai order/line/versi yang cocok; fingerprint baris sama dengan referensi dalam bukti alasan; kuantitas/harga line cocok dengan kalkulasi | PASS |
| OTHER_LINE_ORDER_CAS | Edit baris lain lewat writer menaikkan versi order. Versi lama ditolak ketiga pembaca walau kuantitas baris sasaran tetap. Snapshot terbaru/fingerprint ketiganya berubah; snapshot lama tetap beku | PASS |
| REMOVED_LINE_NEW_VERSION | UUID line yang benar-benar dihapus ditolak pembaca line/alasan meski memakai versi terbaru. Pembaca kalkulasi order hanya memuat UUID baris yang tersisa | PASS |
| REPLAY_FRAME_STABLE | Replay create/update identik mengembalikan receipt asli; seluruh snapshot terbaru tetap sama dan tidak ada efek ganda | PASS |
| REVOKED_AFTER_FRAME | Sesi dicabut setelah snapshot awal dibuat; ketiga pembaca menolak autentikasi terbaru. Fault sesi valid menurut constraint dan di-rollback | PASS |
| WHOLE_ORDER_SCOPE_AFTER_FRAME | Satu line ditempatkan pada lokasi warehouse sintetis yang diberi DENY. Ketiga pembaca menolak seluruh order, termasuk permintaan line lain yang masih terlihat; tidak mengembalikan total parsial | PASS |
| RACING_WRITERS_FRAME_WINNER | Dua permintaan edit canonical memakai versi sama. Tepat satu berhasil dan satu VERSION_CONFLICT; ketiga pembaca menolak versi lama dan snapshot terbaru cocok dengan hasil pemenang | PASS |

Seluruh kasus membandingkan isi terurut **87 tabel** sebelum/sesudah pembacaan, replay atau penolakan yang diperiksa. Kasus concurrency sengaja menjalankan dua permintaan edit dalam satu tes; kampanye/berkas tes tetap tunggal dan berurutan. Tidak menjalankan kampanye berat lain bersamaan.

Bukti `.local/local024-native/20261015032653472_1e04e1/`: `tests.json` (**7 passed, 0 failed, success=true**), `sales-snapshot-matrix-proof.json` (**7 checks, 87 tables, newManualPermissionGrants=0, persistedProposal=false, limitComposition=PENDING**) dan `runner.json` (**PASS, stopped=true**). Target baru memakai migration sampai000036. Volume/bukti dipertahankan, container milik run sudah berhenti. Tes ini membuktikan perilaku pembacaan/comparator snapshot existing, bukan penolakan approval tersimpan yang belum diimplementasikan.

## Integritas, menjalankan ulang dan penerimaan tersisa

Seluruh **57 berkas sebelumnya** cocok SHA-256 dengan `.local/SALES_SNAPSHOT_MATRIX_BEFORE_2026-10-15.json`. Bukti 38 unit/31 native pada bagian1..3 tetap dipakai kembali dan tidak diulang. Kode aplikasi dan kontrak keputusan owner tidak diubah. Head tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, staging kosong. Typed ESLint serta format untuk dua berkas baru lulus; pemeriksaan API/type/build sebelumnya digunakan kembali karena tidak ada perubahan aplikasi. Browser tidak diulang untuk kampanye tes internal ini.

Berkas baru: `apps/api/test/security/sales-manual-snapshot-matrix.postgres.integration.test.ts`, `tools/local-review/verify-sales-snapshot-matrix.mjs`, laporan ini dan JSON pendampingnya. Adapter memverifikasi hash runner canonical, mempertahankan guard ownership/loopback/kapasitas/redaksi/cleanup, mengganti hanya pilihan tes/marker bukti pada salinan sementara, lalu menghapus hanya salinan miliknya.

Jika berkas terkait berubah atau bukti perlu direproduksi, jalankan dari root checkout:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-snapshot-matrix.mjs
```

Tidak ada install/pull, push/CI tambahan, merge, deploy, perubahan UAT, perluasan izin, firewall/tunnel atau aktivasi relay.

| Bagian | Status saat checkpoint |
|---|---|
| Matriks integrasi snapshot/versi dan penolakan di atas | Selesai diuji pada batas internal |
| Cakupan satu batas nominal gabungan atau batas kategori terpisah | Tertahan jawaban Bos; lima keputusan sebelumnya tetap disetujui |
| Provider konfigurasi efektif/terkunci dan penyimpanan proposal F0-B/apply harga | Belum dilanjutkan ke pilihan format policy yang bergantung pada jawaban tersebut |
| Approval/checker independen nyata, positive-role/file native, command atomic/idempotent, UI/browser dan pemulihan seluruh alur harga manual | Belum diterima; tidak digantikan hasil matriks ini |

Langkah berikut pada alur saat ini ialah provider konfigurasi dan proposal terikat snapshot yang disetujui. Tidak memilih penggabungan kategori limit dari seam sintetis lama. Checkpoint disimpan sambil menunggu jawaban yang sudah diminta kepada Bos, tanpa mengulangi pertanyaan lima pilihan atau tes valid.
