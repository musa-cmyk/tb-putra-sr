# Pemetaan sisa LOCAL023/LOCAL025 setelah UI batas gabungan

Denominator tetap `LOCAL-DENOMINATOR-v1`: 100 poin, 42 paket. Ini pemetaan syarat dan dependensi, bukan persetujuan penutupan paket atau perubahan bobot. Progres tetap 52,25%; kredit LOCAL023 existing 0,25 dan LOCAL025 existing 0 belum dinaikkan.

Rujukan: PRD-SAL-004/005/006/007; BR-02.04/05, BR-03.03–03.06, BR-04.09; Lock API CMD-01/02/03; AC-GEN-001–011; AC-CMD-01-01–04, AC-CMD-02-01–04, AC-CMD-03-01–04. Keputusan K-PRC-02 dan SB-01–06 tetap berlaku. Batas DRAFT sintetis LOCAL024 tidak menjadi persetujuan konfirmasi/posting usaha.

## LOCAL023 — manual override, diskon, dan bawah minimum

| Syarat konkret | Bukti/status | Batas yang masih perlu ditutup |
| --- | --- | --- |
| Harga canonical dan usulan terikat company, order nyata, UUID baris dan versi order | Selesai diuji pada DRAFT sintetis: pembaca/binding, snapshot matrix, native proposal/apply dan browser nyata | Handshake harga ke command confirm belum ada; flag hasil tetap tidak dapat dipakai untuk penjualan final. |
| Hak override, pengelola batas, checker bawah minimum terpisah; scope/session/DENY terbaru; tanpa admin bypass | Native dan HTTP tahap sebelumnya, pembaca/target UI batas, browser izin serta checker | Tidak memberi grant user/role usaha. UI tetap mengikuti otoritas pengelolaan existing yang mensyaratkan scope perusahaan; cabang saja ditolak. |
| Limit nominal IDR per baris, default nol, terkecil dari company/branch/role/user, periode efektif dan riwayat | 9 unit gabungan, 14 native konfigurasi, 28 native harga; UI pengelolaan dan provider nyata 5,00/3,00/5,00 | Angka pada fixture bukan konfigurasi usaha. Bukti UI dan read-model didata pada laporan LIM-UI terpisah. |
| Penurunan harga × kuantitas + diskon baris + alokasi invoice menggunakan satu allowance; floor sesudah semua diskon | Perhitungan exact, tie-break nomor baris, native multi-baris dan HTTP pembacaan rincian sudah diuji | Walkthrough browser khusus kombinasi banyak baris/invoice belum dijalankan. Jangan menganggap build/UI satu baris menutup syarat ini. |
| Alasan canonical, catatan wajib, dan lampiran bila diwajibkan, terikat parent/company dan bukti pemeriksaan | Alasan/catatan, ownership/reason/file metadata, penolakan tanpa bukti dan port bytes/MIME/hash diuji dalam cakupannya; UI alasan wajib lampiran tetap diblokir | Lampiran nyata end-to-end belum tersedia. SB-04 tidak memberi izin pipeline/scanner/akses penyimpanan baru. Keputusan dan izin tambahan diperlukan untuk bagian itu. |
| Bawah minimum memerlukan independent special approval selain allowance biasa; perubahan material dievaluasi ulang | F0-B native, browser checker independen, stale sumber/alasan/config/order, revoked session/DENY, rollback dan race sudah diuji | Tidak mengubah core F0-B atau memperluas pengecualian stale publikasi ke Sales. Request lama tetap mengikuti lifecycle canonical. |
| Original/proposed/discount/floor/actor/reason/config/approval lineage immutable; idempotensi, audit/outbox atomik | Native, HTTP, browser DB roundtrip; pemulihan skema 38/90 tabel dan exact replay lulus | Snapshot final invoice pada POST termasuk LOCAL026. Bukti DRAFT dan pemulihan tidak membuktikan snapshot final tersebut. |

LOCAL023 tidak harus menunggu seluruh pembayaran, delivery atau retur selesai untuk menilai irisan manual harga. Namun irisan DRAFT saat ini tetap belum merupakan penerimaan penuh kemampuan manual harga dalam command konfirmasi; lampiran nyata dan bukti browser kombinasi diskon juga belum tertutup. Tidak memilih angka usaha atau melonggarkan flag final untuk mengejar angka progres.

## LOCAL025 — konfirmasi, otorisasi harga, stock dan credit

