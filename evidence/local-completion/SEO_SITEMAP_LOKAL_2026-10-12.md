# Metadata dan sitemap canonical lokal

12 Oktober 2026. Basis `98509a4d8cc20b42d150fec32366739a63668b68`, branch `feat/pricing-foundation`. [CI basis 38241384798](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38241384798) sukses, job 114784568836 selesai 11.41 UTC; log: coverage 965 PASS/484 opt-in SKIP, publikasi 110 PASS, runtime 130 PASS dan E2E 118 PASS. Emulator bukan bagian run tersebut. Implementasi SEO dimulai setelah hasil exact-SHA hijau. Tidak ada PR, merge, penutupan issue, deployment atau aktivasi relay.

## Hasil pada batas lokal

PUB-AC-016 dan penarikan PUB-AC-003/013 kini diuji pada metadata/sitemap lokal. Public Web Addendum bagian 13 dan Technical Contract bagian 5.4/5.5 menjadi sumber, dengan predicate canonical dan scope hostname existing.

- Judul/deskripsi SEO profile yang sudah disimpan diproyeksikan sebagai `site.seo`, juga pada preview. Schema preview memakai referensi schema SEO publik yang sama; generated client diperbarui. Admin menyediakan isian dan preview metadata tersebut. Halaman publik mempunyai title/description dan canonical sesuai konten terbit.
- `/sitemap.xml` dibangun saat request dari lima halaman publik dan produk eligible melalui API canonical. Cursor bertanda tangan milik API diteruskan; URL berbeda perusahaan, slug tidak sah, cursor berulang, atau pagination tidak selesai ditolak. XML tidak memuat harga, stok, ID internal atau lastmod buatan.
- Situs/hostname diperiksa lagi setelah pagination. Situs ditarik, hostname revoked/tidak dikenal, API gagal, atau canonical berubah menghasilkan 404 tanpa XML parsial. XML dan robots memakai `Cache-Control: no-store`; tidak ada index/cache persisten baru.
- `/robots.txt` serta metadata tetap **noindex/nofollow, Disallow: /** untuk review lokal. Robots hanya menyertakan URL sitemap saat canonical situs tersedia. Ini tidak mengaktifkan pengindeksan internet.
- Tidak ada migrasi atau grant bisnis. Pembaca SEO tidak mengubah ledger, audit sukses, outbox atau transaksi. Build admin/publik memakai worker Next yang dibatasi satu; pengaturan CPU/daya sistem tidak diubah.

Endpoint anonim mendapat pasangan SEO nullable baru; API, schema tertutup dan client dirilis bersama. Konsumen lama dengan validasi respons tertutup perlu memakai schema baru. Harga publik numerik, aset accepted/clean, availability lengkap, promo/analitik, serta adapter approval publikasi tetap terbuka. Batas sitemap tunggal mengikuti protokol 50.000 URL; index/pembagian sitemap skala lebih besar belum diterima. Hosting/crawl internet berada di luar izin lokal.

## Bukti pengujian

Run: `.local/local-review/2026-10-12T12-08-27-917Z-3a8a5b4b16/evidence.json`, head basis 98509a4. **118 PASS, 0 FAIL, 0 SKIP**, termasuk policy/katalog/situs/produk/SKU/cabang. Source mismatch 0. Tiga DB dipulihkan ke target baru, masing-masing 77 tabel cocok dan 30 migrasi, source unchanged; container/volume milik run dibersihkan.

Pemeriksaan tambahan: **66/66** unit/kontrak/kebijakan; lint, OpenAPI, typecheck API/client/admin/publik dan ketiga build PASS. Hasil/log tersimpan dalam `.local/seo-checks/`. Pemeriksaan awal menangkap schema preview yang belum diperbarui, anotasi tipe tes dan callback async; semuanya diperbaiki sebelum build/native. Tidak ada kegagalan native pada tahap ini.

Browser nyata memeriksa enam title unik, deskripsi dan canonical, robots noindex, parser XML, URL hanya terbit dan tanpa data privat. Dataset ditambah 101 produk **Data contoh** melalui helper layanan existing: sitemap berisi **109 URL tanpa kehilangan/duplikasi**, sehingga halaman cursor kedua terbukti. Produk tambahan dinonaktifkan sesudah tes pada DB sintetis saja. Penarikan produk, SKU terakhir nonaktif, host unknown/revoked, backend failure, dan command site unpublish/republish menutup serta memulihkan sitemap pada request berikutnya. Role public.site read/publish untuk tes hanya milik fixture, tidak ada akun/izin bisnis diubah.

Review React: halaman tetap komponen server, request independen existing tetap paralel, pagination yang bergantung cursor berurutan, tidak menambah bundle/client fetch, serta metadata editor mempertahankan revision guard dan label/batas isian. Respons preview tertunda dan perubahan data tetap diuji oleh browser gabungan. Pemeriksaan axe/overflow tiga ukuran tetap lulus. Review manual klien/teknologi bantu belum menggantikan bukti otomatis.

## Batas approval

PRD bagian 16, BR-02.04 dan BR-13.04–05 tetap berlaku. Command konten non-price tidak menyelesaikan approval: setiap policy aktif untuk aksi publish/unpublish membuat jalur langsung ditolak; perubahan kebijakan harga tetap ditolak setelah pemeriksaan izin tambahannya. Tidak memilih checker/nominal baru dan tidak membuat approval semu. Penerimaan adapter approval serta revalidasi/aktivasi setelah checker sah masih harus diselesaikan dalam tahap terpisah.

## Berkas, demonstrasi dan lanjutan

Perubahan: projection API; fixture/helper browser serta native katalog; workspace admin; tipe/helper SEO, lima metadata halaman dan dua route publik; dua tes SEO; config satu worker publik; OpenAPI publik/preview, client generated, tes kontrak; deskripsi runner serta dokumen review/progres. Tidak mengubah dokumen LOCKED atau dependency.

Galeri `.local/review-klien-mandiri.html` diperbarui dari run ini, **22 gambar**. Buka langsung atau gunakan berbagi layar; gambar/HTML/arsip DB/akun tetap lokal dan bukan bahan push. Panduan [review klien](../../09-runbooks/LOCAL_CLIENT_REVIEW.md) menjelaskan build berurutan dan `verify-local --publication`; review galeri tidak perlu mengulang tes.

Seluruh lokal belum 100%. Denominator 100 poin/42 paket tetap. LOCAL-039 memperoleh kredit parsial 0,25 untuk SEO/sitemap yang kini dibuktikan, sementara aset/harga/availability/promo belum; estimasi **49,00% ≈49% (45–51%)**, poin selesai diuji tetap **43,5**. Tidak menyebut seluruh LOCAL-039 selesai dan tidak menaikkan skor berdasarkan jumlah tes. Tahap berikut: aggregate Sales/Pricing serta penyiapan konfigurasi demo mengikuti kontrak resmi, tanpa menentukan pajak/limit/rekening/saldo/checker nyata.
