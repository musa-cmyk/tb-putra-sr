# Rekonstruksi saldo ledger piutang — hasil unit offline

Tanggal: 26 Oktober 2026. Status: fungsi murni dan tes unit selesai. Tidak terhubung ke database, endpoint, UI atau konfirmasi kredit.

## Hasil dan progres

`reconstructReceivableLedger()` merekonstruksi total saldo customer, saldo setiap invoice, serta saldo baris tanpa invoice dari signed `amount_delta`. Hasil menyertakan jumlah row dan rekonsiliasi internal. Uang diproses sebagai decimal string dan BigInt, tanpa Number/parseFloat atau pembulatan.

Snapshot tidak tersedia, parsial, invalid, beda scope, duplikat atau tidak konsisten menghasilkan **UNKNOWN tanpa angka saldo**. Snapshot complete-empty yang sah dibedakan sebagai KNOWN zero. KNOWN berarti hasil aritmetika snapshot yang diberikan, **bukan ALLOW kredit, total exposure lengkap, bukti otorisasi, atau verifikasi ledger database**.

**Baseline progres tetap 56,50%.** Tidak ada milestone acceptance integrasi baru dan tidak ada rekonsiliasi ulang bobot seluruh PRD. Unit ini merupakan fondasi LOCAL-029/025, bukan penerimaan paket tersebut.

## Requirement dan sumber kontrak

- BR-03.08: exposure harus bersumber canonical, draft bukan exposure. Unit hanya merekonstruksi komponen saldo ledger, belum rumus exposure gabungan.
- BR-05.12 / AC-REC-01-03: saldo harus dapat direkonsiliasi ke ledger. Aging dan due-date policy belum diimplementasikan.
- Lock Database `receivable_ledger`: signed amount_delta numeric(19,2), referensi invoice nullable, origin posting/sequence unik dan histori immutable.
- Definisi first-party F: `000055_atomic_pickup_cash.sql:50..60`, yang sudah dibaca sah pada pemetaan sebelumnya. Guard pending pada baris 87..90 tetap tidak diubah.
- Pemetaan `PEMETAAN_KREDIT_LOCAL025_LOCAL029_2026-10-26.md` tetap menjadi rujukan gap profil/policy/permission dan perbedaan checkout D:/F:.

Tidak ada kebijakan term, credit limit, grace, status eligibility atau override baru. Tidak ada perubahan state bisnis, atomic write, idempotency command, permission, grant atau Auth. Idempotensi/concurrency writer tetap pekerjaan integrasi berikutnya; fungsi ini deterministik dan tidak mempunyai state bersama.

## File yang berubah

| File | Isi | SHA256 |
| --- | --- | --- |
| `apps/api/src/modules/receivables/receivable-ledger-projection.ts` | Validasi snapshot, agregasi exact, grouping dan hasil KNOWN/UNKNOWN | `14f1a02106852150ccd8bfe6a8ba1c637b4430a6e3e315f042b2d528b20a3a4e` |
| `apps/api/test/unit/receivable-ledger-projection.test.ts` | Fixture row sintetis lengkap dan kasus positif/negatif terarah | `93b7145e0ad06b054053ba5568acb21ad1fe60ca84e329c5866ac87f68ed8f74` |

Hanya dua file source/test baru dan laporan ini ditambahkan di repository D:. Tidak ada Module/controller/route registration, migration, package/dependency atau perubahan pada source lama. Utilitas `scaled()` existing dipakai untuk parsing numeric(19,2). Formatter aggregate tetap exact meskipun SUM melewati precision satu row; hasil tersebut tidak boleh langsung dipersist ke cache numeric(19,2) tanpa validasi kapasitas tersendiri.

## Perilaku yang diimplementasikan

1. Input internal berupa snapshot serialized yang menyatakan COMPLETE, company/customer, waktu capture `as_of`, expected_entry_count dan seluruh field row ledger yang dipersyaratkan. Ini bukan DTO HTTP atau pembuktian privilege.
2. State UNAVAILABLE/INCOMPLETE tidak diberi default nol. Missing metadata, field nullable yang hilang, format decimal/date tidak sah dan field policy tambahan ditolak sebagai UNKNOWN.
3. Setiap row harus cocok company/customer snapshot. UUID dinormalisasi untuk perbandingan dan deteksi duplikat; row ID serta pasangan posting_id/sequence_no harus unik.
4. Delta nol ditolak mengikuti CHECK migration 55. Delta negatif tidak di-clamp; offset koreksi tetap dihitung dan tidak menghapus histori row.
5. Invoice diurutkan deterministik berdasarkan UUID. Row tanpa invoice masuk kelompok tersendiri, tetap ikut total dan count.
6. Rekonsiliasi membandingkan total row dengan jumlah kelompok invoice + unassigned serta jumlah row terkelompok. Ini rekonsiliasi internal perhitungan, bukan pemeriksaan saldo cache atau kontrol-total independen dari database.
7. Input tidak dimutasi; pengulangan/permutasi row menghasilkan saldo dan kelompok yang sama. Intermediate subtotal besar tidak dibulatkan atau ditolak sebelum offset akhir.
8. `as_of` berarti waktu capture snapshot. Row yang dibuat sesudah capture dinyatakan tidak konsisten. Fungsi tidak memilih economic-date cutoff, due-date aging, grace atau aturan future/backdated posting; reader canonical kelak harus memasok himpunan row yang benar.

