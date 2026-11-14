# Harga manual gabungan — provider, F0-B, draf, HTTP, browser dan pemulihan

Tahap lokal SB-01–SB-06 sudah menghasilkan konfigurasi batas gabungan, proposal immutable, serta penerapan harga pada DRAFT sintetis melalui API dan tampilan. **Ini belum penutupan seluruh LOCAL023/LOCAL025 atau aplikasi toko. Progres tetap 52,25% pada LOCAL-DENOMINATOR-v1 (100 poin, 42 paket).**

Keputusan owner dan dasar kontrak: `00-governance/SALES_COMBINED_ALLOWANCE_OWNER_DECISION_2026-10-15.md`, lima keputusan pada `SALES_MANUAL_BINDING_OWNER_DECISION_2026-10-15.md`, K-PRC-02, BR-03.03–03.05 dan BR-04.09. Persetujuan gabungan diterima dari parent dengan pesan owner 15 Oktober 2026 pukul 13:31/13:32 WIB; tidak ada persetujuan ulang yang diminta. Pemetaan HTTP dijelaskan dalam `00-governance/SALES_MANUAL_HTTP_CONTRACT_2026-10-15.md`.

## Perubahan dan batas otoritas

- Satu allowance IDR per baris mencakup penurunan harga untuk seluruh kuantitas, diskon baris, dan alokasi diskon nota. Konfigurasi efektif memakai nilai terkecil dari company/branch/role/user; tanpa konfigurasi nol. Kenaikan harga di atas sumber canonical ditolak karena tidak ada allowance kenaikan yang disahkan pada konfigurasi ini.
- Migration `000037` menambahkan konfigurasi `sales_manual_limits`; nilainya immutable dan hanya aktivasi/penonaktifan melalui F0-B yang sah. Migration `000038` menambahkan proposal serta aplikasi harga immutable. Index pasangan company/id pada `approval_actions` hanya memungkinkan FK tenant-safe; engine dan keputusan core F0-B tidak diubah.
- Harga di bawah minimum setelah seluruh diskon membutuhkan checker independen dan izin khusus, di samping batas normal. Maker tidak boleh menyetujui sendiri walaupun mempunyai role checker. Konfigurasi berubah, alasan berubah, sumber harga berubah, order berubah, scope/izin/DENY atau sesi berubah menyebabkan pemeriksaan ulang/penolakan.
- Penerapan membaca kembali proposal canonical dari ID dalam transaksi, mengunci order/sumber/konfigurasi terkait, menaikkan versi order sekali, memperbarui nominal canonical, serta menyimpan hubungan persetujuan, audit, outbox dan receipt atomik. UUID baris tetap terikat versi order nyata. Snapshot dari payload klien tidak menjadi otoritas.
- Diskon baris dan nota tersimpan terpisah dalam snapshot immutable; jumlahnya masuk kolom diskon baris canonical. `sales_order_adjustments` tidak ditambah pada tahap ini. Pembaca konteks hanya mengembalikan rincian dari aplikasi yang cocok dengan versi draf, dan menolak diskon tanpa bukti rincian.
- API dan UI kasir menyembunyikan minimum, nominal batas dan sumber privat. Alasan serta catatan tetap diperiksa. Lampiran wajib tidak dapat dilewati; provider berkas default yang belum tersedia tetap menolak.
- Runtime produksi tetap tertutup. Tidak ada angka, role/grant, akun, data usaha atau UAT yang diaktifkan. Positive grant hanya fixture pada PostgreSQL fresh disposable. Tidak ada efek stok, reservasi atau pembayaran; respons tetap `usable_for_sale=false`, `final_authorized_price=null`.

## Bukti pengujian

Semua path di bawah relatif terhadap checkout. Bukti FAIL awal dipertahankan; PASS checkpoint tidak dianggap sebagai satu kampanye penuh yang hijau.

