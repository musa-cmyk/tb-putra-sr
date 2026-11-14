# Adapter reader canonical Finance — hasil offline

Tanggal: 26 Oktober 2026. Status: satu adapter source nonaktif dan tes driver sintetis selesai. Tidak ada koneksi atau SQL yang dijalankan pada database/SQL engine.

## Ringkasan dan progres

`ReceivableCanonicalReader.captureCustomer()` merangkai pembacaan satu customer dengan transaksi `REPEATABLE READ`, access mode `READ ONLY`, company dari actor server, permission/scope Finance, waktu capture database, seluruh row ledger dan dua query kontrol independen. Hasil melewati kontrak snapshot dan unit saldo exact existing sebelum dapat dikembalikan. Kegagalan tidak mengembalikan row/saldo parsial dan tidak dicoba ulang.

Ini adalah **primitive capture per customer untuk tujuan PAY-07/PAY-08**, bukan implementasi lengkap kedua endpoint. Tidak ada route, provider/module registration, DTO publik, daftar/pagination customer, filter aging, export, permission/catalog assignment, migration atau kebijakan kredit baru.

**Baseline progres tetap 56,50%.** Belum ada acceptance integrasi database/HTTP/browser atau penghitungan ulang bobot PRD. Mock tidak menaikkan milestone LOCAL-025/029.

## Requirement dan kontrak yang dipakai

- Lock API PAY-07 `GET /api/v1/receivables` dan PAY-08 `GET /api/v1/customers/{customerId}/receivable-ledger`, permission `finance.receivable.read`.
- BR-03.08 / L025-CRD-01: piutang harus canonical; missing source tidak menjadi saldo/exposure nol dan cache bukan ledger.
- BR-05.11/12 dan Lock Database `receivable_ledger`: histori immutable, signed decimal exact dan saldo per invoice dapat direkonsiliasi. Tidak menebak aturan sign/reversal atau economic-date filter.
- AC-REC-01-02/03/05: permission/scope boundary, ledger drill-down cocok dengan saldo dan waktu capture; pembayaran paralel membutuhkan snapshot konsisten. Unit ini mendukung desain serta pengujian adapter, bukan kelulusan AC end-to-end.
- Pola first-party `SalesReadService` dan `ReportFoundationService`: transaksi repeatable-read/read-only serta pemeriksaan sesi, permission dan effective scope di server. `AccessPolicyService` dipakai tanpa modifikasi.
- Kysely terpasang 0.29.5: API `transaction().setIsolationLevel().setAccessMode()` diperiksa dari deklarasi paket yang tersedia dan dipakai langsung, tanpa dependency baru.
- Field ledger mengikuti Lock Database dan definisi migration 55 first-party F: yang telah sah dibaca pada pemetaan sebelumnya. Checkout D: berakhir pada migration 47 dan belum mempunyai tipe tabel ledger tersebut. Adapter menggunakan SQL parameterized dengan field eksplisit sebagaimana pola raw SQL existing; tidak mengarang atau menambahkan schema/type global agar seolah terpasang.

## File berubah dan pin

Hanya dua file source/test baru serta laporan baru ini di D:. Source F:, salinan dependensi lengkap/parsial, vendor, WIP dan evidence lama tidak diubah.

| File baru | SHA256 |
| --- | --- |
| `apps/api/src/modules/receivables/receivable-canonical-reader.ts` | `114ffeba3dbfb240faf121f30a05954be1d12ecfd01bff9b09f92b505319f487` |
| `apps/api/test/unit/receivable-canonical-reader.test.ts` | `dc4f85b12c5cec132a26481726bfbd2eaea6571740ffa6cc7c533d59f8a9b0f3` |

Pin empat file lama diperiksa dan tetap cocok, tanpa mengulang 33 tes saldo atau 33 tes snapshot:

| File tetap | SHA256 |
| --- | --- |
| `receivable-ledger-projection.ts` | `14f1a02106852150ccd8bfe6a8ba1c637b4430a6e3e315f042b2d528b20a3a4e` |
| `receivable-ledger-projection.test.ts` | `93b7145e0ad06b054053ba5568acb21ad1fe60ca84e329c5866ac87f68ed8f74` |
| `receivable-snapshot-contract.ts` | `2154130c54a09ddaa65b4015846eef7b9831b281e5423ad1debe787480634dfe` |
| `receivable-snapshot-contract.test.ts` | `2c4f0de7d92497ce1b897a28e43feceadfcfbefc438e764b134dc840d86f3638` |

## Pengaitan konkret

