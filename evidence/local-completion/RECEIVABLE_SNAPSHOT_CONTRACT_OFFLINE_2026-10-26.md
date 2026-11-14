# Kontrak capture canonical piutang — hasil offline

Tanggal: 26 Oktober 2026. Status: kontrak/types dan validator in-memory selesai; tidak terdaftar sebagai service/controller/route dan tidak mempunyai reader database.

## Hasil dan progres

`bindReceivableSnapshotContract()` mengikat company/customer dan waktu capture yang dipasok komposisi server ke satu object identity internal. Observasi row dan kontrol harus memakai object yang sama persis, lalu lolos validasi row, count, signed total dan kelompok invoice/unassigned. Capture lain, JSON hasil serialisasi, sumber parsial/tidak tersedia, kontrol hilang atau selisih menghasilkan UNKNOWN tanpa saldo parsial.

Hasil yang lolos berlabel **RECONCILED / SERVER_CAPTURE_CONTRACT_ONLY**. Ini membuktikan kesesuaian observasi yang diberikan pada validator, bukan keaslian sumber database, otorisasi atau kelulusan kredit. Tidak ada ALLOW/DENY kredit, credit limit, term, grace, override, exposure gabungan atau perubahan guard CASH/CREDIT.

**Baseline tetap 56,50%.** Tidak ada acceptance integrasi baru, perubahan denominator/bobot atau penghitungan ulang seluruh PRD. Unit saldo 33 kasus sebelumnya dipertahankan; 33 kasus baru dalam laporan ini adalah file tes yang berbeda.

## Requirement dan otoritas

- BR-03.08 dan L025-CRD-01: sumber piutang canonical wajib tersedia; sumber hilang bukan exposure nol dan cache bukan ledger.
- BR-05.11/12: histori immutable; saldo dapat direkonsiliasi tanpa mengarang sign reversal, aging atau aturan overdue.
- AC-REC-01-02/03/05: scope Finance, drill-down yang cocok dengan saldo, data_as_of serta konsistensi laporan saat pembayaran berubah. Implementasi unit ini hanya mendukung prasyarat teknisnya, tidak menandai AC end-to-end sebagai PASS.
- Lock Database `receivable_ledger` dan definisi first-party migration 55 yang telah sah dibaca pada pemetaan terdahulu. Guard writer pending tidak diubah.
- Lock API PAY-07 `GET /api/v1/receivables` dan PAY-08 `GET /api/v1/customers/{customerId}/receivable-ledger`, permission kontraktual `finance.receivable.read`. Keduanya adalah tujuan integrasi yang jelas; tidak diimplementasikan/diaktifkan pada batch ini. Nama permission dari dokumen bukan bukti definisi/assignment aktif.
- Pemetaan terdahulu: `PEMETAAN_KREDIT_LOCAL025_LOCAL029_2026-10-26.md` dan `OUTSTANDING_LEDGER_OFFLINE_2026-10-26.md` tetap utuh.

Company/customer untuk binding kelak harus berasal dari konteks server yang telah diotorisasi, bukan body klien. Hak Sales tidak otomatis mencakup Finance. Query saldo seluruh ledger customer tidak boleh diam-diam difilter ke sebagian cabang lalu disebut saldo lengkap. Kebutuhan company/customer rowset ini tidak memutuskan apakah credit limit berlaku company-wide atau per cabang.

Tidak ada state transition bisnis, database write, audit/outbox write, command retry atau idempotency baru. Validator deterministik tanpa I/O/clock/global registry. Atomicity/concurrency yang diperlukan adalah kewajiban reader berikutnya, belum dibuktikan oleh fungsi ini.

## File dan pin

| File baru | Isi | SHA256 |
| --- | --- | --- |
| `apps/api/src/modules/receivables/receivable-snapshot-contract.ts` | Types capture/observasi/hasil dan binding validator internal | `2154130c54a09ddaa65b4015846eef7b9831b281e5423ad1debe787480634dfe` |
| `apps/api/test/unit/receivable-snapshot-contract.test.ts` | Fixture sintetis terpisah untuk row dan kontrol, tes positif/negatif | `2c4f0de7d92497ce1b897a28e43feceadfcfbefc438e764b134dc840d86f3638` |

Laporan ini adalah file baru ketiga. Semua perubahan berada di repository D:. Tidak ada perubahan source lama, migration, dependency, module registration, runtime/salinan F:, vendor, Auth, guard, ACL atau evidence historis.

Pin saldo lama diperiksa dan tetap cocok:

