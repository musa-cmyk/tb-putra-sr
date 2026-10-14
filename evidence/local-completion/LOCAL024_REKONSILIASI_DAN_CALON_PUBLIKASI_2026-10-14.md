# Checkpoint LOCAL024 — penerimaan dan calon publikasi

Pemeriksaan/laporan saja, 14 Oktober 2026. Tidak menjalankan tes/kampanye, commit, push, migration atau layanan baru. HEAD tetap `80353fa7c691a208106317676aa8fc81b237b14e`, branch `feat/pricing-foundation`. Rubrik dan baseline **49,25%** tidak diubah; LOCAL-024 masih faktor 0/Sedang dikerjakan pada catatan penilaian existing. Ini tidak menyatakan seluruh bukti positif yang baru sudah tidak berguna: irisan DRAFT terbatas sudah mempunyai bukti yang dapat ditinjau dan disimpan sebagai milestone.

## Rekonsiliasi lingkup

Rubrik existing menamai LOCAL-024 **Cart/scan/draft/hold**, mengacu PRD-SAL-001/002/003/008. L024-WR-01..03 dan L024-LKP-01..04 mengizinkan tahap awal sintetis walk-in/pickup, tanpa diskon/fee positif/override, total lengkap, NOT_STARTED dan hold tanpa reservasi. Rancangan historis LD024 nominal NULL tidak berlaku; L024-AC-001/017 historis harus dibaca melalui keputusan total lengkap tersebut, bukan diaktifkan kembali.

| Syarat LOCAL024 yang relevan | Bukti existing | Batas penilaian |
| --- | --- | --- |
| Load/lookup, search/scan exact dan pilihan satuan | Native lookup 15 + browser Operations; leading zero/historical/multi-unit, source missing/ambigu dan privasi | Teruji untuk DRAFT Sales-only dalam konteks sintetis, bukan seluruh tampilan POS final/customer/fulfillment |
| Qty/identitas line/input server-only | Cart 30 unit, input 39, writer native; gross pecahan/base exact, foreign/duplicate line ditolak | Native qty fraction yang tercatat memakai factor 1; inexact qty_base pada alternate factor pecahan belum dibuktikan khusus |
| Totals lengkap dan schema compatibility | Calculator approved 23; SQL migration 7; writer dan kontrak API 46 | Profil DEMO 10%/HALF_UP disetujui; bukan penetapan pajak usaha atau diskon/fee positif |
| Create/edit/save/hold/resume/clear | Native writer 26; browser komponen dan Operations nyata; ID/nomor/versi sama, clear berkonfirmasi | DRAFT tetap, tanpa reservation/invoice/payment; tidak menyelesaikan print/receipt final |
| Fresh role/session/epoch/DENY, tenant dan whole-line scope | Native writer/lookup/reader serta browser pencabutan sesi | Bukti kasus yang dijalankan; bukan seluruh permutasi deployment/configuration |
| Context switch | Tambahan guard BR-01.03/BR-04.08: 8 unit dan browser terarah 6 kelompok; batal/clear/save, link Beranda, dialog/fokus dan cache | **Gap guard ditutup:** cart dirty ditahan sebelum navigasi; tidak ada save otomatis atau pembuangan tanpa tindakan pengguna. Build produksi baru juga PASS; lihat LOCAL024_CONTEXT_GUARD_2026-10-14.md |
| CAS/retry/TTL, nomor dan atomic rollback | Native writer: satu edit menang, retry satu resource/event/nomor, expired receipt tanpa duplikasi; fault audit/outbox/idempotency.complete | Teruji untuk jalur DRAFT; bukan idempotensi invoice/payment/stock posting |
| Stale source/as-of/histori | Search/resume memakai order_at original; barang nonaktif hilang dari pilihan baru, cart aman dipertahankan, resume menampilkan histori | Price/stock re-evaluated saat save; final_authorized_price/usable_for_sale tidak dibuka |
| Default closed dan pemulihan DRAFT | Provider unavailable; purpose/ownership guard; recovery target baru 87 tabel, retry pulih dan sumber utuh | Recovery DRAFT terpenuhi sebagai bukti; bukan backup terenkripsi/PITR/restart/RPO/RTO seluruh usaha |
| Keyboard/responsif/aksesibilitas/build | Browser komponen 1024x768 + 820/360; Operations 1280/768/390 Axe 0; produksi build/prerender 36/36; regresi refactor UI 90 | AC-POS-01-06 lengkap dengan pay/post dan primary final flow belum diterima |

