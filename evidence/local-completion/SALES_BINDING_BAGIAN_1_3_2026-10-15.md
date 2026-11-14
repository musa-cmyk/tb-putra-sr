# Binding Sales — hasil bagian 1 sampai 3

15 Oktober 2026. Lima pilihan Bos sudah dicatat sebagai keputusan aktif pada `00-governance/SALES_MANUAL_BINDING_OWNER_DECISION_2026-10-15.md`, dengan referensi pesan usulan/jawaban dan waktu 09:56 WIB. K-PRC-02 tetap berlaku. Tidak meminta ulang lima pilihan yang disetujui.

**Tiga irisan berikut selesai diuji pada batasnya, belum menerima seluruh harga manual/LOCAL023/025. Progres tetap 52,25%.** Rubrik LOCAL-DENOMINATOR-v1, denominator 100 poin/42 paket dan faktor paket tetap. Nilai yang ada masih berdasarkan [matriks LOCAL024](LOCAL024_ACCEPTANCE_2026-10-15.md).

## Pemeriksaan awal dan penjagaan

Head/branch `bcbb2e02062bd32e87914fe893d98ec59ae14780` / `feat/pricing-foundation`. Docker desktop-linux tersambung, tidak ada container/proses layanan proyek aktif sebelum tes; proses Node yang terlihat merupakan runtime Codex dan tidak dihentikan. RAM bebas awal 8,69 GiB, committed sekitar 22,3%. Tidak membaca rahasia atau mengaktifkan relay. Semua tes berat berurutan melalui guard existing.

**39 berkas sebelumnya** dipertahankan cocok SHA-256 dengan `.local/SALES_BINDING_PART1_BEFORE_2026-10-15.json`. Satu source tracked yang sengaja diubah, `sales-draft-authority.ts`, sebelumnya tidak mempunyai WIP/diff; salinan byte sebelum perubahan dan hash disimpan di `.local/sales-draft-authority-before-sb02-2026-10-15.*`. Perubahannya hanya import type dan perluasan union parameter ke tiga kode server; perilaku auth existing tidak ditulis ulang. Tidak ada editor proyek lain yang terdeteksi pada pemeriksaan awal.

## Bagian 1 — nominal per baris dan alokasi diskon

Acuan: SB-01/03/05, PRD-SAL-004, PRD-SYS-009/011, BR-03.04/05 dan WR-02. `sales-discount-calculation.ts` menghitung gross HALF_UP dua desimal per baris, mengurangi diskon baris dahulu, mengalokasikan diskon nota proporsional, lalu membagikan sisa sen menurut pecahan terbesar/nomor baris. Input ID/nomor baris unik, canonical money/qty, overflow, diskon berlebih dan basis nol diperiksa. Hasil beku/fingerprint terikat order dan versi; urutan array caller tidak mengubah alokasi.

Helper pembanding nominal mengambil nilai terkecil dari limit yang sudah dinyatakan berlaku oleh calon provider canonical; tanpa limit hasil efektif nol. Potongan unit x qty dibandingkan sebagai nominal seluruh baris secara exact, termasuk pecahan terkecil. Helper tidak memilih role/scope, membuat policy, menggabungkan kategori limit, atau mengizinkan kenaikan harga. Semua hasil tetap unusable untuk penjualan.

`SalesDraftDiscountReadService` membaca header/seluruh baris DRAFT asli di transaksi caller, mengulang sesi/izin/DENY/scope melalui authorizer existing, memegang shared lock dan memeriksa CAS versi header. Tidak menerima harga/diskon caller. Profil LOCAL024 existing tetap benar-benar tanpa diskon/fee; nilai positif atau subtotal tersimpan yang tidak cocok ditolak, bukan diganti nol atau dikoreksi diam-diam.

Hasil: **29 unit PASS** (`.local/sales-binding-part1-calculation.json`), termasuk 252 komposisi rekonsiliasi dalam satu kasus; **12 native PASS** (`.local/local024-native/20261015030532123_2c5c80/`, `tests.json`, `sales-discount-read-proof.json`, runner PASS/stopped). Seluruh 87 tabel dibandingkan sebelum/sesudah setiap kasus native. Shared lock dibuktikan dengan writer koneksi lain yang mendapat lock timeout, tanpa perubahan data. Native ini memakai 35 migration; tidak diklaim sebagai seluruh paket pada schema36. Kompatibilitas DRAFT sesudah schema36 juga diuji pada bagian2.

## Bagian 2 — tiga hak terpisah, tanpa grant

Acuan SB-02, K-PRC-02, AC-GEN-003/004/005. Migration **000036_sales_manual_permission_catalog.sql** menambah tiga kode sensitif: `sales.price.override`, `pricing.manual_limit.manage`, `sales.price.below_minimum.approve`. Tidak ada role/user assignment, limit, reason atau approval policy yang di-seed. Konflik catalog gagal aman, bukan menimpa mapping yang ada.

`authorizeSalesManualPosOperation` menerima tiga nama operasi yang ketat dan memilih kode izin di server. Ia menggunakan authorizer POS existing untuk runtime, sesi/epoch, konteks, DENY dan scope. Hasilnya hanya prasyarat operasi; bukan otoritas limit, keputusan F0-B atau izin POST. Tidak diregistrasikan sebagai endpoint baru.