1. Caller adalah komposisi server setelah authentication existing; actor bukan body klien. Actor dan customer UUID divalidasi, identitas server disalin/dibekukan sebelum await. Company tidak dapat diganti filter/request body. Parameter customer adalah pilihan resource yang tetap harus berada dalam company tersebut.
2. Satu transaksi Kysely dikonfigurasi repeatable-read/read-only. Di dalamnya sesi user harus aktif, belum revoked/expired dan epoch sesuai; permission `finance.receivable.read` dicek melalui AccessPolicyService pada executor transaksi yang sama. Tidak ada update sesi/last-seen atau penerbitan token.
3. Adapter hanya mendukung otoritas penuh perusahaan tanpa effective DENY. Branch-only atau scope dengan DENY ditolak sebelum customer/ledger dibuka. Ini batas dukungan adapter yang gagal tertutup, bukan kebijakan limit kredit company-wide. Tidak mengabaikan DENY dan tidak menyajikan saldo subset sebagai total customer. Dukungan scope lebih halus menunggu atribusi canonical row ke scope terkait; tidak diputuskan diam-diam.
4. Customer diperiksa dengan predicate company/id yang sama. Missing/foreign customer adalah scoped 404, bukan saldo nol. Pembacaan histori tidak menghapus efek ledger hanya karena master kemudian nonaktif/deleted; query parent tidak menyaring status master tersebut.
5. captured_at berasal dari `clock_timestamp()` pada transaksi tersebut. Tidak memakai waktu body atau fallback clock lokal. Timestamp adalah metadata waktu capture, bukan economic-date cutoff atau jaminan bahwa setiap commit sebelum clock itu masuk MVCC view.
6. Query row mengambil seluruh field ledger yang dipersyaratkan, tanpa LIMIT/OFFSET, filter status atau tanggal tersembunyi. UUID company/customer diparameterkan. Timestamp Date dari driver diserialisasi ISO; amount_delta dipilih sebagai text dan due_date diformat YYYY-MM-DD, NULL dipertahankan.
7. Query kontrol total membaca COUNT dan SUM langsung dari ledger. Query kontrol kedua membaca COUNT/SUM GROUP BY invoice, termasuk invoice NULL. Keduanya memakai predicate company/customer identik pada executor transaksi yang sama; tidak dihitung dari array hasil query row atau exposure_cache.
8. Adapter membuat binding snapshot internal sendiri dan memasok kedua observasi. Marker/count/control klien tidak menjadi parameter adapter. Kontrak snapshot memvalidasi kesesuaian; unit saldo exact existing mengerjakan aritmetika. Row output internal disalin lalu dibekukan.
9. Mismatch/mapping invalid menggagalkan callback sehingga transaksi read dibatalkan oleh Kysely. Driver error mengembalikan UNKNOWN dengan tahap aman dan SQLSTATE lima karakter bila tersedia. Tidak menyertakan pesan driver, connection string, SQL atau nilai data. Known authentication/authorization/404 errors memakai AppError existing.
10. Hasil hanya keluar setelah transaction execute berhasil. Commit gagal tetap UNKNOWN walaupun query/rekonsiliasi sebelumnya cocok. Tidak ada retry, business write, perubahan status, audit/outbox write atau credit decision.

Jalur sukses source merancang delapan pembacaan: sesi, permission, scope, customer, clock, row, total control dan group control, ditambah kontrol transaksi. Ini jumlah pada rancangan/fake driver, **bukan operasi database aktual dalam turn ini**.

## Pengujian aktual

| Pemeriksaan | Hasil | Batas bukti |
| --- | --- | --- |
| Vitest satu file baru | **29/29 PASS**, exit 0, 11,47 detik | Kysely compiler/executor asli dengan driver in-memory; tidak memakai PostgreSQL, PGlite, Pool atau jaringan |
| Satu kasus fixture error yang terdampak lint fix | **1/1 PASS**, 28 deselected, exit 0, 1,14 detik | Pengulangan satu kasus dari 29, bukan kasus ke-30 |
| API TypeScript | **PASS**, exit 0 | `tsc -p apps/api/tsconfig.json --noEmit`, source tidak berubah setelah hasil ini |
| ESLint dua file baru | **PASS akhir**, exit 0 | Tiga keluhan awal berasal dari tipe rejection di fake driver; diubah menjadi Error nyata pada fixture |
| Prettier check dua file baru | **PASS akhir**, exit 0 | Konfigurasi dan ignore repo eksplisit |
| Review source/predicate dan pin | **Selesai** | Tidak memakai Git, tidak membaca ulang vendor yang ditolak atau mengulang suite lama |

Kasus 29 mencakup:

- satu acquire/transaction/commit/release, setting repeatable-read/read-only dan urutan source query;
- parameter company/customer identik pada tiga query ledger, tidak ada paging/filter tersembunyi atau write;
- decimal/text/date/null mapping, row beku dan saldo cocok dengan kontrol terpisah;
- customer lengkap dengan nol versus missing/foreign customer;
- sesi ditolak, permission hilang atau explicit permission DENY;
- company DENY, branch-only dan child DENY tanpa pembukaan row;
- UUID/resource invalid, actor extra field dan perubahan actor caller ketika await;
- failure BEGIN, authorization query, customer, clock, row, total, group dan COMMIT, tanpa retry/partial result;
- SQLSTATE aman versus kode/pesan error sintetis yang tidak boleh dibuka;
- driver count invalid/unsafe integer, truncated rowset, group mismatch/hilang;
- clock invalid tanpa fallback serta field nullable yang hilang tetap ditolak.

