# LOCAL023 — kontrak tambahan bukti browser diskon

Status: pengujian lokal dalam izin pembangunan existing. Tidak menetapkan kebijakan berkas, grant usaha, konfirmasi, posting atau perubahan bobot penerimaan.

Rujukan: PRD-SAL-004; BR-03.03–03.06, BR-04.09; K-PRC-02; SB-01/03/05/06 dalam keputusan owner 15 Oktober 2026; AC-GEN-001–011 dan irisan harga CMD-01. Kontrak aplikasi tetap sama.

- Lingkup: browser Operations nyata → proxy → Nest/Fastify → PostgreSQL disposable, empat draf berisi dua UUID baris nyata. Harga, alasan, company dan konteks berasal dari fixture terisolasi yang sudah memeriksa identitas database. Tidak memakai mock response atau mengubah akun/grant nyata.
- Otoritas: kasir sintetis dengan `sales.price.override` dan akses order/context; checker sintetis berbeda dengan permission dan langkah F0-B existing. Scope company/branch/warehouse/counter, sesi dan DENY diperiksa server. Tidak menambah izin Master kepada kasir.
- Validasi: diskon baris lebih dahulu, invoice dibagi proporsional dengan largest remainder dan nomor baris sebagai pemutus seri; allowance gabungan dan minimum dievaluasi sesudah seluruh diskon.
- Transisi: proposal immutable; harga biasa diterapkan ke DRAFT versi 1 → 2. Net di bawah minimum melalui request dan keputusan checker independen. Batas gabungan berlebih ditolak sebelum proposal/aplikasi disimpan. Flag `usable_for_sale=false`, `final_authorized_price=null` tetap berlaku.
- Efek: nilai baris/header, aplikasi harga, receipt, audit dan outbox mengikuti boundary atomik existing. Tidak ada invoice, kas, pembayaran, reservation atau issue stok. Rekonsiliasi baris/header mencakup pajak dan rounding fixture, bukan memilih kebijakan pajak usaha.
- Idempotensi/OCC: tidak mengubah command atau kontrak idempotensi. Bukti native race, replay, rollback dan stale existing tetap dirujuk; browser ini menambah bukti komposisi diskon dan reload, bukan mengulang kampanye tersebut.
- Bukti: respons API kasir tidak memuat minimum/allowance; snapshot menyimpan split baris/invoice yang sama; nilai canonical direkonsiliasi dan dibaca kembali dari browser; checker meninjau payload lengkap. Desktop/ponsel diperiksa Axe dan overflow. Kegagalan atau penghentian kapasitas tetap disimpan sebagai kegagalan/tertahan.

Runner baru memakai runner LOCAL024 yang diproteksi dengan pemeriksaan SHA dan hanya mengganti pilihan berkas tes serta penanda bukti. Runner lama tidak diubah. Koreksi 15 Oktober mengikuti audit RAM Purchasing 14 Oktober dan instruksi parent: 6 GiB berasal dari fase ClamAV, bukan cadangan browser tanpa scanner. Startup dingin memakai estimasi tambahan 4 GiB + cadangan 1 GiB; sesudah PG siap sebelum Next 2+1 GiB; sesudah API/Next siap sebelum Chromium 1+1 GiB; saat layanan aktif minimal cadangan 1 GiB. Available sudah mencakup proses aktif, sehingga stack tidak dihitung ulang. Committed harus di bawah 90% limit. Satu worker/browser, pekerjaan berat berurutan, dan tidak ada scanner pada kampanye ini. Pengaman runtime ClamAV tetap tidak diubah.

Implementasi: `apps/api/test/security/sales-manual-discount.browser.integration.test.ts`, `apps/api/test/helpers/sales-manual-discount-browser-story.ts`, `tools/local-review/verify-sales-manual-discount-browser.mjs`.
