# Pengujian variasi tema formulir — 12 Oktober 2026

PRD-ADM-008/BR-14.03 diuji pada empat sampel antarmuka existing. **Tidak ditemukan cacat aplikasi yang terbukti.** Kode aplikasi/CSS, bahasa, API, schema dan grants tidak diubah. Perubahan menambah tes browser, fixture tertutup, konfigurasi pemeriksa dan dokumentasi; ini QA tampilan, bukan penerimaan transaksi/backend.

## Inventaris dan hasil

| Sampel | Kondisi terang/gelap pada 360/1280 | Batas |
| --- | --- | --- |
| Transfer gudang | Loading, error 503, pulih/empty, form baru, Tab antarinput, validasi kosong tanpa command | Tidak menyimpan draf atau menjalankan proses transfer |
| Editor PO | Loading/error/pulih, editor, barcode kosong nonaktif, Tab pemasok ke gudang | Tidak menyimpan PO/data komersial |
| Persetujuan | Loading/error/pulih, warning SLA, RETURN, komentar wajib/fokus, tutup tanpa tindakan | Konfirmasi inline existing, bukan modal; tidak menjalankan action/publication approval |
| Akses | Loading/error, undangan/peran kosong nonaktif, Tab username ke email | Tidak membuat akun/peran/grant |

Delapan kasus UI memuat **48 axe tanpa pelanggaran**, tanpa overflow, keyboard/fokus dan kesamaan isi/palet cetak kedua tema. Command bisnis dan endpoint baca asing pada kasus UI **nol**. Dua kasus pengaman tambahan membuktikan POST dummy kosong/GET asing ditolak fixture dengan 503 sebelum backend. Nilai/enum/ID fixture tetap; tidak mengarang konfigurasi usaha nyata.

## Isolasi dan bukti komposit

Frontend baru pada `127.0.0.1:13731`, reuse existing server ditolak. Port backend `13732` kosong sebelum/sesudah; tidak menjalankan API/database. Semua `/api/**` ditangani fixture: baca allowlist sintetis, command/endpoint asing ditolak tanpa forwarding. Login melalui UI dan navigasi SPA; pemulihan sesi tanpa cookie tetap ditolak aplikasi. Tidak mengganti CSP, memasang dependency, membuat credential permanen atau mengubah jaringan.

Pemeriksa memakai environment bersih/Chromium existing, menolak `.env` noncontoh serta target/URL/config bebas, satu worker/retry nol, folder run unik dan fingerprint sumber. Semua run di bawah: source mismatch nol, server tertutup, backend tidak dipakai. **Bukti lokal komposit per kasus, bukan satu run lokal 10/10.**

1. `2026-10-12T21-43-14-224Z-9a303e79aa`: keseluruhan FAIL; dua pengaman PASS/delapan UI gagal sebelum tema karena penyiapan sesi fixture. Diperbaiki dengan login/navigasi UI, bukan perubahan keamanan aplikasi.
2. `2026-10-12T21-48-57-307Z-c12b97d33c`: keseluruhan FAIL; empat persetujuan/akses PASS; transfer/PO gagal karena locator loading mencari titik, aplikasi memakai elipsis. Dua pengaman yang sah tidak diulang.
3. `2026-10-12T21-53-16-174Z-56e6de55b2`: keseluruhan FAIL; dua transfer PASS; dua PO timeout mencari label select. Diganti combobox menurut nama aksesibel. Kasus persetujuan/akses tidak diulang.
4. `2026-10-12T22-00-16-372Z-23d5f9c6d7`: targeted PO **2 PASS/0 FAIL/0 SKIP**. Seluruh delapan sampel UI sudah mempunyai proof PASS; kasus lain tidak diulang.

Artefak `.local/theme-variants/<run>/`: results/evidence JSON, browser log dan `test-results/*/theme-variants-proof.json`. Proof ditulis sesudah seluruh assertion kasus selesai; memuat nol command/baca asing dan cetak sama. Run gagal dipertahankan, tidak dianggap lulus seluruhnya. Galeri memilih delapan proof PASS; kode aplikasi pada setiap proof cocok dengan sumber sekarang.

Lint empat berkas baru/typecheck E2E-config terkait PASS. Build operations yang sah digunakan karena aplikasi tidak berubah. Unit UI 276, build API/database, native/migration/recovery lokal lama tidak diulang. Tidak ada database pada tahap ini; pemulihan sebelumnya/CI terpisah. Koneksi alat sempat terputus ketika membaca checkpoint; status PO dibaca kembali setelah selesai PASS, tidak dijalankan dua kali.

## Review dan menjalankan ulang

`.local/review-theme-variants-mandiri.html`: **16 gambar** kedua tema/ukuran. Buka Windows+E dari folder `.local` atau berbagi layar manual. Respons API berupa fixture, tombol gambar tidak aktif. Galeri sebelumnya dengan API/database nyata tetap terpisah. PO gelap 360 dan konfirmasi gelap 1280 diperiksa visual; seluruh gambar/teknologi bantu belum diperiksa manual.

Setelah perubahan terkait, gunakan `node tools/local-review/verify-theme-variants.mjs` dengan build/dependency existing. Subset tetap `--forms` (8), `--form-readers` (4 transfer/PO), `--po` (2); tidak menerima server/database aktif atau URL. Lima tes baru masuk E2E existing pada dua project. CI exact-SHA setelah push memverifikasi seluruh sumber terbaru. Status aktual: `.local/CHECKPOINT_TEMA_VARIASI_2026-10-12.json`.

## Penerimaan dan progres

**Selesai diuji:** sampel/kondisi tabel, pengaman fixture dan galeri. **Belum diuji:** semua varian lain: opname/adjustment, proses transfer lengkap, GR/invoice, supplier contact, product/SKU, permission editor, seluruh English, printer fisik/teknologi bantu. **Tertahan keputusan:** kontrak publikasi menunggu owner; tidak diaktifkan.

LOCAL-DENOMINATOR-v1 tetap **100 poin/42 paket**, estimasi **49.00%**, selesai diuji **43.50 poin**. Ini peningkatan keyakinan QA, bukan paket operasi baru/faktor tambahan. LOCAL-024 cart/scan/create/hold tetap **0**; Finance/delivery/retur tidak mendapat kredit styling. Tidak ada transaksi, ledger atau konfigurasi baru.

Tujuh berkas terkait: spec, fixture, config Playwright, runner, laporan, panduan dan catatan progres. Lima WIP lama byte-identik/tidak di-stage. Main, UAT, relay, hosting/domain serta akses eksternal tidak diubah. Gambar/log tetap `.local`, tidak termasuk push.
