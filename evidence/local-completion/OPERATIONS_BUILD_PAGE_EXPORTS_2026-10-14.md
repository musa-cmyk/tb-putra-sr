# Perbaikan ekspor halaman — build produksi Operations

Status: **selesai diuji untuk perbaikan teknis ini**. Build produksi yang sebelumnya gagal pada 12 halaman sekarang PASS. Ini bukan penerimaan penuh PRD/LOCAL024, bukan deploy, dan tidak menaikkan baseline penerimaan 49,25%.

Checkout `pricing-foundation`, branch `feat/pricing-foundation`, HEAD tetap `80353fa7c691a208106317676aa8fc81b237b14e`. Instruksi parent mengizinkan diagnosis/perbaikan kompatibel atas baseline clean, dengan seluruh WIP LOCAL024 dilindungi. PRD bagian 15–16, AGENTS root/Operations dan panduan Next.js lokal `page.md` diperiksa sebelum perubahan.

## Kepemilikan dan daftar 12 halaman

Seluruh halaman pada tabel **tracked baseline, tidak berbeda dari HEAD saat inspeksi, bukan WIP terlindungi**. Empat subroute transfer dan sembilan tes yang mengimpor komponen tersebut juga baseline clean. Sebelum edit, semua 74 entri checkpoint LOCAL024 cocok SHA; pemeriksaan proses tidak menemukan editor/build proyek lain. Rencana/SHA sebelum perubahan: `.local/OPERATIONS_BUILD_PAGE_EXPORTS_PLAN_2026-10-14.md` dan `.local/OPERATIONS_BUILD_PAGE_EXPORTS_BEFORE_2026-10-14.json`.

Prefix halaman/modul: `apps/operations-web/app/`.

| Path halaman | Ekspor ditolak | Modul pendamping di folder yang sama |
| --- | --- | --- |
| `approvals/[approvalId]/page.tsx` | `ApprovalDetailContent` | `approval-detail-workspace.tsx` |
| `approvals/page.tsx` | `ApprovalInboxContent` | `approval-inbox-workspace.tsx` |
| `inventory/adjustments/[adjustmentId]/page.tsx` | `StockAdjustmentDetailContent` | `adjustment-detail-workspace.tsx` |
| `inventory/adjustments/page.tsx` | `StockAdjustmentListContent` | `adjustment-list-workspace.tsx` |
| `inventory/ledger/page.tsx` | `StockLedgerContent` | `ledger-workspace.tsx` |
| `inventory/opname/[opnameId]/page.tsx` | `StockOpnameDetailContent` | `opname-detail-workspace.tsx` |
| `inventory/opname/page.tsx` | `StockOpnameListContent` | `opname-list-workspace.tsx` |
| `inventory/stock/page.tsx` | `CurrentStockContent` | `stock-workspace.tsx` |
| `inventory/transfers/[transferId]/page.tsx` | `StockTransferDetailContent` | `transfer-detail-workspace.tsx` |
| `inventory/transfers/page.tsx` | `StockTransferListContent` | `transfer-list-workspace.tsx` |
| `master/products/page.tsx` | `ProductListContent` | `product-list-workspace.tsx` |
| `master/reference/page.tsx` | `ReferenceMasterContent` | `reference-workspace.tsx` |

Isi setiap halaman lama disalin identik ke pendamping. **12/12 SHA pendamping sama dengan halaman sebelum perubahan**. Entry `page.tsx` tetap client route dan hanya meneruskan default export. Halaman tidak dihapus. Semua Protected/AppHeader, hook params/searchParams, Suspense, filter, form, API command, state, idempotensi dan optimistic concurrency tetap dalam isi original tersebut.

Import pada empat subroute transfer `complete`, `discrepancy`, `dispatch`, `receive` diarahkan ke pendamping detail. Import pada sembilan tes existing mengikuti perpindahan yang sama; assertion tidak dilonggarkan. Total **37 source/test**: 12 entry halaman, 12 pendamping, 4 subroute, 9 tes; ditambah laporan ini. Manifest final dengan SHA ada di `.local/OPERATIONS_BUILD_PAGE_EXPORTS_CHECKPOINT_2026-10-14.json`.

## Pembuktian

1. **90/90 tes UI PASS**, sembilan berkas, dijalankan tanpa paralel antar berkas. Approval 12, adjustment 9, ledger 5, opname 11, stock 5, transfer 29, inventory workspace 10, product 5, reference 4. Bukti `.local/OPERATIONS_BUILD_PAGE_EXPORTS_UI_TESTS_2026-10-14.json`. Cakupan existing mencakup izin, konteks, state/read-only, konflik versi, field validation, command dan idempotensi.
2. **ESLint 37 berkas terkait PASS**.
3. **Build produksi Next.js 16.3.8 webpack PASS**, exit 0, satu pekerja. Kompilasi, pemeriksaan TypeScript dan prerender **36/36** selesai. Bukti `.local/pos-operations-build/20261014141604096/result.json` dan `build-output.txt`. Build mencakup `/pos`, halaman approval/master/inventory dan subroute transfer.
4. **Seluruh 74 entri checkpoint sebelumnya tetap cocok SHA** setelah perbaikan, termasuk original WIP 25 dan implementasi LOCAL024. HEAD/staging tetap; tidak ada proses build proyek tertinggal.

Build memakai helper existing pada salinan terisolasi tanpa `.env`, `.next` bisnis atau next-env WIP. Dependency terpasang dipakai melalui junction; tidak ada instalasi/pull image. Guard kapasitas build mencatat estimasi tambahan 3 GiB sebelum build dan reserve sistem 1 GiB, pemantauan commit/disk, serta tidak menghentikan build karena kapasitas. Ini sampling/anggaran fase, bukan klaim peak universal.

Tidak mengulang kampanye database/browser LOCAL024 yang sudah valid. Bukti sebelumnya tetap: 41 native, 7 unit batas halaman, 46 kontrak API, satu kampanye browser Operations/8 kelompok alur/3 viewport serta recovery terpisah. Halaman kasir, API, grant/resolver, perhitungan, migration 000035, data/izin UAT, database/ledger, kontrak bisnis dan galeri klien tidak diubah pada tahap ini.

## Menjalankan ulang bila diperlukan

```powershell
Set-Location 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\prepare-pos-operations.mjs
```

Helper menyiapkan salinan sumber dan membangun Operations, lalu menyimpan direktori output pada `.local/pos-operations-build-current.json`. Hasil build ini belum dijalankan sebagai server atau disebarkan. Untuk bukti browser sebelumnya, tetap gunakan galeri `.local/review-local024-operations.html` dan panduan terkait; panduan tersebut merekam kondisi pada tahap historis sebelum perbaikan build ini.

Tidak ada blocker baru untuk refactor ini. Penerimaan seluruh toko, fitur POS di luar DRAFT terbatas, konfigurasi usaha dan review klien tetap mengikuti matriks/gate sebelumnya. Tidak ada commit/push/merge/deploy, perubahan firewall/domain, aktivasi relay atau mutasi UAT.

Kuota akhir: mingguan 39% terpakai / **61% tersisa**; batas lima jam dan biaya/kredit per tahap tidak tersedia dari alat. Tidak memakai reset atau layanan berbayar baru.