| Pemeriksaan | Hasil dan bukti |
| --- | --- |
| Perhitungan batas gabungan | 9 unit PASS, `.local/sales-combined-allowance-unit.json` |
| Konfigurasi/F0-B/provider | 14 native PASS, `.local/local024-native/20261015065156694_a0e23a/`; 88 tabel/37 migrasi. Setelah itu ditambah company advisory lock; jalur create/activate/resolve/deactivate dengan lock baru dilalui native harga berikutnya. Versi sebelum lock diarsip di `.local/`. |
| Proposal dan penerapan | 28 kasus unik terliput: 27 PASS pada `20261015072513458_42c13a`, lalu 1 PASS/27 skipped pada `20261015073132246_d539f0`. Kegagalan awal berasal dari fixture konteks yang melanggar FK counter/gudang sebelum service; diperbaiki dengan counter kedua yang sah. 90 tabel/38 migrasi. |
| HTTP nyata | 10 kasus unik terliput: 6 PASS pada `20261015074417920_b25c66`, 1 PASS terarah pada `20261015074558149_0a2ef8`, 3 PASS terarah pada `20261015080200245_c3f915`. Wiring fixture awal gagal sebelum semua kasus; assertion envelope F0-B kemudian diperbaiki ke field `approval.status`. |
| Browser penerapan biasa | Checkpoint valid pada `20261015075014739_787d48`: login asli, pilih nomor draf, input koma, proposal, apply, DB versi 2/harga 9.50, reload. Axe desktop dan ponsel: 0 temuan, tanpa overflow. Kampanye keseluruhan awal FAIL pada pemilihan ulang draf setelah pemeriksa selesai; bukti ini tidak disebut full PASS. |
| Browser pemeriksaan independen | PASS terarah pada `20261015075352937_e2cbb4`: maker meminta, checker login terpisah dan APPROVE melalui UI existing, maker memilih/memuat draf dan melihat 8.00. Kunci editor memakai identitas sesi/konteks, bukan seluruh metadata versi sesi. |
| Browser negatif | PASS terarah pada `20261015075821739_2af26b`: order diubah lewat writer canonical sebelum apply, serta izin dicabut setelah layar terbuka. Tidak ada aplikasi harga tambahan/proposal baru; audit penolakan tetap dipertahankan. Axe layar penolakan: 0 temuan. |
| Pemulihan/restart | PASS 1 skenario/9 checkpoint pada `20261015080007097_cf6d5b`: dump dibaca ulang dan SHA cocok, restore ke target baru, seluruh 90 fingerprint tabel dan 38 migration cocok, postmaster start-time berubah, pool/service baru, replay stabil, request F0-B menunggu dilanjutkan, proposal belum diterapkan dilanjutkan, nomor dokumen berikutnya berlanjut dan seluruh sumber tetap utuh. Percobaan `20261015075525601_95f538` dipertahankan: 7 checkpoint valid, lalu assertion nomor dokumen fixture diperbaiki agar membaca urutan canonical. |
| Kontrak dan tipe | OpenAPI lint PASS; 17 tes kontrak existing terkait PASS pada `.local/sales-manual-contract-tests.json`, termasuk generated client byte-for-byte. Typecheck API, klien dan tes tahap ini PASS. Penyesuaian akhir tes hanya tipe TypeScript/alias export Axe yang sama; kasus runtime valid tidak diulang. |
| Build/analisis statis | Build salinan Operations PASS, `.local/pos-operations-build/20261015080353273/result.json`; rute `/sales/manual-pricing` masuk build. ESLint berkas tahap ini: 0 error; generated client diabaikan sesuai konfigurasi lint dan diperiksa lewat freshness/typecheck. `git diff --check` PASS. |

