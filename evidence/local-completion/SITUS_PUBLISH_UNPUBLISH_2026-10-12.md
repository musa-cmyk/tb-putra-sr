# Penerbitan dan penarikan situs lokal non-price

Tanggal 12 Oktober 2026. Basis branch `feat/pricing-foundation`: `1b62b544694a95bd5db6338fc845838e2bcf0cdd`, CI 38214375885 sukses. Gate keamanan basis tidak dijalankan ulang di laptop. Tahap baru melanjutkan WIP, bukan membuat proyek kembali.

## Hasil dan batas penerimaan

PUB-ADM-003/004 kini menyediakan perintah penerbitan/penarikan situs non-price melalui API dan layar admin. PUB-ADM-001/002 serta publikasi produk/SKU/cabang tetap diregresi. Otoritas: PRD, Public Web Addendum, Technical Contract Addendum bagian 5, BR-00/01/13 dan company_settings canonical. Ini penerimaan subset aman; seluruh kemampuan PUB-ADM-003/004 dan katalog versi final belum selesai.

- Izin `public.site.publish` dan scope perusahaan diperiksa pada server; DENY mengalahkan ALLOW. UI memerlukan pratinjau terbaru untuk menerbitkan.
- Caller membawa versi root dan seluruh sembilan setting. Nilai 0 hanya menandai setting belum ada. ETag/body harus konsisten; versi historis tidak dipakai ulang dan kehabisan versi ditolak.
- Pengulangan dengan kunci dan payload yang sama memberikan hasil tersimpan setelah pemeriksaan izin terbaru. Payload berbeda atau versi lama ditolak. Dua penulis bersamaan menghasilkan satu keberhasilan dan satu konflik.
- Publish menutup masa berlaku setting sebelumnya dan menyimpan versi baru tanpa mengganti nilai historis. Unpublish hanya mengganti setting publication. Setting, audit, outbox dan hasil idempotensi disimpan dalam satu transaksi; kegagalan audit/outbox membatalkan semuanya.
- Perubahan kebijakan harga membutuhkan `public.price_policy.manage`, lalu tetap ditolak sampai konfigurasi/jalur persetujuannya lengkap. Tidak ada izin/role/config bisnis nyata ditambah.
- Bila policy approval publikasi/penarikan aktif, jalur langsung ditutup. Adapter approval publikasi belum diterima; sistem belum dapat menyelesaikan permintaan tersebut.
- Setting terkunci, versi terjadwal/bertumpang tindih, hostname tidak tepercaya, gambar yang belum melalui pipeline, SHOW_PRICE dan referensi salah ditolak. Promo/analitik aktif dan availability selain CONTACT_STORE belum tersedia.
- Lima API anonim mengembalikan 404 sesudah penarikan. Baca anonim tetap memeriksa canonical dan no-store. Cache/index/sitemap lengkap belum tersedia, sehingga invalidasi consumer serta pemulihan mesin penuh belum dianggap diterima.

## Bukti lokal

Run final: `.local/local-review/2026-10-12T11-04-17-861Z-30651c1900/evidence.json`.

| Pemeriksaan | Hasil |
|---|---|
| Gabungan native PostgreSQL/HTTP/browser: policy, katalog, situs, produk/SKU/cabang | **110 PASS, 0 FAIL, 0 SKIP** |
| Kontrak API/generated client dan kebijakan publik | **51/51 PASS** |
| Pengaman isolasi | **13/13 PASS** |
| Lint, OpenAPI, typecheck API/client/admin | **PASS** |
| Build API dan operations-web | **PASS**, build admin satu pekerja |
| Backup/restore tiga DB sintetis ke DB pemulihan baru | Masing-masing **77 tabel cocok, 30 migrasi**, source unchanged |
| Integritas source selama native run | 0 mismatch |
| Pembersihan sumber daya uji | Container dan volume milik run dihapus setelah pemeriksaan identitas |

Sembilan tes tambahan menutup: publish/unpublish tanpa login, kurang izin, perusahaan palsu, scope cabang, kunci pengulangan hilang/panjang, header/body berbeda/ETag lemah, replay setelah DENY, candidate/referensi/gambar/SHOW_PRICE invalid, UUID branch kapital dengan DENY, approval penarikan dan versi historis habis. Penolakan HTTP dicatat sebagai audit keamanan, tanpa efek penerbitan.

