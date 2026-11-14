# LOCAL023 — koreksi RAM dan hasil browser diskon

Hasil terbaru 15 Oktober 2026: **empat skenario diskon lulus**, dalam satu tes integrasi browser nyata, run `20261015093042650_cc7967`. Tidak ada perubahan source aplikasi, schema, kebijakan lampiran, grant usaha atau UAT. HEAD tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, branch `feat/pricing-foundation`. Progres tetap **52,25%**; LOCAL023 belum diterima penuh karena lampiran nyata belum tersedia, dan integrasi harga saat confirm tetap dependensi LOCAL025.

Laporan ini menggantikan kesimpulan kapasitas dan status browser NOT RUN pada [checkpoint sebelumnya](LOCAL023_LAMPIRAN_DAN_DISKON_2026-10-15.md). Percobaan/manifest lama dipertahankan sebagai riwayat, bukan hasil terbaru. Status usulan file tetap menunggu keputusan.

## Koreksi dasar RAM

Saya keliru menerapkan cadangan universal 6 GiB dan prasyarat 9 GiB pada browser tanpa scanner. Acuannya sudah dikoreksi pada `.local/AUDIT_DASAR_GUARD_RAM_PURCHASING_2026-10-14.md`: 6 GiB berasal dari heuristik fase ClamAV 4 GiB + stack 1 GiB + cadangan 1 GiB, bukan angka cadangan browser umum. Diagnosis lama yang menyebut 5,94 GiB sebagai hambatan Purchasing telah disupersede oleh audit tersebut. Instruksi parent pada kelanjutan ini menegaskan applicability per fase dan izin pengerjaan bergantian.

Harness diskon sekarang mengikuti pola browser existing: startup dingin 4+1 GiB; sesudah PG sebelum Next 2+1 GiB; sesudah API/Next sebelum Chromium 1+1 GiB; selama proses aktif cadangan sistem minimal 1 GiB. Available host sudah mencakup stack aktif. Committed harus di bawah 90% limit; satu berkas tes/worker dan satu Chromium, tanpa file parallelism. Tidak menjumlah ulang footprint Docker/API/Next yang sudah aktif, tidak memakai limit Docker sebagai pemakaian aktual, dan tidak mengklaim peak penuh dari sampling periodik.

Runner canonical dan guard ClamAV tidak diubah. Tidak ada scanner, update definisi, build, perubahan OS/Docker/WSL atau penghentian aplikasi pengguna pada kampanye ini. SHA runner canonical tetap diperiksa wrapper. Salinan Next development dari source existing digunakan tanpa build ulang.

Pengukuran run PASS:

| Fase | Available | Committed / limit | Kebutuhan tambahan + cadangan |
| --- | ---: | ---: | --- |
| Sebelum startup PG | 7,192 GiB | 28,3% | 4+1 GiB |
| Sesudah PG, sebelum fixture | 6,713 GiB | 30,9% | 1+1 GiB |
| API siap, sebelum Next | 6,935 GiB | 30,6% | 2+1 GiB |
| API/Next siap, sebelum Chromium | 6,295 GiB | 32,9% | 1+1 GiB |
| Minimum sampling selama browser | **5,279 GiB** | Maksimum seluruh sampel browser **36,7%** | Cadangan 1 GiB; stack aktif sudah masuk Available |

Nilai ini hasil pengukuran host, bukan atribusi RSS eksklusif per komponen atau jaminan termal. Persyaratan scanner tetap terpisah dan tidak dilonggarkan.

## Bukti empat skenario

| Skenario | Hasil nyata |
| --- | --- |
| SB-05, sisa seri | Dua basis 10,01 dan invoice 0,03 menghasilkan alokasi 0,02/0,01 sesuai nomor baris. Respons, snapshot immutable, canonical baris/header dan reload browser cocok. |
| SB-03/05/06, proporsional setelah diskon baris | Harga 9,50/10,01, diskon baris 0,10/0,00, invoice 0,03 → alokasi 0,01/0,02, net 9,39/9,99, total diskon 0,13. Split tetap terbaca setelah reload, pajak/rounding header direkonsiliasi dari profil fixture existing. |
| BR-03.03/SB-06, minimum sesudah semua diskon | Harga 9,50, diskon baris 0,30 dan invoice 0,50 → net 8,95, di bawah minimum sintetis 9,00. Maker tidak dapat apply; request F0-B nyata, checker independen login lewat browser dan menyetujui payload lengkap, order menjadi versi 2 dengan nilai yang diperiksa. |
| SB-06 negatif, satu allowance gabungan | Harga 8,00, diskon baris 2,00 dan invoice 3,00 → pemakaian batas 5,51 melampaui allowance sintetis 5,00. API 403, tidak ada proposal/aplikasi/aksi checker untuk melewati batas, order canonical tidak berubah. |

