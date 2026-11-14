# LOCAL-024: total lengkap mengikuti PRD dan validasi input

14 Oktober 2026. Basis `80353fa7c691a208106317676aa8fc81b237b14e`. Owner memilih total lengkap sesuai PRD/CMD-01 (Sentinel_04f5d155d4588191bab9a6b417ea5aae), mengoreksi PRD (Sentinel_49b89b591e7c8191a7d6606bc23b3b61), dan menegaskan baca acuan sebelum setiap langkah (Sentinel_1a6448d483188191a9e3324b72334793).

## Keputusan dan dasar langkah

Pengecualian null pada rancangan v0.1 tidak diterapkan. Lock API CMD-01:327/336, AC-CMD-01-01, Lock Database sales_orders/items dan migrasi000031 tetap mewajibkan total lengkap server/NOT NULL. Writer/create/save/hold belum dibuka; bukan karena mempertimbangkan pengecualian lagi, melainkan konfigurasi perhitungan lengkap belum mempunyai dasar terpilih.

Penelusuran sebelum langkah calculator: PRD-SAL-004, CFG-11, BR-00.09, BR-03.01..07, record K-PRC-01/02, tabel nomor dokumen, demo pajak existing, fixture Sales baca dan primitive Purchasing. Rincian sumber/baris/status: `.local/SUMBER_PERHITUNGAN_LOCAL024_2026-10-14.md`.

Pajak memakai profil/rate efektif dan snapshot; diskon baris lalu invoice proporsional sudah locked. Inclusive/exclusive, cara/ketelitian/titik rounding dan residual alokasi belum dipilih untuk Sales demo. Demo lama membandingkan opsi latihan; fixture Sales read memberi snapshot, bukan calculator/configuration. TAX EXPLICIT_AMOUNT Purchasing tidak diambil menjadi aturan Sales. Format nomor draft/sequence dan event baru juga tidak diarang.

Pertanyaan minimal untuk owner/Finance adalah memilih **satu profil contoh pajak/pembulatan untuk Sales demo** dari opsi yang sudah tersedia. Ini menentukan total tagihan, tanpa menetapkan pajak usaha. Format nomor order demo serta binding/provider kalkulasi tetap dicatat sebagai prerequisite save. Tidak meminta ulang K-PRC-02/hold tanpa reservasi.

## Tahap independen validasi input CMD-01

Sebelum menulis tahap ini, bagian PRD-SAL-001..004, API CMD-01/input/conventions, K-PRC-02 safe boundary dibaca. Sebelum tes, AC-CMD-01-01..04 dan PRD terkait dibaca kembali secara terarah, tanpa fullaudit.

`apps/api/src/modules/sales/sales-draft-input.ts` menyiapkan whitelist syntax sesuai CMD-01: qty string exact, SKU/unit UUID, branch/counter POS, customer opsional, intent PICKUP/DELIVERY, caller trace. Tolak field total/actor/company/price server/rate/rounding dan tambahan line yang tidak disebut CMD-01. Jangan menganggap valid syntax sebagai izin transaksi.

Harga manual valid syntax tetap unavailable pada parser POS karena binding Sales belum tersedia; tidak mengubah K-PRC-02. Non-empty adjustments unavailable; kosong/absen tidak menetapkan tax/discount/fee0. Modul tidak menghasilkan total/document_no/status/receipt/approval/reservation. SalesModule/controller/OpenAPI/database tidak diubah; endpoint writer tidak dipasang.

| Bukti | Hasil |
|---|---|
| `apps/api/test/security/sales-draft-input.schema.test.ts` | **39 PASS, 0 FAIL, 0 SKIP**; syntax/boundary/context equality, bukan role/scope API atau campaign backend |
| Focused TypeScript | PASS; source/tes/dependency dengan noEmit, tidak mengubah next-env/tsbuildinfo |
| Lint/format dua berkas | PASS |
| Data/DB | Data sintetis; tidak membuka API/database atau menjalankan migration |
| Cart existing tahap sebelumnya | Source/bukti30 unit +9 browser dipertahankan; tidak diuji ulang tanpa perubahan |

Laporan unit: `.local/local024-cmd01-input-unit.json`. Manifest/keputusan/status akhir: `.local/LOCAL024_TOTALS_PRD_CHECKPOINT_2026-10-14.json`. Dua berkas source/tes dan laporan tahap ini merupakan tambahan baru; delapan WIP lama dan sembilan deliverable cart harus tetap hash sama.

## Batas dan lanjutan

Belum diuji/diterima: calculator Sales, fresh authorization API, canonical reference checks, price/tax lineage, numbering, atomic create/audit/outbox/idempotency/CAS, persisted hold/resume dan recovery. Tidak memakai snapshot reader/hasil unit untuk mengklaim alur tersebut selesai. Semua20 gate rancangan backend tetap NOT_RUN.

Tidak ada pajak/tarif/pembulatan/alokasi/nomor/event/role usaha baru, database UAT/retained mutation, instalasi/perubahan OS/jaringan, relay, commit/push/merge/deploy atau transaksi final. LOCAL-024 tetap3 poin/faktor0; estimasi seluruh toko **49,25%** /43,5 poin selesai diuji, denominator100/42.
