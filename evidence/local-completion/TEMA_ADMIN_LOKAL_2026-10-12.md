# Tema admin lokal — 12 Oktober 2026

Preferensi Terang/Gelap pada header admin mengikuti PRD-ADM-008 dan BR-14.03 dengan dependensi existing. Pilihan berlaku pada aplikasi dan disimpan pada origin browser dengan key `tbpsr-theme-v1`. Tema sistem operasi, data usaha, izin, status canonical serta perhitungan uang tidak diubah. Ini penerimaan perilaku tema dan halaman sampel di bawah, bukan seluruh v0.1.

## Perubahan

- Satu initializer membaca preference sesudah mount. Selector memakai subscription dan cleanup; event storage key tema diikuti. Default/nilai tidak dikenal kembali terang. Bila storage dibatasi, tema dan bahasa tetap berfungsi dalam tab. Guard storage bahasa juga ditambahkan agar provider bahasa tidak gagal; translation key/format existing tetap.
- Token CSS untuk teks, permukaan, input, link, notice dan status menyediakan kontras gelap dengan hue arti status tetap. Warna terang existing dipertahankan. Dua teks checklist transfer/indikator menunggu memakai token. Header dapat membungkus untuk menampung selector; elemen/desain halaman tidak diganti.
- Media cetak mengembalikan palet terang dan menyembunyikan selector tema. Simulasi browser membandingkan isi utama, teks, latar, color scheme serta tabel dari kedua pilihan tema.
- Tidak menambahkan inline script atau melonggarkan CSP. SSR mulai terang dan preference diterapkan setelah mount; muat awal dapat terlihat terang sebentar. Sinkronisasi preference lintas perangkat/akun belum tersedia.
- Invariant nol write Sales tetap diperiksa sebelum penelusuran halaman tambahan. Setiap pergantian tema mempertahankan hitungan tabel. GET pelanggan memang mencatat audit baca metadata aman; tes memeriksa tepat satu audit tersebut. Tidak ada POST/PATCH/DELETE selama penelusuran tema. Aturan audit API tidak diubah.

## Bukti lokal

Final `.local/local-review/2026-10-12T21-03-47-692Z-2b28703973/evidence.json`: **16 PASS, 0 FAIL, 0 SKIP**, source mismatch nol. Tiga backup/pemulihan sintetis **82 tabel/32 migrasi cocok**, source unchanged; container/volume milik run dibersihkan. UAT tidak dimigrasikan atau direstore.

Empat gate `.local/theme-checks/results.json` PASS: lint terkait, typecheck operations, **276 tes UI/23 berkas** termasuk **8 tes preference**, serta build operations. Lint pembuat galeri dan helper browser final juga PASS. Checklist React memeriksa satu initializer/listener dengan cleanup, snapshot SSR stabil, subscription hanya preference, query key/session tetap serta tanpa dependency/request baru. Setelah perbaikan helper browser, tes UI/build yang tidak berubah tidak diulang. API/database/contracts tidak berubah atau dibuild ulang untuk tema.

Browser Next/API/PostgreSQL nyata dengan login sintetis menjalankan **27 pemeriksaan axe tambahan** tanpa pelanggaran: masuk gelap satu, detail dua tema × tiga ukuran enam, lima halaman dua tema × dua ukuran dua puluh. Dua puluh pemeriksaan Sales bilingual existing tetap berjalan. Hasil otomatis tidak menggantikan pemeriksaan teknologi bantu/manual.

| Halaman/kondisi | Selesai diuji | Batas |
| --- | --- | --- |
| Masuk | Preference gelap tersimpan, axe | Ukuran 1280; gambar tidak disertakan |
| Detail Sales | Dua tema, 360/820/1280, keyboard, isi/status/uang sama, ISO tetap, bahasa dan simulasi cetak | Draf sintetis; create/payment/posting belum tersedia |
| Beranda, Pelanggan, Pricing, Persetujuan, daftar Sales | Dua tema, 360/1280, axe, overflow, pilihan tema tanpa write | Pricing/kotak persetujuan kosong; Pelanggan juga memuat tipe pelanggan existing |
| Reload setelah pencabutan izin Sales | Gelap dipulihkan; dokumen/menu terlarang tetap tersembunyi | Hanya role fixture disposable |
| Storage dibatasi/nilai asing/tab lain | Delapan tes UI preference, fallback dan cleanup | Lintas-tab pada jsdom, bukan dua browser nyata |

Run gagal dipertahankan: `2026-10-12T20-57-35-953Z-f83bff2e8d` (15/16, locator teks mendapati kartu dan tabel tersembunyi) dan `2026-10-12T21-00-27-307Z-fee4281a12` (15/16, audit baca pelanggan belum dibedakan dalam invariant). Keduanya menyelesaikan tiga pemulihan cocok. Locator diganti link terlihat; pemeriksaan audit eksplisit ditambahkan tanpa mengubah API atau mengabaikan audit. Lint awal menemukan awaiting act/unbound method pada tes; build pertama menunjuk lokasi CLI Next yang salah. Log dipertahankan; bagian terkait diperiksa kembali setelah perbaikan. Tidak ada retry otomatis untuk menyembunyikan kegagalan.

## Review klien

Galeri **16 gambar**: `.local/review-theme-mandiri.html` dan folder run final. Buka Windows+E, tempel folder `.local`, lalu klik dua kali berkas tersebut. Gambar tertanam; server/akun tidak diperlukan. Tombol dalam gambar tidak menjalankan aplikasi. Berbagi layar dilakukan pengguna manual. Galeri Sales/katalog lama serta bukti asli dipertahankan.

Pembuat `node tools/local-review/make-theme-gallery.mjs` memilih run tema lulus dengan pemulihan lengkap dan menolak input path/URL. Untuk pengujian interaktif relevan setelah perubahan kode, build operations dengan dependensi existing lalu `node tools/local-review/verify-local.mjs --sales`, sesuai [panduan review lokal](../../09-runbooks/LOCAL_CLIENT_REVIEW.md). Runner selalu disposable/loopback dan menutup server sesudah tes. Review galeri tidak perlu tes ulang.

## Batas penerimaan

**Selesai diuji:** preference dan kondisi pada tabel, pengaman izin/data, responsif yang disebutkan, pemulihan sintetis serta galeri. **Belum dimulai/belum diuji untuk tema:** seluruh formulir/detail/modal/error Inventory, Pembelian, pengelolaan akses dan semua varian modul; printer fisik, teknologi bantu dan lintas perangkat. Token shared diterapkan, tetapi sampel bukan verifikasi semua halaman.

**Tertahan keputusan:** kontrak approval publikasi menunggu owner, terpisah dari tema. Kontrak/adapter publikasi, scanner serta relay tidak diaktifkan. Kebijakan harga/pajak/keuangan tidak dikarang. Progres keseluruhan tetap sekitar **49%** pada denominator 100 poin/42 paket.

Tiga belas berkas terkait: tema/providers/header/i18n, CSS global/transfer, tes UI, dua helper browser/tes native, pembuat galeri, panduan dan laporan ini. Lima WIP lama byte-identik/tidak di-stage. Gambar/dump/akun tetap `.local`, tidak termasuk push. Main/UAT/hosting/domain/firewall/akses eksternal tidak diubah. Commit/push terbatas mengikuti izin terpisah owner. CI exact-SHA diperiksa setelah push; status aktual ada pada `.local/CHECKPOINT_TEMA_ADMIN_2026-10-12.json` dan laporan akhir. Slice berikut memerlukan gate hijau.
