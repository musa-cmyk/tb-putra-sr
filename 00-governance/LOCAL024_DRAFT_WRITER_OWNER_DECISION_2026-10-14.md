# Keputusan owner — writer DRAFT DEMO LOCAL-024

Status: **ACTIVE — OWNER APPROVED**, 14 Oktober 2026.
Persetujuan: `Sentinel_5c4b152fb7488191b472f030e2cf12ff`, 09:42:57 UTC, jawaban "ok setuju" atas `Sentinel_96daa67a50188191a41d7ef01640ef00`.

Keputusan ini menerima paket L024-WR-01..03 beserta batas tahap awal. Sumber usulan lokal: `.local/PAKET_KEPUTUSAN_MINIMAL_WRITER_LOCAL024_2026-10-14.md`.

1. **L024-WR-01:** tambahkan `sales_orders.rounding_adjustment numeric(19,2) NOT NULL DEFAULT 0`, bertanda dan dihitung server. Persamaan terkunci sebelumnya pada migration 000031 diganti secara additive menjadi `grand_total = subtotal - discount_total + tax_total + fee_total + rounding_adjustment`. Rincian uang lainnya tetap NOT NULL/nonnegative. Data lama mendapat delta nol tanpa menghitung ulang nominal. Caller tidak boleh mengirim nominal hasil maupun delta.
2. **L024-WR-02:** gross `qty × selling_price` dihitung exact lalu dibulatkan HALF_UP dua desimal per baris sebelum diskon. Urutan BR-03.05 tetap diskon baris lalu alokasi diskon invoice proporsional. Profil DEMO yang sudah disetujui: exclusive, tax latihan 10% setelah diskon, tax per baris HALF_UP dua desimal, penjumlahan kemudian tagihan HALF_UP rupiah; delta dicatat. Tagihan kecil dapat membulat menjadi nol. Qty base tetap exact, minimum price dan checker independen tidak dilonggarkan.
3. **L024-WR-03:** DRAFT DEMO baru memakai `payment_status=NOT_STARTED`, berarti pembayaran belum dimulai, tanpa payment/utang/deposit/kas.

Tahap awal hanya transaksi sintetis yang benar-benar tanpa diskon, fee atau price override. Angka nol tidak boleh menggantikan komponen yang belum diketahui. Kemampuan penuh PRD untuk diskon, fee, harga manual dan transaksi final tetap pekerjaan lanjutan; batas tahap ini tidak menghapusnya dan tidak menjadi kebijakan usaha.

Create/edit/save/hold/resume menggunakan resource DRAFT, permission/scope fresh, CAS, idempotensi, nomor order DEMO-SAL-000001 dan seterusnya otomatis tanpa duplikasi, audit dan event create existing. Hold tidak menahan stok dan tidak membuat status HELD. UUID dan nomor invoice tidak dicampur; nomor invoice tetap saat POST. Snapshot/reference harga DRAFT tidak merupakan otorisasi harga untuk transaksi final.

Implementasi dan pengujian hanya pada database sintetis lokal terpisah yang ownership/purpose-nya terverifikasi. Provider default tertutup. Tidak membuka confirm/post/payment/delivery, mengubah akun/izin/data/UAT nyata, atau melakukan push/merge/deploy. Migrasi lama tidak ditulis ulang. Kontrak baru yang tidak dicakup tetap harus dikonsultasikan.

Keputusan ini mengalahkan invariant Sales lama hanya pada representasi delta yang disebutkan. Aturan lain pada PRD, Lock Database/API, Technical Contract, K-PRC-02 dan addendum master tetap berlaku. Penerimaan memerlukan bukti native, browser, pengujian negatif, rollback dan pemulihan; unit/build saja tidak menerima LOCAL-024.
