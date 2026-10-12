# Filter dan pemulihan pembaca penjualan lokal

12 Oktober 2026, branch `feat/pricing-foundation`, basis `6caa2dad74868a88be4a6df99647d009dd6a4a10`. [CI basis 38278517593](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38278517593) SUCCESS sebelum perubahan ini: PostgreSQL 340, coverage 988 PASS/506 opt-in SKIP, publikasi 118, runtime 130, Sales 14, E2E 118 PASS. CI exact-SHA untuk commit tahap ini harus diperiksa setelah push; keberhasilan basis tidak membuktikan perubahan baru.

## Kontrak dan batas

Mengimplementasikan bagian baca SAL-01/03 dari AC-SAL-01-02/03/04/05: filter status, pelanggan, cabang dan waktu, keadaan kosong/gagal, input aman serta pemulihan. Sumber otoritatif: PRD_FINAL, Acceptance Criteria bagian SAL-01, kontrak Sales API/UI/workflow dan fondasi baca yang sudah ada. Tidak mengubah kontrak LOCKED writer atau mengambil keputusan usaha baru.

- Permission tetap `sales.order.read`; ALLOW/DENY perusahaan/cabang/counter/gudang diterapkan server sebelum pagination dan sebelum pilihan filter. Dokumen dengan baris tersembunyi tetap tertutup seluruhnya. Tidak menambah izin usaha atau memberikan akses master harga kepada pembaca penjualan.
- Pilihan hanya ID/nama cabang/pelanggan dari dokumen yang terlihat. Pilihan mengikuti pencarian nomor/nama pelanggan/nama cabang, termasuk escaping karakter wildcard literal. Pilihan tidak dibatasi cursor atau filter lain, agar pilihan aktif tetap dapat dipakai. Maksimum 100 pilihan per jenis adalah batas teknis respons; penanda pemotongan dan petunjuk mempersempit pencarian disediakan. Pilihan dari tenant lain tidak boleh bocor.
- UI memisahkan isian dan filter yang diterapkan. Rentang tanggal salah ditolak sebelum request; isian tetap. Tanggal/waktu input berlabel UTC, dikirim ISO pada detik 00 dengan batas inklusif. Ini tidak memilih timezone/business day atau akhir hari usaha. Tanggal dokumen tetap mengikuti zona pembaca dengan ISO asli dipertahankan.
- Saat memuat ulang atau gagal, daftar/detail dan nilai lama disembunyikan. Isian aman tetap tersimpan; pilihan yang sedang tidak tersedia memakai label netral tanpa menampilkan ID mentah/nama dari cache lama. Pesan koneksi terputus dan layanan gagal dibedakan; muat ulang mengembalikan data dari API. Retry otomatis ditutup pada dua query baca agar pengguna mengendalikan pemulihan. Perubahan konteks/sesi/izin mengganti key query dan me-reset isian daftar.
- Semua query di satu transaksi repeatable-read READ ONLY. Tidak ada perubahan state, ledger, reservasi, audit sukses, outbox atau idempotency; tidak ada command transaksi/retry writer/concurrency uang. Angka, status canonical, route/ID, boundary minimum/cost dan policy harga manual tetap.
- Respons GET daftar bertambah `filter_options`; OpenAPI dan generated client diperbarui bersama. Tidak ada endpoint, migration, account/grant usaha atau konfigurasi pajak/pembulatan baru. Header Sales belum dapat diposting/dihapus, create/confirm/pay tetap tertutup.

## Bukti pengujian

Run final `.local/local-review/2026-10-12T17-33-47-460Z-bbbdb028de/evidence.json`: **16 PASS, 0 FAIL, 0 SKIP**, source mismatch nol. Tiga pemulihan masing-masing **80 tabel/31 migrasi cocok**, source unchanged; container/volume milik run dibersihkan. UAT tidak dipakai atau dimigrasikan. Hanya suite Sales terdampak dijalankan lokal; suite lama 340/publikasi/runtime/E2E tidak diulang sebagai checkpoint.