Semua angka, pengguna dan grant di atas adalah fixture disposable. Uji juga membandingkan semua tabel keuangan/stok/reservation/balance yang tersedia sebelum/sesudah dan memastikan tidak ada permintaan Master. Flag `usable_for_sale=false`, `final_authorized_price=null` tetap berlaku. UUID baris/order, versi, snapshot split dan aplikasi harga diperiksa, bukan hanya rendering nominal.

Axe desktop dan ponsel masing-masing **0 violations**; overflow horizontal ponsel tidak ada; console error **0**. Dua screenshot telah dibuka dan diperiksa visual: formulir dua baris, ringkasan proporsional dan notice penolakan ponsel terbaca. Tidak ada klaim keyboard/dark/English baru dari run ini; bukti UI existing tetap terpisah.

Run pertama `20261015092832584_4a8700` FAIL pada assertion harness yang menunggu notice sukses sementara. API apply sudah 200 dan context reload 200; UI membersihkan notice ketika reload otomatis. Harness diperbaiki untuk menunggu command 200 dan memastikan tombol apply hilang, lalu memeriksa DB/reload. Tidak ada source aplikasi yang diubah agar cocok dengan tes. Run PASS setelah koreksi mempertahankan bukti gagal tersebut.

## Bukti, berkas dan cara review

- Run PASS: `.local/local024-native/20261015093042650_cc7967/{runner.json,tests.json,sales-manual-discount-browser-proof.json,test-output.txt}`. Satu tes integrasi PASS memuat empat skenario, bukan empat tes Vitest terpisah.
- Screenshot: `manual-discount-proportional.png` dan `manual-discount-denied-mobile.png` pada run tersebut. Galeri lokal: `.local/REVIEW_DISKON_BANYAK_BARIS_2026-10-15.html`, tanpa layanan/server/network tambahan.
- Berkas yang diperbarui: runner wrapper diskon, tes browser diskon, helper story, kontrak tes, dan usulan ATT-SALES-DEMO-01. Salinan sebelum perubahan berada di `.local/local023-ram-correction-before-2026-10-15/`; manifestnya `.local/LOCAL023_RAM_CORRECTION_BEFORE_2026-10-15.json`.
- Pemeriksaan statis scoped: TypeScript, ESLint, Prettier, `node --check`, `git diff --check`. Hasil final dicatat pada manifest pendamping setelah semua command selesai.
- Seluruh 117 berkas protected existing tetap dibandingkan SHA; staging harus tetap 0. Cleanup menutup layanan/Chromium milik tes dan menghentikan container owned, mempertahankan bukti serta volume. Tidak menjalankan publikasi Git, CI, merge, deploy, tunnel, grant/data bisnis atau UAT.

Jalankan ulang hanya bila perubahan baru/failure membutuhkannya, bukan mengulang hasil PASS ini:

```powershell
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/prepare-pos-operations.mjs --prepare-dev
& 'C:\nvm4w\nodejs\node.exe' tools/local-review/verify-sales-manual-discount-browser.mjs
```

## Batas penerimaan selanjutnya

Browser diskon beberapa baris/invoice kini **selesai diuji**. Tidak ada lagi blocker RAM untuk hasil kampanye ini. Lampiran nyata **tertahan keputusan ATT-SALES-DEMO-01**: maksimal satu PNG unik per pengajuan, 1 MiB, same-company/order, purpose privat Sales, retensi sampai review, akses fixture terikat parent/assignment, reuse scanner existing dan refresh resmi definisi bila perlu. Isi lengkap beserta konsekuensi ada di `.local/USULAN_LAMPIRAN_HARGA_DEMO_2026-10-15.md`; kebijakan ini belum diimplementasikan.

SB-04 tidak dibuka ulang. Persetujuan konfigurasi file tidak mengganti bukti actual upload/scan/complete/read/approval/recovery yang nantinya wajib. Integrasi harga pada confirm tetap **belum dimulai/dependensi LOCAL025**, bukan keputusan bisnis baru yang perlu dibuat-buat. Tidak melanjutkan ke LOCAL025/026 pada tahap ini dan tidak menaikkan persentase sebelum paket diterima sesuai denominator.