- `receivable-ledger-projection.ts`: `14f1a02106852150ccd8bfe6a8ba1c637b4430a6e3e315f042b2d528b20a3a4e`.
- `receivable-ledger-projection.test.ts`: `93b7145e0ad06b054053ba5568acb21ad1fe60ca84e329c5866ac87f68ed8f74`.

## Kontrak yang diterapkan

1. Server composition membuat binding baru setelah authorization dengan company/customer dan captured_at dari sumber waktu server yang sama dengan capture. Fungsi menyalin, menormalisasi UUID/waktu dan membekukan view; perubahan object context asal tidak mengubah binding.
2. Row observation dan control observation menyertakan referensi view yang sama persis. Timestamp/UUID yang kebetulan cocok, copy object, capture kedua atau JSON round-trip tidak menggantikannya. Ini pengaman asosiasi in-process, **bukan** grant Auth, token kriptografis atau bukti MVCC.
3. Kontrak input observasi tidak menerima `source_state: COMPLETE`, expected_entry_count atau field kebijakan sebagai otoritas. Validator sendiri membentuk input proyeksi lama setelah binding sesuai. Count berasal dari observasi kontrol internal; adapter kelak dilarang membungkus body klien dengan view server agar tampak terpercaya.
4. Rowset memakai unit saldo existing: schema lengkap, binding company/customer, ID dan posting/sequence unik, decimal exact, delta nonzero dan created_at tidak melewati capture. Kode alasan aman unit saldo tetap dipertahankan melalui detail, tanpa raw payload/error.
5. Kontrol meliputi count total, signed total exact serta count/total per invoice dan kelompok invoice NULL. Kelompok nol yang mempunyai row tetap wajib ada; kelompok hilang/duplikat/asing, perbedaan count atau nilai ditolak. Urutan row/kelompok tidak memengaruhi hasil.
6. Aggregate mengizinkan precision di atas satu row numeric(19,2) tanpa Number/rounding. Batas 33 digit integer mengikuti maksimum penjumlahan MAX_SAFE_INTEGER row dengan maksimal 17 digit integer per row; tidak menjadi batas limit kredit. Hasil tidak otomatis aman dipersist ke cache numeric(19,2).
7. Complete-empty hanya menghasilkan nol jika bound rowset kosong **dan** kontrol eksplisit count 0 / total 0.00 / groups kosong tersedia. Tidak ada default untuk kontrol yang hilang. UNAVAILABLE/INCOMPLETE hanya menghasilkan UNKNOWN.
8. Fungsi tidak memutasi observasi, membaca waktu aktual, membuka koneksi, membangun SQL, memeriksa permission atau memutuskan kesegaran kredit. captured_at adalah waktu capture, bukan filter economic-date, due-date/aging policy atau TTL baru.

## Kewajiban reader dan batas pembuktian

Reader aktual belum ada pada batch ini. Kontrak mewajibkannya:

- memeriksa otoritas Finance dan effective scope/session/DENY yang sah sebelum data dibaca atau dibuka; binding ini tidak mengerjakannya;
- mengambil seluruh row canonical untuk predicate company/customer yang sama, tanpa hidden paging, date/status filter atau hasil parsial yang disebut lengkap;
- memperoleh kontrol dengan observasi/aggregate independen terhadap sumber canonical, bukan reduce array row yang sudah dikembalikan, exposure_cache atau count dari klien;
- mempertahankan satu view database konsisten untuk row, kontrol dan metadata capture; object identity saja tidak membuktikan isolation transaksi;
- menangani kegagalan/missing source sebagai UNKNOWN dan menjaga reproduksibilitas capture/report tanpa otomatis menganggapnya fresh untuk transaksi berikutnya.

Count + total + grouping dapat mendeteksi truncation dan banyak ketidaksesuaian, tetapi **tidak** membuktikan row-by-row authenticity: penggantian row dengan metadata/identitas berbeda yang mempunyai count dan nilai grup sama dapat lolos kontrol agregat. Keaslian row, FK, predicate query, independensi sumber kontrol serta isolation harus dibuktikan pada adapter/database, bukan disimpulkan dari label RECONCILED atau object identity. Factory ini tetap callable oleh source server terpercaya; tidak ada klaim dapat memperbaiki komposisi server yang sengaja/mistakenly memakai body klien sebagai sumber.

Captured_at dan hasil unit belum dipersist. Tes tidak membuktikan replay laporan historis pada database yang berubah, concurrent posting, authorization/revocation, query plan, HTTP atau browser. Total ini tetap komponen ledger outstanding, bukan rumus full credit exposure yang berpotensi double count invoice/posting.

## Verifikasi yang selesai