Kasus native mencakup default nol, limit paling kecil/efektivitas, independensi, permission terpisah, cakupan, stale sumber/alasan/konfigurasi/order, sesi dicabut/DENY, payload palsu, seluruh baris order, minimum sesudah diskon, pembulatan exact, fault audit/outbox/idempotency, rollback, dua writer bersaing dan replay sesudah edit berikutnya. Bukti mentah mencatat audit penolakan F0-B sebagai efek yang memang sah, bukan menghapusnya untuk membuat assertion nol-perubahan.

Seluruh kampanye berat berjalan bergantian. Container hanya loopback, memakai image terpasang tanpa pull, dan dihentikan oleh runner sesudah pengujian. API/Next/Chromium milik pengujian ditutup; container, volume dan bukti dipertahankan. PostgreSQL restart dapat mengganti port acak: runner menginspeksi ulang container owned yang sama sebelum membuka pool baru. Tidak ada restore ke database aktif.

## Status penerimaan

| Status | Batas penerimaan |
| --- | --- |
| Selesai diuji pada tahap ini | Batas gabungan, provider konfigurasi dan F0-B, proposal/aplikasi DRAFT, HTTP, alur browser di atas, pengujian negatif serta pemulihan skema 38/90 tabel. |
| Sedang dikerjakan | Paket LOCAL023/LOCAL025 keseluruhan. Harga DRAFT bukan otorisasi/konfirmasi/posting penjualan final. Penutupan paket belum diberikan. |
| Tertahan konfigurasi/keputusan | Policy berkas usaha dan verifier/scan nyata yang saat ini unavailable. Dampaknya: alasan yang wajib lampiran belum bisa digunakan end-to-end. Rekomendasi: tentukan policy berkas dan runtime pemeriksa lokal sebelum mengaktifkan jalur tersebut; jangan memilih batas/MIME/hasil scan secara diam-diam. Penetapan angka/grant usaha/UAT membutuhkan izin spesifik terpisah. |
| Belum dimulai atau belum diuji pada tahap ini | UI pengelolaan batas/target company-branch-role-user; browser khusus diskon invoice dengan banyak baris; browser tema gelap; jaringan lokal lintas komputer; lampiran aktual; konfirmasi/stock/credit/posting/invoice/uang/delivery/retur penuh. Bukti historis modul lain tetap berlaku dalam cakupannya sendiri. |

Inventaris 315 ID dan laporan pembobotan sebelumnya dipertahankan, bukan ditimpa dengan klaim selesai. Semua 61 berkas baseline `.local/SALES_COMBINED_BEFORE_2026-10-15.json` tetap SHA cocok. HEAD tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, branch `feat/pricing-foundation`, staging kosong. Tidak ada commit/push/CI baru, merge, deploy, hosting/domain, tunnel, firewall, token, akses permanen atau aktivasi relay.

## Hasil yang dapat ditinjau dan kelanjutan

Galeri: `.local/REVIEW_HARGA_MANUAL_GABUNGAN_2026-10-15.html`. Panduan operator dan perintah lokal: `09-runbooks/REVIEW_HARGA_MANUAL_GABUNGAN_LOKAL.md`. Keduanya menggunakan data sintetis dan dapat ditampilkan langsung di komputer pengguna atau berbagi layar. Tidak ada akun atau data dibagikan otomatis.

Daftar lengkap berkas tahap ini dan SHA berada dalam JSON pendamping. Berkas utama meliputi migration 37/38; kalkulasi, service, adapter, controller dan workspace Sales manual; registrasi SalesModule; fixture/tes/runner; halaman Operations `sales/manual-pricing`; navigasi; OpenAPI serta generated client; keputusan owner dan kontrak/panduan ini. Seluruh WIP sebelumnya tetap dilindungi.

Irisan aman berikutnya: UI pengelolaan konfigurasi beserta pilihan target yang dibatasi izin/scope dan bukti browser; setelah itu perluasan pengujian diskon banyak baris serta keputusan berkas nyata. Ini adalah rekomendasi kelanjutan, bukan alasan untuk menaikkan progres atau membuka transaksi usaha.
