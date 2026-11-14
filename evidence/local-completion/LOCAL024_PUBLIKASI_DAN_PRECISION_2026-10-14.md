# LOCAL024 — publikasi checkpoint dan konversi tidak eksak

Status: **checkpoint dipublikasikan, CI hijau, pengujian precision lokal lulus**. Ini belum penerimaan penuh LOCAL024 atau seluruh toko. Baseline penerimaan tetap **49,25%**; daftar penerimaan lama tidak diubah.

## Publikasi yang disetujui

Repository `musa-cmyk/tb-putra-sr`, branch `feat/pricing-foundation`, basis `80353fa7c691a208106317676aa8fc81b237b14e`.

Persetujuan owner: pertanyaan `Sentinel_6ea285ee1e4881919e515b4bdc7b7682`, jawaban `Sentinel_eadf356b25508191a51d9da4566f4b24`, 14 Oktober 2026 23:12:03 UTC. Cakupan: 112 berkas checkpoint, delapan WIP lama dikecualikan, CI existing dan perbaikan kecil terkait; tanpa merge atau deploy.

| Commit | Isi | Berkas |
| --- | --- | ---: |
| `6646ce0ed966671facdd14097b02e4d14972dca7` | DRAFT kasir DEMO, lookup Sales, penjagaan perpindahan konteks, kontrak, migration 000035, tes dan panduan | 74 |
| `bcbb2e02062bd32e87914fe893d98ec59ae14780` | Pemisahan ekspor 12 halaman Operations agar build Next.js valid, import pemakai dan bukti | 38 |

Manifest `LOCAL024_PUBLICATION_CANDIDATES_2026-10-14.json` diperiksa sebelum commit: 112/112 hash cocok, delapan WIP lama cocok, staging kosong. Hanya daftar eksplisit yang di-stage. Perapian format pada 35 calon berkas dilakukan untuk CI. Setelah perapian, **12/12 isi modul pendamping sama dengan source halaman awal setelah normalisasi Prettier**. Pemeriksaan pola rahasia/path keluaran tidak menemukan temuan; ini pemeriksaan terarah, bukan audit keamanan menyeluruh. `.local`, kredensial, dump, data/akun usaha, cache/build dan next-env WIP tidak ikut publikasi. Klien API generated yang menjadi source kontrak memang termasuk.

Percobaan staging awal terhalang izin penulisan object database Git pada sandbox. Eskalasi yang menyebut cakupan persetujuan owner berhasil; commit dan push normal berhasil. Tidak ada reset, force push, penolakan auto-review, mutasi remote yang tidak pasti, PR baru, atau push ulang.

## CI pada SHA yang dipublikasikan

[Run 38653289729](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38653289729), job `116156999714`, workflow existing `.github/workflows/local-milestone.yml`, event `push`, SHA `bcbb2e02062bd32e87914fe893d98ec59ae14780`. Metadata terminal diverifikasi 23:52:16 UTC: **completed / success**, seluruh job sukses, tanpa commit perbaikan CI.

- PostgreSQL: **340 tes lulus**, 18 berkas.
- Cakupan: **1.226 tes lulus**, 113 berkas; **651 tes / 34 berkas dilewati**, sehingga tidak dihitung sebagai bukti eksekusi.
- Browser end-to-end: **128 lulus**, satu pekerja, tanpa retry; durasi 10,4 menit.
- Instalasi frozen lockfile, release schema, OpenAPI lint/generate/freshness, format, lint, typecheck, audit produksi, build workspace, Chromium serta isolasi/publikasi data sintetis lulus.

Angka di atas adalah hasil tiap tahap, bukan penjumlahan kasus unik lintas tahap atau nilai penerimaan produk. CI ini tidak menjalankan kampanye LOCAL024 native/browser opt-in. Bukti browser LOCAL024 sebelumnya tetap pada laporan lookup dan context guard. Bukti metadata aman: `.local/github-ci-bcbb2e02062bd32e87914fe893d98ec59ae14780.json`.

## Penutupan kasus konversi native yang sebelumnya belum terbukti

ID: **L024-AC-005, DEC-F1A-04, L024-WR-02, L024-LKP-01..04**, dengan quantity canonical `numeric(19,4)` dan faktor delapan desimal. Pengujian mengikuti aturan exact yang sudah ada; tidak menambahkan pembulatan atau kebijakan usaha.

Setelah CI hijau, helper fixture diberi opsi faktor sintetis; default lama `2.00000000` dipertahankan. Unit alternatif LENGTH berskala empat dengan faktor **`0.33333333`** dibuat melalui proposal dan persetujuan canonical oleh checker yang berbeda dari maker. Harga latihan efektif disiapkan melalui alur persetujuan harga. Kasir tetap hanya memiliki `sales.order.create/read/update`, tanpa penambahan Master/Inventory/Audit.