Permission/scope evaluation pada tes memakai AccessPolicyService existing, tetapi seluruh hasil baca diberikan fake driver. Tes membuktikan komposisi/query yang dibangun dan respons failure yang dirancang. Tes **tidak menjalankan atau memvalidasi SQL pada engine**, FK/constraint terpasang, MVCC PostgreSQL, plan/performance, lock, rollback/commit koneksi nyata atau revocation paralel. Receipt release/rollback pada tes adalah event driver palsu, bukan cleanup runtime nyata.

Seluruh proses pemeriksaan selesai. Tidak ada DB/Auth runtime, akun/token/key/grant, Next/server, browser, PDF, install, jaringan, perubahan security/ACL/guard, commit/push/merge/deploy atau publikasi. Pembacaan beberapa nama file kandidat yang ternyata tidak ada dihentikan sebagai file-not-found biasa; tidak ada denial baru atau I/O device error teramati. Tidak ada akses ke tiga vendor Next yang ditolak, dan tidak ada klaim kesehatan HDD.

## Kesiapan integrasi dan blocker nyata

**Done:** adapter per-customer konkret, pengaitan dua unit existing, query source/control, failure stages dan 29 kasus baru. **Ongoing:** Finance read belum terhubung endpoint dan LOCAL-025/029 belum diterima. **Attention:** tidak boleh menyebut database consistency atau ALLOW kredit terbukti dari hasil ini.

1. Schema/type/runtime D:/F: belum satu baseline. Harus ditetapkan target source/schema yang sah untuk integrasi; keberadaan migration 55 dalam source F: bukan bukti schema database mana pun terpasang. Bila tabel tidak ada, source failure tidak diubah menjadi nol dan tidak memicu pembuatan schema otomatis.
2. PAY-07 customer listing/filter/paging dan PAY-08 public response/ledger paging belum diimplementasikan. Adapter ini memasok satu capture lengkap yang dapat dipakai kedua jalur, bukan seluruh endpoint atau aging/export. Scope branch/warehouse/counter parsial belum dapat dipastikan dari ledger yang mempunyai invoice NULL dan asal referensi beragam; tetap ditolak sampai atribusi canonical jelas, tanpa perluasan grant.
3. Sumber migration 55 memiliki guard pending credit/deposit writer. Positive fixture ledger database tidak boleh dibuat dengan menonaktifkan guard, mengubah schema bisnis atau menyebut mock sebagai canonical data. Rencana uji positif nyata harus menyebut cara pembentukan ledger sintetis yang sah; belum disiapkan/dijalankan di sini.
4. Finance permission/session efektif, independent control query, transaction isolation dan revocation aktual belum diuji. Actor harus tetap berasal dari guard existing pada integrasi nanti. Snapshot repeatable-read tidak menjamin melihat revoke yang commit sesudah snapshot dimulai; jangan mengklaim concurrent revoke langsung terbukti aman.
5. captured_at dan capture belum disimpan sebagai receipt laporan historis. Reproduksi laporan lama ketika sumber berubah, kesegaran untuk credit commit dan full exposure tanpa double-count tetap pekerjaan integrasi finansial.

## Langkah berikutnya dan keputusan owner

Tidak menambahkan kontrak/harness baru setelah adapter ini. Unit teknis berikut yang bernilai adalah **pengaitan Finance read pada baseline source/schema yang disepakati**, dengan DTO/listing/scope sesuai PAY-07/PAY-08 dan negative authorization. Ini masih harus memisahkan pembacaan saldo dari aktivasi eligibility kredit. Uji database nyata baru layak setelah target serta fixture ledger yang sah jelas; bila diperlukan, satu paket persetujuan aktif harus menjelaskan target sintetis, schema, akun/permission, cara fixture, jumlah operasi, budget dan cleanup, tanpa membuka DB lama atau memberi izin diam-diam kepada actor Sales.

Keputusan usaha yang benar-benar memerlukan owner sebelum CREDIT diaktifkan tetap satu paket: scope limit company/per branch, profile/status eligibility sah, term efektif/exception, overdue BLOCK/WARN + threshold/grace, serta authority/nominal/expiry/scope/pemakaian override. L025-CRD-01 tidak memilihnya. Rekonsiliasi posting/invoice/ledger dan net-new-credit terhadap formula locked adalah pekerjaan kontrak teknis, bukan meminta owner mengarang saldo.

Tidak ada izin aktif diminta/dibuat atau attempt dijalankan pada batch ini. Hasil adapter mendukung langkah integrasi yang konkret; tidak menjadi alasan menambah scaffold atau tes simulasi tanpa keputusan integrasi berikutnya.
