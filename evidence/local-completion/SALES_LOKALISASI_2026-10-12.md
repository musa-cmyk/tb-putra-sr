# Bahasa dan presentasi angka/tanggal pembaca Sales

12 Oktober 2026. Basis `f504e9d8a92f23e61a44c53afb8e2216f3a944bb`, branch `feat/pricing-foundation`. [CI basis 38265363892](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38265363892) SUCCESS sebelum tahap ini: PostgreSQL 340, coverage 979 PASS/505 opt-in SKIP, publikasi 118, runtime 130, Sales 13 dan E2E 118 PASS. Batas 30 menit dan satu worker tetap. Tahap ini mengikuti arahan parent untuk melanjutkan kandidat lokalisasi setelah demo offline selesai.

## Kontrak

PRD-ADM-008 dan AC-GEN-035 dipenuhi pada batas pembaca SAL-01/03. AC-GEN-017 mendukung ketepatan decimal. Sumber: PRD bagian Admin/nonfungsional, Acceptance Criteria localization/precision dan kontrak Sales baca existing. Ini tidak menyelesaikan localization seluruh modul, cart/create/hold, payment/delivery summary atau transaksi kasir.

- Daftar/detail mempunyai terjemahan Indonesia/English untuk judul, label, status, keadaan kosong/gagal/loading, navigasi, tabel serta penjelasan batas fungsi. Status option dan query tetap enum canonical, misalnya `DRAFT`; ID dan route tidak diterjemahkan.
- Presentasi decimal memakai BigInt pada bagian integer dan mempertahankan pecahan asli. Digit uang/quantity tidak dilewatkan ke Number atau dibulatkan. Contoh `10.00` tampil `10,00` pada Indonesia dan `10.00` pada English; `1.0000` menjadi `1,0000`/`1.0000`. Currency code tetap berasal dari dokumen.
- Tanggal pada daftar dan detail memakai locale serta zona waktu pembaca. Zona waktu terlihat pada label; elemen time mempertahankan ISO asli melalui datetime/title. Ini tidak menentukan timezone operasional, business day, pajak atau aturan pembulatan usaha.
- Permission `sales.order.read`, scope perusahaan/cabang/gudang/counter, DENY, cache terikat sesi/konteks/izin dan GET read-only tetap. Bahasa adalah preferensi UI existing. Tidak menambah query bahasa atau menulis dokumen, ledger, audit sukses, outbox/idempotency.
- Tidak ada perubahan API/service/schema/generated client/migration atau grant usaha. Transaksi create/confirm/post, pricing binding dan policy usaha tetap tertutup. Grant positif tambahan hanya milik checker fixture disposable untuk membuktikan baca Sales tidak mensyaratkan akses master harga.

## Bukti

Final `.local/local-review/2026-10-12T16-01-33-897Z-4a24ade3f6/evidence.json`: **14 PASS, 0 FAIL, 0 SKIP**, source mismatch nol; tiga pemulihan **80 tabel/31 migrasi cocok**, source unchanged, cleanup container/volume milik run selesai. Tidak ada migrasi pada UAT. Lint, typecheck admin/API-test, build admin dan **9 tes decimal PASS**. Log/gate statis di `.local/sales-locale-checks/`.

Browser nyata memeriksa perubahan bahasa daftar/detail, filter/search tetap, option DRAFT tidak berubah, keadaan kosong English dan pemulihan pencarian, nilai API `10.00`/`1.0000` tetap, route/ID/ISO tetap, tanggal sesuai locale, privasi minimum/cost, fokus tabel, axe/overflow pada 360/820/1280 dalam kedua bahasa, hitungan tabel sebelum/sesudah baca identik, lalu pencabutan izin. Enam gambar detail dihasilkan. Gambar English desktop ditinjau. Kasus baru membuktikan aktor tanpa `master.price_list.read` dapat membaca dokumen scoped dengan `sales.order.read`, tetap tanpa minimum/cost.

Tes decimal mencakup batas numeric(19,2) di atas safe integer, quantity empat pecahan, angka negatif/nol/delapan pecahan dan enam bentuk noncanonical. Run awal `2026-10-12T15-55-25-338Z-798459ac1a` lulus 14/14 untuk terjemahan/detail. Review kemudian melengkapi tanggal daftar, sehingga build dan pengujian final dilakukan untuk perubahan tersebut. Run awal tetap disimpan; tidak ada native gagal pada tahap ini. Suite lama, public/runtime, OpenAPI/generation atau build API yang tidak terdampak tidak diulang lokal. CI exact-SHA commit berikut tetap diperlukan.

Review React: hook dipanggil tanpa kondisi, terjemahan dikeluarkan dari state/query, tidak ada request berantai baru, formatter statis tidak menyimpan state aktor, preferensi bahasa memakai provider existing, serta boundary izin dan cache context tetap. Uji otomatis tidak menggantikan review klien dan teknologi bantu manual.

## Berkas dan review

Sebelas berkas: AppHeader, dictionary locale global, workspace Sales, messages Sales, formatter decimal, tes decimal, helper browser/native Sales, laporan ini, panduan review dan laporan progres. Kandidat original tetap di `.local/sales-locale-candidate/`; lima WIP lama tetap byte-identik dan tidak masuk commit. Galeri `.local/review-sales-mandiri.html` diperbarui menjadi enam gambar dari run final; buka langsung atau pakai berbagi layar. Galeri/dump/akun/bukti runtime tetap lokal, tidak diunggah.

Untuk verifikasi ulang setelah perubahan baru yang relevan: build admin lalu `node tools/local-review/verify-local.mjs --sales`. Tidak perlu menjalankan ulang tes saat hanya meninjau galeri. [Panduan klien](../../09-runbooks/LOCAL_CLIENT_REVIEW.md) menjelaskan prasyarat dan isolasi.

## Batas penerimaan

Progres keseluruhan tetap sekitar **49%**, 43,5 poin selesai diuji dari 100/42 paket. Paket LOCAL-024 tetap faktor nol karena cart/scan/create/hold belum diterima. Tahap ini membuktikan localization pembaca Sales, tidak memberi kredit seluruh PRD-ADM-008 atau seluruh kasir. Demo pajak/pembulatan tetap Data contoh; tidak menjadi config usaha. Keputusan pajak/pembulatan/alokasi diskon, kewenangan harga manual, credit/cash/payment dan integrasi writer tetap tercatat sebagai pekerjaan selanjutnya. Main, UAT aktif, data/akun/izin usaha, hosting/domain dan relay tidak diubah.
