# Review draf tersimpan LOCAL-024

Tahap awal DEMO lokal: create/edit/save/hold/resume dengan total lengkap, tanpa diskon, biaya tambahan atau harga override. Seluruh data sintetis; provider runtime usaha tetap tertutup. Keputusan: `00-governance/LOCAL024_DRAFT_WRITER_OWNER_DECISION_2026-10-14.md`.

## Meninjau tampilan bersama klien

1. Buka `.local/review-local024-draft.html` di Chrome pada komputer pengguna. Galeri berisi tangkapan layar aktual pada lebar 1024, 820 dan 360 piksel. Gambar memperlihatkan hasil penyimpanan lewat API dan database sintetis, dengan subtotal, pajak latihan, selisih pembulatan dan total.
2. Jelaskan banner DEMO: draf belum menjadi penjualan dan hold tidak menahan stok. Pajak latihan 10% bukan penetapan pajak usaha. Contoh yang ditampilkan memakai walk-in/pickup; selector pelanggan, pilihan delivery dan pemasangan pada route `/pos` Operations masih pekerjaan lanjutan.
3. Pengguna dapat berbagi layar galeri secara manual. Galeri bersifat statis; tidak membuka akun atau akses jaringan kepada klien. Review tampilan ini bukan penerimaan seluruh POS atau seluruh toko.

## Menjalankan pembuktian lokal

Gunakan checkout `pricing-foundation`, Docker Desktop dan Node yang sudah tersedia. Jangan mengarahkan proses ke UAT atau mengubah DATABASE_URL bisnis. Harness membuat target baru sendiri, tanpa menerima URL/target klien.

```powershell
Set-Location 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs schema
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs writer
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs browser
& 'C:\nvm4w\nodejs\node.exe' tools\local-review\verify-sales-draft.mjs recovery
```

Jalankan hanya tahap yang perlu diperiksa, bergantian. Tahap `reader` menjalankan regresi native reader; satu kampanye browser lama sengaja dikecualikan karena memakai harness berbeda. Tahap browser berjalan otomatis/headless: scan barcode canonical, simpan, edit jumlah, hold/tutup, resume, konflik ETag, clear dengan konfirmasi, aksesibilitas dan penolakan HTTP. Ini belum mode demo interaktif bebas atau Next.js Operations penuh.

Output berada di `.local/local024-native/<run>/`. `runner.json` mencatat purpose, target, kapasitas per fase dan penghentian container; `tests.json`/`test-output.txt` mencatat hasil. Bukti browser dan pemulihan ada pada `browser-proof.json` dan `recovery-proof.json`. Volume/container berhenti tetapi tetap dipertahankan; jangan prune, menghapus cadangan, atau restore sumber.

Pengamanan kapasitas menghitung beban tambahan yang belum hidup serta reserve sistem 1 GiB, memantau available/commit, dan memakai satu pekerja. Scanner tidak dijalankan. Angka guard merupakan anggaran per fase, bukan batas RAM universal atau klaim peak terukur. Jika gagal, baca hasil tahap; jangan menyalakan runner lain bersamaan.

## Batas penerimaan

Nomor DEMO otomatis tidak membuat nomor invoice. Confirm/post/payment/delivery operasional, AR/AP/kas, diskon/fee positif dan harga manual belum diaktifkan. Penerimaan PRD lengkap, integrasi `/pos`, adapter lookup untuk kasir tanpa izin Master tambahan, dependency-change/precision campaign lebih luas, serta backup terenkripsi/PITR/RPO/RTO usaha tetap perlu tahap berikutnya. Tidak ada izin push/merge/deploy atau perubahan akun/data/UAT nyata dari panduan ini.