**Hasil terbaru:** milestone writer/lookup/Operations DEMO, perbaikan build dan guard perpindahan konteks mempunyai bukti PASS. LOCAL024 tidak dinyatakan selesai penuh karena precision/dependency cases masih belum dibuktikan lengkap, terutama native writer pada alternate conversion pecahan yang menghasilkan qty_base inexact. Tidak menambah poin parsial atau mengubah 3 poin/faktor paket. AC-POS-01-03 (payment/credit/post) dan bagian pay/post pada AC-POS-01-06 tidak boleh diklaim dari bukti DRAFT.

## Pekerjaan paket lain

| Paket | Pekerjaan/dependensi sebenarnya | Hubungan dengan LOCAL024 |
| --- | --- | --- |
| LOCAL-023/025 | Binding manual price/discount/below-floor dan confirm/stock/credit; mapping permission, allowance basis/precedence, reason dan Sales subject/action belum lengkap | K-PRC-02 tidak diminta ulang; celah teknis tersebut relevan pada jalur manual/final, bukan scan/save DRAFT tanpa override |
| LOCAL-026 | POST atomik, inventory issue, invoice/snapshot/fulfillment; bergantung validasi harga, payment/credit dan cash session | Tidak menjadi syarat hold DRAFT; belum diaktifkan |
| LOCAL-027 | Void/reversal/koreksi serta print/share receipt final | Clear editor tidak menghapus order dan tidak memerlukan void/reversal |
| LOCAL-028..031 | Payment/verification/allocation, AR/deposit/aging, AP dan cash session/handover/reconciliation | DRAFT NOT_STARTED tidak membuat saldo/utang/kas. Akun/metode/rekening/saldo awal dan konfigurasi usaha nyata masih perlu keputusan; jangan mengarang |
| LOCAL-032/033 | Delivery/POD/COD dan retur/inspection/settlement, bergantung transaksi/ledger final | Pickup DRAFT bukan bukti delivery/retur dan tidak harus menunggu keduanya untuk milestone DRAFT |
| LOCAL-035 | Penjualan/uang/laba/konsolidasi/export lintas ledger | Snapshot total DRAFT bukan pendapatan/laba dan tidak menerima paket laporan ini |
| LOCAL-040/041 | Pemulihan logis versus pemulihan aplikasi/mesin/RPO/RTO penuh | Bukti DRAFT recovery dapat dipakai; rehearsal seluruh usaha tetap paket tersendiri |

PRD-SAL-001 dan AC-POS authorized load memiliki kebutuhan bersama cash/customer/fulfillment yang harus diterima untuk POS lengkap. Pada irisan owner saat ini batas itu ditampilkan secara jujur sebagai DRAFT terbatas; bukan alasan untuk menahan seluruh milestone source atau seluruh progres paket lain. Dokumen penerimaan lama berlabel Tertahan keputusan/pending mencatat waktu sebelumnya; laporan ini menjadi rekonsiliasi tambahan tanpa mengubah rubrik/status JSON protected.

## Satu prioritas berikutnya

Guard clear/save yang sebelumnya menjadi prioritas sudah diimplementasikan dan diuji setelah koordinasi. **Prioritas sah terkecil berikutnya:** satu pengujian native writer untuk alternate conversion pecahan canonical/approved, harga referensi sah, qty valid menurut scale, tetapi hasil qty_base inexact. Harus ditolak atomik tanpa order/nomor/event. Ini masih syarat LOCAL024 sendiri, bukan payment/delivery atau kebijakan konversi baru. Belum dijalankan pada tahap guard; tunggu koordinasi. Tidak perlu keputusan ulang tax DEMO, hold tanpa reserve atau K-PRC-02.

## Calon penyimpanan versi

Inventaris lengkap: `LOCAL024_PUBLICATION_CANDIDATES_2026-10-14.json`. Sumber dari checkpoint writer/lookup/scaffold/build/guard serta hash saat pemeriksaan, bukan `git add .`. Inventaris sebelum guard 108 berkas; tiga berkas source/helper/tes guard baru dan satu laporan guard menambah total menjadi **112 calon berkas**. Usulan dua commit terarah: LOCAL024 DEMO + laporan/inventaris (74), dan refactor build kompatibel (38). Belum ada commit/staging.