| Jumlah satuan alternatif | Hasil dasar exact sebelum batas empat desimal | Hasil |
| --- | --- | --- |
| `0.0001` | `0.000033333333` | ditolak `STATE_CONFLICT` |
| `0.0003` | `0.000099999999` | ditolak `STATE_CONFLICT` |
| `0.3333` | `0.111099998889` | ditolak `STATE_CONFLICT` |
| `10000.0000` | dapat disimpan sebagai `3333.3333` | DRAFT tersimpan; faktor pecahan tetap sama |

**7 tes baru dan 15 regresi lookup, total 22/22 lulus**, tanpa tes gagal/dilewati pada kampanye ini. Uji baru mencakup:

1. Dependency unit/harga efektif tersedia dan grant kasir tetap terbatas.
2. Tiga create dua baris, dengan baris valid sebelum baris tidak eksak. Masing-masing ditolak dua kali menggunakan key yang sama. Snapshot isi **seluruh 87 tabel** sama sebelum/sesudah setiap penolakan: header, item, nomor/period/alokasi, idempotensi/receipt, audit, outbox, ledger, balance dan reservation tercakup.
3. Kontrol eksak pada faktor pecahan yang sama berhasil, `DRAFT/NOT_STARTED`, tanpa perubahan stok/reservasi.
4. Update tidak eksak ditolak dua kali; seluruh tabel dan versi draf lama tetap utuh. Koreksi eksak dengan key yang sama berhasil; replay tidak menambah perubahan.
5. Key create yang sempat ditolak dapat digunakan untuk koreksi eksak, lalu replay menghasilkan satu order yang sama.

Runner memvalidasi purpose/run/nama database loopback sebelum migrasi. Target baru `20261014235033378_befc75` memakai image PostgreSQL 17.9 existing tanpa pull. Container sudah berhenti; volume dan bukti dipertahankan. Database UAT/aktif tidak disentuh. Tidak ada perubahan source perilaku aplikasi atau migrasi baru pada tahap precision; migration 000035 sudah berada pada checkpoint yang dipublikasikan.

Bukti lokal:

- `.local/local024-native/20261014235033378_befc75/runner.json` — PASS, exit 0, stopped true, sampling kapasitas.
- `.local/local024-native/20261014235033378_befc75/tests.json` — 22 lulus.
- `.local/local024-native/20261014235033378_befc75/precision-proof.json` — tujuh pembuktian dan hash snapshot.
- `.local/local024-precision-typecheck.log` — pemeriksaan tipe terarah lulus.
- `.local/local024-precision-lint.log` — lint terarah; hasil akhir dicatat pada checkpoint lokal.

## Menjalankan dan meninjau lokal

```powershell
Set-Location 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs precision
```

Perintah hanya menerima nama tahap, membuat target sintetis sendiri, dan tetap memakai guard kapasitas. Jangan mengarahkannya ke UAT atau database usaha. Panduan tampilan: `09-runbooks/REVIEW_KASIR_OPERATIONS_LOCAL024.md`; galeri lokal `.local/review-local024-operations.html` dapat dibuka pada komputer pengguna atau melalui berbagi layar. Galeri memakai bukti browser sintetis yang sudah direkam, bukan server transaksi yang dibiarkan berjalan. Tidak ada tunnel, hosting/domain atau perubahan firewall/jaringan.

## Batas penerimaan dan pekerjaan berikutnya

Publikasi/CI checkpoint dan kasus native konversi tidak eksak **selesai diuji**. Tes precision membuktikan service + PostgreSQL, bukan kampanye browser baru untuk faktor tersebut. Harga manual/diskon/fee penuh, confirm/post, pembayaran, fulfillment dan gate operasional lain belum diterima melalui laporan ini. Closure seluruh variasi precision/dependency serta seluruh gate LOCAL024 masih perlu direkonsiliasi terhadap daftar penerimaan; nilai parsial tidak diubah otomatis.

Perubahan lanjutan precision terdiri atas tiga berkas tes/helper/runner dan laporan ini; **belum di-commit atau dipush**. CI hijau merujuk tepat pada dua commit di atas. Delapan WIP lama tetap dilindungi. Tidak ada merge main, deploy, perubahan akun/izin/data nyata, aktivasi relay, atau perluasan akses.

Kuota terakhir: mingguan 43% terpakai / **57% tersisa**; batas lima jam tidak tersedia. Tidak memakai reset atau menambah layanan berbayar.