Browser memakai API dan DB sungguhan, login sintetis, hostname loopback berbeda per perusahaan, tiga ukuran dan pemeriksaan axe/overflow. Dibuktikan edit/preview, respons tertunda, konflik setting oleh penulis lain, reload canonical, publish, anonim 200, unpublish, anonim 404, republish, serta tampilan read-only/DENY. Tidak mengirim WhatsApp, membuat transaksi, memetakan jaringan atau membuka akses luar.

Bukti kegagalan tetap tersimpan: run `2026-10-12T07-54-04-421Z-e19dfd7385` menghasilkan 63 PASS/1 FAIL karena reload browser berlomba dengan pengeditan. Perbaikan mengosongkan editor selama reload eksplisit dan menunggu canonical sebelum mengedit. Run berikut `2026-10-12T08-01-47-638Z-06986c518a` menghasilkan 64/64 PASS; run final 110 menambah cakupan negatif dan regresi gabungan. Tidak mereset WIP atau memulihkan UAT.

Deskripsi scope runner dirapikan sesudah run final; hanya teks deskriptif berubah. Berkas runtime API/UI/kontrak/test sama dengan sidik run final. Dokumentasi/galeri diselesaikan sesudah tes; arsip, foto dan HTML tetap lokal.

## Berkas dan kompatibilitas

Perubahan meliputi schema/service/controller situs, browser helper dan tes PostgreSQL, workspace admin, OpenAPI leaf/root beserta generated client dan tes kontrak, runner/galeri lokal, panduan review serta laporan progres ini. **Tidak ada migrasi baru**, perubahan dependency atau grant IAM bisnis. ETag read ditambahkan; dua endpoint baru bersifat additive. Preview dan respons anonim existing dipertahankan.

Tiga JSON inventaris untracked dan `next-env.d.ts` hasil build tetap WIP serta tidak masuk commit. Tidak ada `.env`, akun, token, arsip DB, gambar atau HTML lokal yang menjadi bahan push.

## Review klien dan menjalankan lokal

Buka `.local/review-klien-mandiri.html` dari File Explorer: **22 gambar** (18 publik, 3 preview admin, 1 penerbitan). Pengguna dapat berbagi layar; galeri adalah gambar, tombolnya tidak menjalankan aplikasi. Panduan [LOCAL_CLIENT_REVIEW](../../09-runbooks/LOCAL_CLIENT_REVIEW.md) menyediakan build dan pemeriksa terisolasi. Review galeri yang sudah ada tidak perlu mengulang build/tes.

```powershell
Set-Location -LiteralPath 'D:\Webite\Web TB. Putra Sumber Rejeki\pricing-foundation'
$env:LOCAL_REVIEW_DOCKER = 'C:\Users\LENOVO\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe'
node node_modules/typescript/bin/tsc -p packages/api-client/tsconfig.json
node node_modules/typescript/bin/tsc -p apps/api/tsconfig.json
node apps/operations-web/node_modules/next/dist/bin/next build apps/operations-web
node apps/public-web/node_modules/next/dist/bin/next build apps/public-web
node tools/local-review/verify-local.mjs --publication
node tools/local-review/make-gallery.mjs --standalone
```

Dependensi, Docker image dan Chromium harus sudah tersedia; tidak ada instalasi/pull otomatis. Jalankan berat secara berurutan. Jangan menunjuk pemeriksa ke UAT atau DB bisnis. Opsi LAN tetap rencana yang memerlukan persetujuan spesifik bila mengubah listen/firewall/perangkat.

## Progres dan pekerjaan lanjut

Denominator tetap **100 poin/42 paket**. Estimasi **48,75% ≈49% (45–51%)**, selesai diuji **43,5 poin**. LOCAL-038 tetap faktor 0,5 karena approval/perubahan kebijakan harga dan konten publik lengkap belum diterima. LOCAL-039 (aset/harga/availability/promo/SEO) masih terbuka. Tidak menambah skor karena jumlah tes/berkas bertambah.

Tahap berikut dapat menutup SEO/sitemap lokal canonical dan batas penarikan, serta mempersiapkan aggregate Sales/Pricing sesuai kontrak resmi. Nominal limit, pajak/rounding, metode/rekening/saldo awal dan checker bisnis nyata tetap membutuhkan konfigurasi owner; default aman menolak konfigurasi belum sah. Tidak ada main/merge/deploy/hosting/domain, perubahan UAT, relay, jaringan atau pengaturan tidur/daya.