Kelompok existing: API/helper/tes 29; Operations/tes 51; kontrak/client/database 10; runner lokal 3; governance/runbook/laporan 13. Dua laporan/inventaris hari ini menambah dokumentasi. Metadata mencantumkan setiap path/SHA sehingga perbedaan dengan WIP lama dapat ditinjau.

**Delapan WIP lama wajib dikecualikan dan tetap cocok SHA:**

1. `09-runbooks/DEMO_IMPOR_PRODUCT_SKU_LOKAL.md`
2. `09-runbooks/LOCAL_CLIENT_REVIEW.md`
3. `apps/operations-web/next-env.d.ts`
4. `apps/public-web/next-env.d.ts`
5. `evidence/local-completion/DEMO_IMPOR_PRODUCT_SKU_2026-10-13.md`
6. `evidence/local-completion/acceptance-inventory.json`
7. `evidence/local-completion/change-manifest.json`
8. `evidence/local-completion/verification-summary.json`

Tidak ada unmerged path atau conflict marker pada calon berkas. Heuristik literal credential terhadap calon berkas tidak menemukan pola credential; isi match/rahasia tidak dicetak. Ini pemeriksaan terarah, bukan klaim audit keamanan penuh. Perubahan `DocumentNumberService` memakai format opsional; caller lama tanpa format mempertahankan representasi existing. Migration 000035 additive, tested di sintetis, tidak memberi izin migration UAT/usaha.

**Dikecualikan:** `.local/**`, `.next/**`, `dist`, dependency/cache/coverage/test-results/playwright-report, next-env WIP, tsbuildinfo/log, `.env`/credential, dump/volume/database data, raw token/cookie/response credential dan scratch script. Bukti mentah/screenshot/galeri tetap lokal. Ringkasan hasil serta SHA bukti yang aman ada pada inventaris; jangan mengunggah seluruh folder bukti mentah. Pengecualian generated: `packages/api-client/src/generated.ts` **harus ikut** karena merupakan client tracked yang disengaja; freshness sudah PASS pada tes kontrak 46, berbeda dari build/cache generated yang dikecualikan.

## Kesiapan dan CI

Layak diajukan untuk **commit/push checkpoint DEMO yang dibatasi dan mengakui gap di atas**, bukan publikasi “LOCAL024 selesai penuh”. Tetap memerlukan persetujuan owner terarah untuk kategori publikasi. Tidak ada push/merge/deploy/penutupan issue pada pemeriksaan ini. Tip remote belum diperbarui, sehingga fast-forward/CI remote terbaru belum dapat dinyatakan.

Workflow existing `local-milestone.yml` memang menerima push ke `feat/pricing-foundation`; tidak perlu membuat workflow/PR untuk memicu itu. CI memakai data sintetis, generate/freshness, lint/typecheck/coverage/build/E2E existing. **Native/browser LOCAL024 baru masih opt-in LOCAL024_RUN dan tidak dipanggil otomatis oleh test:postgres existing**; CI hijau nanti tidak menggantikan bukti lokal tersebut. CI/full workspace checks belum dijalankan untuk gabungan calon commit; hasil scoped PASS tidak menjamin seluruh CI. Perubahan CI atau perluasan kampanye tidak dilakukan di sini.

Bukti existing yang diverifikasi file/hasilnya tanpa menjalankan ulang: native 41, batas halaman 7, kontrak API 46, UI refactor 90; browser Operations PASS/8 kelompok/3 viewport Axe 0; recovery PASS 87 tabel. Tambahan guard terarah setelah koordinasi: unit 8, browser nyata 6 kelompok/Axe dialog0 dan build produksi baru PASS/36 static pages. Tambahan lama: cart 30/9 browser, input 39, demo calculation 15, formatter 10, approved calculation 23, migration 7 dan reader 15 (kampanye browser lama excluded). Angka tidak dijumlahkan menjadi skor produk atau klaim seluruh PRD.

Tidak ada blocker baru secret/konflik/kepemilikan pada inventaris source. Guard context-switch sudah ditutup; batas native precision/dependency tetap dicatat sebelum penerimaan LOCAL024 penuh. Pemeriksaan penutupan awal tidak menjalankan kampanye; tambahan implementasi/QA guard dilakukan kemudian atas koordinasi parent, sesuai laporan guard. Seluruh data/akun/izin UAT dan relay tetap dipertahankan.

Kuota terakhir pada penutupan ini: mingguan 40% terpakai / **60% tersisa**; batas lima jam tidak tersedia. Tidak menjalankan kampanye ulang, membeli kredit atau memakai reset.
