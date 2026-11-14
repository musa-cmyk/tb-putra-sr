# LOCAL-024: pencocokan acuan dan editor sementara

14 Oktober 2026. Basis `80353fa7c691a208106317676aa8fc81b237b14e`, branch `feat/pricing-foundation`. Persetujuan bersyarat owner Sentinel_10714ffc2f0c81918a3c3cf62c31ea13, konfirmasi Sentinel_597fe078275c8191b9edc41f3ab9574c: PRD/dokumen existing diikuti; usulan hanya celah yang belum diatur. Tidak ada izin mengubah aturan eksplisit secara diam-diam.

## Pencocokan dahulu dan konflik yang ditahan

Sepuluh klausul dicocokkan pada `.local/PENCOCOKAN_LOCAL024_DENGAN_ACUAN_2026-10-14.md`. Cart/scan/hold/resume, identitas, server pricing/snapshot, role/scope, idempotensi/CAS dan audit sudah diatur. **Kode writer yang belum tersedia bukan berarti aturannya belum ada.** K-PRC-02, DEC-001/002/010/011 dan F1-A barcode/UOM tidak diminta ulang.

Konflik eksplisit: [Lock API CMD-01](<../../05-api/06-Lock API v0.1 TB Putra SR.md#cmd-01-create-sales-order>) baris327 mewajibkan server menghitung semua total dan baris336 mengembalikan totals; [Lock Database](<../../04-database/05-Lock Database v0.1 TB Putra SR.md#sales_orders>) baris1047/1051 serta sales_order_items baris1084 mewajibkan nominal tidak null. Migration000031 baris12/41 menerapkan NOT NULL. Usulan menyimpan incomplete Sales dengan null total bertentangan dengan itu. Tidak dibuat migration/reader nullable, nilai nol buatan, writer alternatif atau tabel cart persisted untuk memutar aturan.

Hold tanpa reservasi sudah diatur PRD-INV-004 (PRD:244), BR-04.02 dan BR-06.05. Harga server/ketelitian bukan harga client; resolver usable_for_sale=false tetap. Manual override/approval Sales, tax/rate/rounding/discount allocation final, cash/credit/costing/nomor invoice tidak dipilih otomatis. Draft server/confirm/post/payment/delivery tetap tertutup.

Pilihan minimal untuk parent/owner: (1) ikuti CMD-01 yang ada—save hanya ketika seluruh parameter perhitungan dan total server dapat ditentukan sah; konfigurasi belum ada menolak save, atau (2) sahkan perubahan eksplisit terbatas CMD-01/schema untuk incomplete DRAFT. Opsi kedua membutuhkan keputusan yang menyebut pengecualian total wajib, bukan tafsir atas persetujuan bersyarat. Rekomendasi sekarang mengikuti existing sambil menuntaskan bagian editor independen.

## Bagian independen yang selesai diuji

Komponen dan model cart sementara menggunakan exact BigInt untuk qty/UOM conversion, menjaga ref lokal baris, menolak precision/overflow/inexact base quantity, mempertahankan barcode trim-only/nol depan, meminta pilihan satuan/baris bila ambigu, menampilkan warning stok, clear dengan konfirmasi dan membersihkan state ketika context/session/projection berubah. Model tidak menghasilkan UUID Sales, grand_total, snapshot harga sah atau reserve/ledger. Data opsi pada tahap ini sintetis; pemeriksaan input lokal **bukan otorisasi API**.

Komponen default disabled, hanya review sintetis yang memasok context/options. Belum dipasang pada route `/pos` atau navigasi aplikasi. Tidak ada request API atau localStorage/sessionStorage; Simpan/Hold dan Konfirmasi/Bayar disabled. Preview offline membundel komponen source yang sama, bukan gambar buatan sebagai pengganti implementasi.

| Bukti | Hasil dan batas |
|---|---|
| Unit/model/interaksi | **30 PASS, 0 FAIL, 0 SKIP**, `.local/local024-cart-unit.json`; kasus negative/decimal/scan/context/UI, bukan 20 gate writer |
| TypeScript terarah | PASS untuk source baru, helper fixture, tests dan dependency; tidak menjalankan build seluruh proyek |
| Lint source/tes | PASS pada lima berkas TypeScript/TSX terkait |
| Browser offline | **9 PASS**, `.local/local024-cart-preview/2026-10-14T05-52-06-832Z/evidence.json` |
| Browser input/keyboard | Scan -> qty -> invalid/recovery -> pilihan unit -> clear batal/setuju -> context baru/tertutup; fokus scan sah |
| Layout/Axe | 360/820/1024, tiga Axe tanpa pelanggaran, tanpa overflow horizontal; gambar360/1024 diperiksa visual |
| Jaringan/storage/error | fetch/XHR/WebSocket/storage semuanya0; request tak terduga0; page error0 |
| Resource | Minimum Available yang disampel sekitar8,18 GiB, max committed27%; bukan bukti puncak instan atau injeksi OOM. Browser milik run ditutup |

Lint runner awal menemukan deklarasi global browser pada callback Playwright; diperbaiki dengan deklarasi globals lint saja tanpa mengubah logika/source editor. Syntax/lint runner final diperiksa terpisah; browser yang sudah lulus tidak diulang untuk perubahan komentar tersebut. Format berkas baru diperiksa, tanpa memformat WIP lama.

## Berkas dan cara review

Berkas baru: `apps/operations-web/app/pos/cart-state.ts`, `cart-editor.tsx`, `cart-editor.module.css`; `apps/operations-web/test/pos-cart-state.test.ts`, `pos-cart-editor.test.tsx`, `test/helpers/pos-cart-fixture.ts`; `tools/local-review/verify-temporary-sales-cart.mjs`; laporan ini dan [panduan review](../../09-runbooks/REVIEW_KERANJANG_SEMENTARA_LOCAL024.md).

Preview standalone `.local/review-local024-cart.html` adalah salinan byte sama dari hasil browser; buka lewat File Explorer atau berbagi layar manual. Source hash/folder/hasil/manifest WIP disimpan pada checkpoint akhir `.local/LOCAL024_CHECKPOINT_2026-10-14.json`. Tidak ada upload/push gambar, data/akun, hosting, tunnel, instalasi, perubahan firewall/network/OS atau restart relay.

## Batas penerimaan

L024-AC-003/004/005/009/010/018 memiliki bukti **subset editor sementara**. Tidak ada penerimaan untuk server save/hold/resume canonical, scope/permission API, idempotensi/CAS database, audit/outbox bisnis atau recovery baru. Seluruh 20 kasus rancangan v0.1 belum dijalankan sebagai campaign backend. Tidak menganggap label context/fixture sebagai akun/session bisnis asli.

Delapan WIP dilindungi harus tetap SHA-256 cocok; berkas source baru ini terpisah dan belum commit/push. Tidak mengubah DB UAT/retained, transaksi final, account/grant/reason/policy usaha, main atau deployment. Tidak memakai hasil CI stok sebagai bukti source cart baru. PackageLOCAL-024 belum diterima penuh (3 poin, faktor0); estimasi seluruh toko tetap **49,25%**, 43,5 poin selesai diuji dari denominator100/42 paket.