## Ambiguitas yang sengaja tidak diputuskan

- Migration 55 mendefinisikan `entry_type` varchar(24) dan `reference_type` varchar(48), tanpa enum atau aturan sign. Unit memvalidasi metadata teks, tetapi tidak menganggap kata REVERSAL otomatis mengubah tanda amount_delta.
- Tidak ada kontrak linkage reversal khusus yang cukup untuk memverifikasi origin, kewenangan atau batas nominal reversal. Offset signed entries dapat dijumlahkan, tetapi tidak disebut reversal sah secara bisnis hanya karena net-nya nol.
- Relasi FK/invoice-customer, approval, currency dan privilege tidak dapat dibuktikan hanya dari row yang disuplai. Unit tidak mengklaim membuktikannya.
- Marker COMPLETE dan expected_entry_count adalah pernyataan caller terpercaya. Keduanya tidak membuktikan bahwa query database tidak terpotong; input tidak boleh berasal langsung dari body klien untuk mengambil keputusan keuangan.
- Outstanding ledger ini tidak menjumlahkan ulang invoice original atau exposure_cache. Formula exposure penuh, net new credit, partial payment, overdue dan override tetap memerlukan kontrak serta sumber canonical yang lengkap.

## Pengujian yang benar-benar dilakukan

| Pemeriksaan | Hasil | Lingkup |
| --- | --- | --- |
| Vitest unit baru | **33/33 PASS**, exit 0, 2,21 detik | Satu file saja; tidak mengulang suite/tes UI terdahulu |
| Typecheck API | **PASS**, exit 0 | `tsc -p apps/api/tsconfig.json --noEmit`; tidak build/start API |
| ESLint | **PASS**, exit 0 | Dua file baru dengan konfigurasi repo existing |
| Prettier | **PASS**, exit 0 | Dua file baru, konfigurasi/ignore repo eksplisit |

Kasus mencakup:

- complete-empty versus unavailable/incomplete/missing;
- debit, partial settlement sintetis, multi-invoice dan row tanpa invoice;
- saldo negatif, offset ke nol tanpa menghapus row, serta label reversal yang tidak mengubah tanda;
- sen pada nilai yang melampaui ketelitian Number dan aggregate melewati precision satu row;
- subtotal besar yang kemudian ter-offset, urutan input, input beku dan determinisme;
- row/count mismatch, scope salah, duplicate ID dan duplicate posting/sequence;
- zero/negative-zero, NaN/exponent/precision berlebih/number/format noncanonical;
- field nullable hilang, metadata/date invalid, waktu capture tidak konsisten dan offset timezone;
- penolakan field credit_limit pada kontrak snapshot.

Seluruh fixture berupa data sintetis di memori. Tidak ada query SQL, PostgreSQL/PGlite, Auth, akun/token, server, browser, Next, PDF, native lifecycle atau jaringan. Semua proses pemeriksaan selesai. Tidak ada perubahan guard CASH/CREDIT, ACL, vendor, source/salinan F:, WIP atau evidence lama. Tidak ada commit/push/merge/deploy.

## Batas penerimaan

Tes membuktikan matematika dan validasi input pada unit ini. Belum membuktikan reader database, completeness satu snapshot transaksi, authorization, saldo aktual, concurrent posting, recovery, atomic AR writer, HTTP atau browser. Tidak ada klaim AC-REC/LOCAL-029 penuh PASS. Credit confirm tetap tertutup.

## Langkah berikutnya

Unit berikut yang paling dekat adalah **kontrak reader/snapshot canonical yang nonaktif**: tentukan sumber set row lengkap, company/customer binding, capture/transaction semantics, count/kontrol independen dan kesalahan sumber. Gunakan fake driver jika diimplementasikan offline; jangan menganggap boolean COMPLETE dari klien sebagai bukti. Ini harus tetap berada pada domain Finance dengan otoritas yang sah, bukan menambah hak Finance ke Sales.

Setelah itu baru rancangan reader/schema/profile dan pengaitan credit decision sesuai keputusan owner. Limit/scope, overdue/grace, term/status dan override tetap menunggu kontrak/nilai yang sah. Penerapan schema, query database dan integrasi finansial memerlukan tahap aktif terpisah; tidak dijalankan dari keberhasilan unit ini.