| Syarat konkret | Status saat ini | Bukti yang harus ada |
| --- | --- | --- |
| `POST /sales-orders/{orderId}/confirm` dari DRAFT/RETURNED dengan versi/idempotency sah | Belum diimplementasikan; command DRAFT dan manual apply tidak menggantikannya | AC-CMD-02-01..04: respons CONFIRMED/PENDING_APPROVAL, trace atomik, penolakan bisnis, stale dan replay/key conflict. |
| Recalculate price/tax/approval pada konteks transaksi yang benar; price source/limit/reason/approval material diperiksa ulang | Fondasi resolver, allowance dan snapshot tersedia, belum diikat pada confirm | Kasus harga normal/manual/bawah minimum serta perubahan sumber/config sebelum confirm; tidak memakai `usable_for_sale=false` sebagai otorisasi. |
| Available stock dan reservation policy dievaluasi, stock rows dikunci deterministik | Lookup stok/read dan fondasi inventory ada; confirm/reservation Sales belum | Dua actor bersaing untuk stok yang sama, stok cukup/tidak cukup, policy tidak ada, reservation tepat tanpa issue pickup. |
| Credit exposure/limit/overdue/approved override, customer dan policy effective dievaluasi | Customer contract dan fondasi baca bukan bukti konfirmasi kredit Sales | Walk-in credit ditolak, customer/scope/limit/expiry benar, threshold dan perubahan exposure serentak, rollback tanpa exposure/reservation parsial. |
| Perubahan status/reservation/approval/audit/outbox satu transaksi | Belum ada boundary confirm | Fault pada setiap titik tulis, rekonsiliasi reservation terhadap order, browser actual API dan pemulihan/replay command. |
| Konfigurasi bisnis yang dipakai sah; dependency unavailable menolak | Runtime DRAFT produksi tetap tertutup; data/grant UAT tidak diubah | Fixture sintetis terpisah untuk bukti lokal. Nilai/role usaha, reservation/credit/tax policy yang belum disahkan tidak boleh ditebak. |

Konfirmasi bukan posting penjualan: CMD-02 menulis order, reservation, approval bila perlu, audit dan outbox. Ia tidak menerbitkan invoice atau issue stok pickup. Delivery tetap memiliki lifecycle terpisah sesuai PRD-SAL-005.

## Hal yang berada pada paket lain

| Kemampuan | Paket/kontrak |
| --- | --- |
| POST pickup, invoice dan snapshot final, issue stok/ledger, AR/cash dan balances atomik | LOCAL026, CMD-03, AC-CMD-03-01..04, PRD-SAL-006/007 |
| Void/reversal/print dan koreksi | LOCAL027 |
| Metode pembayaran, verification/allocation/reversal; AR/deposit/aging; AP; cash session/handover | LOCAL028–031 |
| Delivery/POD/COD serta retur/inspection/disposition/settlement | LOCAL032–033 |
| Laporan keuangan/penjualan dan konsolidasi lintas flow | LOCAL035 |

Pemisahan ini menjaga syarat package tepat sasaran; tidak menghapus dependensi nyata atau memindahkan bobot agar progres tampak naik.

## Keputusan lampiran yang perlu dipisahkan

SB-04 berbunyi bahwa persetujuan alasan/lampiran **tidak menyetujui instalasi scanner, pipeline malware baru, perluasan akses file atau pengabaian syarat lampiran**. Karena port pemeriksaan runtime saat ini unavailable, alasan yang mewajibkan lampiran nyata belum dapat dilanjutkan.

Dampak bagi pengguna: pengajuan yang memakai alasan wajib berkas ditolak sampai bukti file sah tersedia; alasan tanpa syarat berkas tetap dapat digunakan dalam demo yang sudah teruji. Rekomendasi: susun kontrak lampiran lokal terpisah yang menentukan jenis/ukuran/klasifikasi berkas, parent/ownership, lokasi terisolasi dalam workspace, verifier yang tersedia, pemindahan/retensi/quarantine, dan izin API. Baru minta persetujuan spesifik untuk pipeline/akses atau instalasi yang benar-benar diperlukan. Jangan menganggap izin pembangunan harga sebagai izin storage/upload usaha. Tidak ada instalasi, scanner, folder penyimpanan usaha atau endpoint upload baru pada tahap UI batas ini.

Urutan aman selanjutnya: tuntaskan bukti UI batas yang sedang berjalan, lalu browser diskon banyak baris/invoice yang tidak memerlukan akses file baru; koordinasikan lampiran dan batas confirm sebagai pekerjaan terpisah dengan sumber kontrak yang jelas.