- PostgreSQL/API: kombinasi filter pelanggan/cabang/status dengan batas UTC tepat, pilihan tetap setelah pagination, pencarian nama cabang dan wildcard literal, hasil kosong, dua jenis pilihan lebih dari 100 serta pencarian pilihan terakhir, tidak ada bocor tenant, ALLOW/DENY empat scope, kurang izin dan direct service. Hitungan tabel read-only sebelum/sesudah identik. Snapshot minimum/cost, state/FK/quantity serta command tertutup tetap diuji.
- Browser login/konteks/API nyata: filter ID/status/ISO canonical, perubahan bahasa mempertahankan isian, rentang terbalik menghasilkan nol request, isian aman bertahan, loading menyembunyikan baris lama, 503 dan kegagalan transport, pulih lewat muat ulang, reset semua filter dan request berikutnya hanya page_size, kegagalan/pemulihan detail, pencabutan izin. Axe/fokus/overflow pada 360/820/1280, detail dua bahasa, format decimal/tanggal tepat dan hitungan tabel baca tetap. Sembilan PNG dibuat.
- Tujuh gate statis/build PASS di `.local/sales-filter-checks/results.json`: lint OpenAPI, client build, lint berkas terkait, **9 unit filter/kontrak**, API build, tipe admin, admin build. Setelah koreksi helper browser, lint helper PASS; source aplikasi/build tidak berubah.

Run gagal dipertahankan: `2026-10-12T17-27-00-042Z-500deb3c85` 15/1 karena selector alert tes juga menemukan route announcer Next; `2026-10-12T17-30-59-921Z-ab16cbc3f6` 15/1 karena tes menganggap reset wajib meminta API meski cache dapat memenuhi daftar. Helper diperbaiki dengan scope main dan reload eksplisit setelah pemeriksaan reset. Tidak melemahkan penolakan tanggal, error, scope atau hitungan read-only. Kedua run gagal tetap memulihkan 80 tabel/31 migrasi dan membersihkan resource sendiri. Lint awal juga gagal karena penggunaan nama method fixture yang salah serta tipe client belum dibangun; diperbaiki, log awal disimpan. Putus transport alat sempat terjadi dan pulih; hasil final dibaca ulang.

## Berkas, demonstrasi dan penerimaan

Dua belas berkas terkait: service Sales baca; fixture, helper browser dan tes PostgreSQL; workspace/messages/helper filter Sales dan tes helper; OpenAPI/generated client; laporan ini dan panduan klien. Lima WIP lama byte-identik dan tidak masuk commit. Screenshot, galeri, dump/akun dan log tetap di `.local`, tidak diunggah.

Buka `.local/review-sales-mandiri.html` melalui Windows+E di komputer pengguna, atau bagikan layar secara manual. Sembilan gambar terbaru berasal dari run final di atas; galeri fondasi/lokalisasi lama tetap berada pada folder run masing-masing. Gambar bukan transaksi interaktif. Tidak ada server eksternal, akun klien, hosting/domain atau tunnel. [Panduan klien](../../09-runbooks/LOCAL_CLIENT_REVIEW.md) memuat cara meninjau dan prasyarat.

Untuk verifikasi setelah perubahan yang relevan: build client/API/admin lalu `node tools/local-review/verify-local.mjs --sales`, dengan Docker/Chromium existing. Tidak perlu tes ulang ketika hanya meninjau galeri.

| Batas penerimaan | Status |
|---|---|
| Filter baca, validasi sebelum request, kosong/gagal/pulih, scope pilihan | Selesai diuji dalam batas tahap ini |
| Seluruh AC-SAL-01/02: sorting/export, resume/create, cards mobile, histori/integrasi transaksi | Sedang dikerjakan; tahap ini tidak menerima seluruh kriteria |
| Writer dan alur kasir, pajak/pembulatan/alokasi, kredit/kas/payment/delivery yang membutuhkan aturan sah | Tertahan keputusan/implementasi sesuai daftar resmi; tidak mengarang nilai |
| Modul uang/delivery/retur penuh serta bagian PRD lain yang belum tersedia | Belum dimulai atau belum diterima pada inventaris keseluruhan |

Progres keseluruhan tetap **sekitar 49%**, 43,5 poin selesai diuji dari denominator 100/42 paket. LOCAL-024 tetap faktor nol karena cart/scan/create/hold belum diterima. Tidak menaikkan skor berdasarkan jumlah tes atau build. Main, UAT, izin/data usaha dan relay tidak berubah. Langkah aman berikut hanya setelah CI commit ini hijau: menyelesaikan acceptance pembaca yang masih jelas aturannya; writer tetap menunggu keputusan yang berlaku.