Hasil: **9 native PASS**, `.local/local024-native/20261015031023433_03b172/`, `sales-manual-permission-proof.json`, runner PASS/stopped. Database baru sampai migration36, 87 tabel. Grant untuk ketiga kode **0 sebelum fixture dan 0 sesudah tes**. Kasir dengan Sales read/create/update ditolak untuk ketiganya; flag system_role tidak memberi bypass. Operation/pemetaan izin dari caller, sesi/epoch/konteks salah dan runtime unavailable ditolak. Jalur create DRAFT/reader kalkulasi existing tetap bekerja. Kampanye positif dengan role yang diberi hak baru **belum dijalankan**; tidak memberi grant untuk mengejar klaim penerimaan.

## Bagian 3 — alasan dan bukti lampiran terikat resource

Acuan SB-01/04, BR-04.09, K-PRC-02 dan attachment-evidence existing. `SalesManualEvidenceReadService` mengikat order/baris/versi lewat pembaca canonical existing; membaca reason aktif company-owned khusus module `sales.price`, catatan wajib, serta ID/version/flags reason dalam shared transaction. Alasan dan file usaha tidak di-seed; reason pada tes hanya fixture sintetis.

Lampiran harus memiliki company dan parent sales_order yang sama, belum dihapus, serta lolos policy, scan, MIME, ukuran dan hash byte melalui `verifyAttachmentEvidence` existing. Izin `attachment.read` tetap diperlukan. Claim CLEAN dari caller tidak diterima. Default provider unavailable. Tidak memasang scanner, memperluas file access, membuka storage key/byte atau memakai ulang file milik impor/parent lain. Setelah I/O, binding line/sesi diotorisasi ulang. Snapshot beku mencatat referensi/hash/version, bukan salinan byte/storage key. Ini snapshot baca di memori, **belum penyimpanan pengajuan/approval**.

Hasil: **9 unit file PASS**, `.local/sales-binding-part3-attachment.json`; **10 native reason PASS**, `.local/local024-native/20261015031628796_df3598/`, `sales-manual-evidence-proof.json`, runner PASS/stopped. Seluruh 87 tabel tetap cocok. Reason tidak aktif/salah module, catatan kosong, company/baris/order/version salah, lampiran wajib kosong, input scan caller dan lampiran duplikat ditolak. Perubahan reason version atau catatan mengubah fingerprint. Jalur file positif hanya diuji pada helper server dengan port sintetis; native dengan hak attachment baru/actual scanner **belum diuji** dan tidak diklaim.

## Status penerimaan lanjutan

| Bagian | Status | Yang masih diperlukan |
|---|---|---|
| Aritmetika/alokasi/limit nominal dan pembacaan DRAFT | Selesai diuji pada irisan internal | Provider konfigurasi efektif/terkunci dan command manual nyata |
| Identitas izin dan penolakan tanpa grant | Selesai diuji pada catalog/prasyarat | Matriks positif dengan konfigurasi sintetis berizin; tidak ada pemberian hak bisnis otomatis |
| Reason/lampiran snapshot baca dan helper verifikasi | Selesai diuji pada batas yang disebutkan | Penyimpanan snapshot pada proposal, native positif file/scan/parent dan lifecycle file Sales |
| Penggabungan kategori batas nominal | Tertahan satu detail tambahan | Satu batas gabungan penurunan harga+diskon atau batas terpisah; lima pilihan owner tetap disetujui |
| Proposal/request/action F0-B, checker independen, reevaluasi dan apply ke DRAFT | Belum diaktifkan | Provider, payload/version/lineage, command atomic/idempotent/CAS, audit/outbox, concurrency/rollback/replay |
| UI/browser harga manual serta pemulihan seluruh alur manual | Belum diuji | Alur backend lengkap lebih dahulu; screenshot/build lama bukan bukti alur baru |

Pertanyaan tambahan tidak mengubah nominal/per-baris/minimum/nol yang sudah diputuskan. Contoh ilustrasi sintetis: batas Rp10/baris dengan penurunan harga Rp8 dan diskon Rp8 akan ditolak oleh batas gabungan, tetapi dapat lolos bila masing-masing kategori memiliki batas Rp10. Rekomendasi gabungan sudah dikonsultasikan; belum ada jawaban yang dicatat. Seam normalized max_reduction/max_discount lama tidak ditafsirkan menjadi format policy bisnis, sesuai batas K-PRC-02.

## Menjalankan ulang dan perubahan

Jalankan hanya tahap yang berubah/gagal dari root checkout, satu per satu:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-discount-read.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-permissions.mjs
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-evidence.mjs
```

Masing-masing memakai Node/Docker/image/dependency existing, target disposable loopback baru, verifikasi ownership sebelum migration, guard RAM/disk, redaksi dan cleanup existing. Runner canonical terlindungi tidak diubah. Salinan sementara hanya mengubah pilihan tes dan marker bukti, lalu dihapus. Volume/bukti dipertahankan; semua container tes milik tahap ini sudah berhenti.

TypeScript API `--noEmit`, ESLint terarah dan format source/tes/runner lulus. Tidak mengulang kampanye modul lama yang masih valid. Tidak ada perubahan UI/HTTP sehingga browser/build aplikasi penuh belum dijalankan untuk batch ini. Tidak ada push/CI tambahan, merge, deploy, UAT, akun/izin usaha, tunnel/firewall atau relay.

Berkas berubah dan SHA-256 tercantum pada JSON pendamping laporan. Kelima keputusan owner diterapkan bertahap; source manual evaluator lama/provider unavailable tetap dipertahankan sampai lifecycle baru diterima. `usable_for_sale=false` dan `final_authorized_price=null` tetap berlaku pada keluaran baru.
