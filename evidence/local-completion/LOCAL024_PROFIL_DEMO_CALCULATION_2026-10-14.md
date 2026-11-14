# LOCAL-024: profil DEMO disetujui, aritmetika dan format nomor teruji

14 Oktober 2026; basis `80353fa7c691a208106317676aa8fc81b237b14e`. Profil Sentinel_fe9605784cc48191a69c6a29a0abc153 disetujui owner Sentinel_5bf9c4d51b108191b9a41ae49e7f5923: exclusive tax latihan10% sesudah diskon, tax per baris2 desimal HALF_UP, tagihan dibulatkan ke rupiah HALF_UP dengan selisih dicatat, format DEMO-SAL-000001 dan seterusnya. Khusus fixture DEMO; bukan kebijakan pajak usaha.

Owner kemudian membatalkan pemeriksaan/kenaikan faktor parsial (Sentinel_f54f2c5f0e208191af47a7d1f2b1592c). Pemeriksaan awal hanya membaca rubrik; tidak menulis baseline, bobot, faktor atau denominator. Kenaikan baru hanya berdasarkan syarat penerimaan. Pencatatan lama dipertahankan.

## Acuan dibaca sebelum setiap tahap

Calculator: PRD-SAL-004/CFG-11, BR-00.09 dan BR-03.05/07, CMD-01 serta schema Sales. Sebelum tes, AC-CMD-01 dibaca terarah. Formatter: PRD-SYS-001/PRD-SAL-007, BR-13.01/02/12, document_sequences dan DocumentNumberService existing dibaca. Tidak melakukan fullaudit ulang atau menjalankan script rubrik yang menulis data.

## Hasil tahap independen

`apps/api/src/modules/sales/sales-demo-calculation.ts` menerima net baris sesudah diskon yang sudah exact2 dari server kelak. Menghitung tax10% per baris HALF_UP, jumlah exact, contoh payable rupiah dan delta bertanda. BigInt/primitive decimal existing digunakan; tidak resolve harga/discount authority atau mengambil angka client sebagai total server. Profile immutable, tanpa parameter caller yang mengganti tarif/metode. Semua hasil berlabel DEMO_CALCULATION_ONLY; canonical_sales_write_available=false. Tidak dipasang ke controller/provider writer.

`apps/api/src/modules/sales/sales-demo-number.ts` memformat nilai counter canonical menjadi prefix/padding yang disetujui, memakai renderer nomor existing. Enam digit adalah padding minimum, bukan pemotongan angka setelah999999. Nilai sampai maksimum bigint tetap exact. Formatter tidak allocate/reset/seed sequence, membuat invoice, mengganti row lock/idempotensi/audit atau membuktikan concurrency database. Allocation record dan nomor header harus cocok ketika integrasi writer kelak dilakukan; tidak sekadar memformat ulang nomor setelah allocator menyimpan string lain.

| Pemeriksaan | Hasil/batas |
|---|---|
| Aritmetika profil | **15 PASS, 0 FAIL, 0 SKIP**, `.local/local024-demo-calculation-unit.json`; tax per-line/tie, invoice tie, signed delta, large exact value/overflow, unknown input dan inexact gross |
| Formatter nomor | **10 PASS, 0 FAIL, 0 SKIP**, `.local/local024-demo-number-unit.json`; prefix/padding, counter besar, nilai invalid dan distinct output; bukan native allocation/concurrency |
| Focused TypeScript/lint/format | PASS pada empat berkas source/tes; noEmit; tidak mengubah WIP/generated source |
| Bukti sebelumnya | Cart30 unit/9 browser dan input CMD-01 39 unit dipertahankan; tidak diulang karena source lama tidak berubah |
| DB/API/transaksi | Tidak membuka API/database, migration/writer/POST/payment/delivery atau mengubah akun/grant/config usaha |

## Konflik representation yang dilaporkan sebelum persistence

[Migration000031](../../packages/database/migrations/000031_sales_read_foundation.sql) baris19 mengunci `grand_total=subtotal-discount_total+tax_total+fee_total`; tax/discount/fee nonnegative dan adjustment enum hanya DISCOUNT/TAX/FEE. Belum ada signed rounding field khusus Sales di acuan yang diperiksa. Dengan net10,01, tax1,00 menghasilkan11,01; profil menghendaki payable11,00 dan delta-0,01. Delta tersebut tidak dapat disimpan sebagai fee negatif, tax yang diubah, atau discount palsu sambil mempertahankan invariant/rincian yang benar.

Tidak menghapus CHECK, mengubah NOT NULL, membuang delta, menyelipkan nilainya pada notes sebagai pengganti rekonsiliasi angka, atau mengganti tarif/discount. Hasil simulasi memisahkan unrounded_total, rounded_payable_example dan rounding_difference_example; tidak diberi nama grand_total canonical.

Pilihan minimal untuk owner: sahkan field selisih signed yang terpisah beserta perubahan invariant secara eksplisit, atau sahkan penempatan pembulatan pada settlement sehingga Sales tetap memakai total2 desimal. Opsi kedua mengubah penerapan profil, sehingga juga tidak diputuskan sendiri. Rekomendasi teknis untuk review: field `rounding_adjustment` numeric(19,2) NOT NULL, nilai nol untuk data yang tidak memakai adjustment, equation ditambah field tersebut, tanpa mengganti tax/discount/fee atau membuka transaksi final. Ini proposal, belum migration/kontrak aktif.

Gross/net qty pecahan juga memerlukan titik rounding yang eksplisit jika hasilnya lebih dari2 desimal. Profil menamai tax per-line dan invoice whole-IDR; calculator tahap ini tidak mengasumsikan titik gross. Primitive exactProduct existing menolak contoh qty0,3333 × harga1,00 bila diminta money2 tanpa policy. Pertanyaan klarifikasi: apakah nilai gross/net per baris dibulatkan sebelum tax dengan metode yang sama, atau wajib tetap exact2 pada irisan awal? K-PRC-02/floor tidak dilonggarkan.

Rincian awal sebelum code: `.local/PROFIL_DEMO_LOCAL024_DAN_BATAS_SCHEMA_2026-10-14.md`. Semua20 gate backend/save/hold/receipt/CAS/audit/recovery belum dijalankan. LOCAL-024 belum diterima penuh; progres/bobot/denominator tidak diubah. Delapan WIP dan sembilan deliverable cart harus tetap hash sama. Tidak commit/push/merge/deploy, perubahan OS/jaringan/instalasi, restore UAT atau restart relay.