| Pemeriksaan aktual | Hasil | Batas |
| --- | --- | --- |
| Vitest file kontrak baru | **33/33 PASS**, exit 0, 613 ms | Satu file baru; fixture in-memory, tidak ada fake DB yang disebut database nyata |
| API TypeScript | **PASS**, exit 0 | `tsc -p apps/api/tsconfig.json --noEmit`; tidak build/start layanan |
| ESLint | **PASS**, exit 0 | Dua file source/test baru |
| Prettier check | **PASS**, exit 0 | Dua file baru, konfigurasi dan ignore repo eksplisit |
| Review source dan pin lama | **Selesai** | Unit saldo lama tidak berubah; tidak mengulang 33 tes lamanya |

Kasus baru mencakup: capture valid dan empty-zero; unavailable/incomplete/missing; marker COMPLETE klien; copied/serialized/different capture view; normalisasi serta freezing context; scope salah; created_at sesudah capture; row truncation; total mismatch; invoice reattribution dengan count/total sama; kontrol grup hilang, duplikat, count/nilai/ID salah; format decimal tidak sah; aggregate di atas precision row; zero group dengan offset; permutasi dan input beku; penolakan field count/policy tambahan.

Semua pemeriksaan selesai, tidak ada proses tes yang masih berjalan. Tidak ada DB/SQL runtime, Auth/account/token/key/grant, server, browser, Next, PDF, instalasi, jaringan, Git atau publikasi. Tidak ada denial/I/O error baru yang teramati pada operasi batch ini; ini bukan pemeriksaan kesehatan HDD atau perubahan atas penolakan vendor terdahulu.

## Done, ongoing, attention dan langkah berikutnya

**Done:** unit saldo exact sebelumnya; kontrak capture internal, validasi kontrol terpisah, tes baru dan verifikasi kode. **Ongoing:** LOCAL-025/029 belum diterima penuh; belum ada reader canonical yang terikat jalur Finance. **Attention:** current CASH-only/ledger pending guard tetap berlaku, profil/policy kredit belum lengkap, real DB consistency dan effective authorization belum diuji.

Masih ada pekerjaan offline yang bernilai, tetapi bukan lapisan kontrak atau framework tambahan: **satu adapter reader canonical nonaktif untuk tujuan PAY-07/PAY-08**, mengikat row dan kontrol ke transaksi baca konsisten dan authorization Finance existing. Tahap source berikut harus mencocokkan schema/types first-party D:/F: yang berbeda sebelum menulis adapter; jangan menganggap definisi migration 55 otomatis terpasang pada D: atau database mana pun. Adapter adalah unit implementasi konkret berikutnya; batch kontrak ini ditutup tanpa menambah scaffolding atau memulai integrasi aktif.

Reader saldo dapat dikembangkan tanpa memilih limit/grace usaha. Verifikasi query/isolation/revocation nyata kelak memerlukan satu paket izin aktif terpisah yang menyebut target sintetis, schema, actor/permission yang benar-benar tersedia, operasi, budget dan cleanup; tidak ada izin aktif diminta/dibuat di sini. Menambah mock lagi tanpa adapter konkret tidak akan menyelesaikan gap integrasi.

Keputusan owner yang perlu dikumpulkan **sebelum ALLOW kredit**, terpisah dari implementasi reader saldo:

| Keputusan belum terkunci | Dampak bila belum tersedia |
| --- | --- |
| Scope limit company-wide atau per cabang (BR-AR-01) dan status/profile eligibility yang sah | Tidak dapat menetapkan batas transaksi eligible dari profile/default |
| Term efektif serta exception (BR-AR-03) | Tidak boleh mengarang due-date/term snapshot |
| Overdue BLOCK/WARN, threshold/grace dan versi efektif (BR-AR-02) | Tidak dapat mengaktifkan evaluasi overdue kredit |
| Authority, amount, expiry, customer/branch scope dan penggunaan override | Approval harga existing bukan approval kredit; tidak ada override implisit |

Selain keputusan usaha tersebut, hubungan posting/invoice/ledger dan perhitungan net new credit tanpa double count masih merupakan gap kontrak/implementasi finansial. Ini harus ditelusuri dan ditetapkan secara teknis terhadap formula locked, bukan meminta owner mengarang saldo atau memperlakukan saldo ledger sebagai full exposure confirm/post.

Rekomendasi: gunakan satu unit kerja adapter Finance yang konkret berikutnya, sambil merangkum keputusan kebijakan di atas dalam satu paket owner. Jangan mengaktifkan tombol CREDIT atau menambah permission/grant dari keberhasilan tes kontrak ini.
