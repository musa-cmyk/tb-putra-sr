# Pemetaan konfirmasi kredit LOCAL-025 / LOCAL-029

Tanggal: 26 Oktober 2026. Status: review read-only source dan kontrak selesai; implementasi kredit belum dimulai. Tidak ada aktivasi tombol atau perubahan kebijakan.

## Ringkasan keputusan teknis

Kredit merupakan gap domain yang nyata, terpisah dari blocker Next. L025-CRD-01 mengizinkan **menyimpan intent CREDIT**, tetapi secara eksplisit menahan konfirmasinya sampai pelanggan/profil, sumber piutang dan aturan kredit lengkap. Source konfirmasi terkini di F: masih menjalankan penolakan itu. Mengganti dropdown atau menghapus guard tidak menyelesaikan dependency.

Koreksi versi sumber penting: checkout D: belum memuat seluruh posting yang ada pada F:. Pemeriksaan 56 migration source first-party F: menemukan `receivable_ledger` pada migration 55. Tabel tersebut **sudah didefinisikan**, namun trigger pending menolak writer kredit/deposit. Tidak benar menyatakan ledger sama sekali belum ada pada semua versi. Sebaliknya, keberadaan definisi tabel tidak membuktikan writer, saldo, schema terpasang atau kredit siap.

**Progres tetap baseline 56,50%.** Tidak ada tes baru, runtime atau milestone acceptance baru; bobot seluruh PRD tidak dihitung ulang.

## 1. Authority dan acceptance

| Kontrak | Implikasi untuk kredit |
| --- | --- |
| PRD-SAL-003; BR-05.05 | Walk-in hanya cash; kredit perlu pelanggan teridentifikasi, profil/term/limit valid dan lulus policy/approval |
| BR-03.08..11 | Exposure canonical, pembatasan limit, overdue sesuai policy efektif, override terbatas dengan amount/expiry/approver/reason/customer/branch |
| BR-04.03; PRD-SAL-006 | Kredit diperiksa lagi pada finalisasi; stock/payment/credit/posting harus konsisten secara atomik |
| BR-05.02/06/07/11/12; PRD-PAY-002/005/007 | Payment + authorized receivable menutup amount due; due date dari invoice/business date + term snapshot; pembayaran parsial; ledger immutable dan aging dari due date/outstanding |
| AC-CMD-02-01..04 | Confirm DRAFT/RETURNED ke CONFIRMED/PENDING_APPROVAL; rejection tanpa efek parsial; versi dan idempotensi |
| AC-SAL-02-02/04/05 | Scope/role, kredit invalid, stale/retry/history aman |
| AC-CMD-03-01..04 | POST membentuk invoice/stock/AR atau cash secara atomik; tidak cukup menguji confirm |
| AC-REC-01-01..06 | Aging/exposure/limit dari server, as-of dan drill-down ledger, scope, stale report, saldo nol/credit dan aksesibilitas |
| AC-MST-02-04 | Perubahan kredit tanpa otoritas dan credit limit di bawah exposure ditolak |
| L025-CRD-01 dan kontrak settlement intent/registered CASH | Intent tersimpan bukan penerimaan uang atau izin kredit; CASH pelanggan terdaftar tidak mensyaratkan credit_allowed=true; CREDIT tetap tertutup tanpa sumber/aturan lengkap |

Workflow Payment §7 memberi urutan: customer → profil → outstanding + transaksi baru → eligibility/overdue/limit → term/due date → approval bila perlu → invoice dan ledger atomik. Ini melengkapi BR-03/05, bukan membolehkan default usaha baru.

## 2. Jalur source yang ada

1. `sales/confirm/workspace.tsx` menyimpan pilihan lewat SAL-04; tombol confirm memerlukan intent CASH canonical serta pilihan UI sama dengan order tersimpan. Pesan CREDIT menjelaskan dependency belum lengkap.
2. `SalesConfirmController` memakai `sales.order.confirm`, company dari actor/header yang cocok, Idempotency-Key dan konteks branch/warehouse/counter.
3. `authorizeSalesConfirm` memanggil `authorizeSalesPosContext`, memeriksa sesi/epoch/expiry/konteks, permission dan scope/DENY, mengunci order, memeriksa semua lokasi line, lalu membentuk grant terikat transaction/order/customer dan waktu server.
4. `SalesConfirmService.confirm` memakai transaksi serializable, otorisasi sebelum replay, versi/state, kemudian intent canonical. CREDIT tanpa customer menghasilkan `IDENTIFIED_CUSTOMER_REQUIRED`; CREDIT teridentifikasi menghasilkan `DEPENDENCY_UNAVAILABLE`. Snapshot CASH yang ada bukan snapshot keputusan kredit.
5. `readSalesCustomerBinding` membaca hanya ID/versi customer dan tipe aktif di company sama. Komentarnya secara eksplisit menolak pembacaan profil kredit/kontak/saldo atau pemberian izin Master.
6. Lookup customer hanya ID/customer_no/name untuk draf yang sah. Lookup bukan proyeksi kredit dan tidak boleh diperluas diam-diam menjadi endpoint Finance.
7. Pencocokan source F: membuktikan `SalesPostService` dan posting-context masih memerlukan CASH; witness migration 55 merekonsiliasi CASH dan menolak receivable yang terkait invoice CASH itu. Confirm CREDIT saja tidak membuka POST CREDIT.

## 3. Data canonical dan kelengkapannya

| Sumber | Data wajib / aturan | Keadaan yang teramati dari source |
| --- | --- | --- |
| `customers`, `customer_types` | Company, ID/versi, aktif/undeleted, tipe aktif; eligibility kredit perlu kebijakan yang sah | Binding identitas tersedia. `credit_allowed` ada pada tipe; tidak menjadi profil atau izin CASH |
| `customer_credit_profiles` | MASTER common fields, customer unik, credit_limit numeric(19,2), payment_term_days, credit_status, exposure_cache, last_reconciled_at | Tercantum Lock Database; tidak ditemukan definisi/permission terkait pada 56 migration source F: yang diperiksa; tipe customer yang diperiksa belum memuatnya |
| `receivable_ledger` | Company/customer, posting_id/sequence_no unik, occurred_at, invoice/allocation, signed amount_delta numeric(19,2), due_date, reference | Ada di F: `000055_atomic_pickup_cash.sql:50..60`; FK composite company; bukan bukti adanya row aktual |
| Guard ledger | Writer kredit/deposit belum dibuka | Migration 55:87..90 mendefinisikan exception SQLSTATE 23514 pada INSERT/UPDATE/DELETE. Ini temuan source, bukan eksekusi trigger atau verifikasi schema live |
| Invoice + payment allocation + posting | Link origin untuk rekonstruksi outstanding; net new credit dari nilai canonical, termasuk split payment bila didukung | CASH path tersedia di F:. Credit posting/read-model lengkap belum dibuktikan dari jalur yang diperiksa |
| Policy efektif | Scope limit, eligibility/status, grace/overdue, term dan override dengan versi/waktu efektif | Nilai usaha belum dipilih oleh L025-CRD-01; tidak boleh memakai rekomendasi sebagai default aktif |
| Override | Amount limit, expiry, approver independen, reason, customer/branch dan lineage approval | Engine F0-B tersedia; adapter/kontrak kredit khusus tidak ditemukan pada jalur yang dipetakan. Adapter harga existing bukan otoritas kredit |

Catatan: DEFAULT 0 pada rancangan schema bukan kebijakan persetujuan kredit. Row hilang, sumber gagal/tidak lengkap, cache kosong atau ledger tanpa reader yang sah tidak boleh ditafsirkan sebagai exposure nol. Snapshot lengkap dengan saldo nol harus dibedakan dari sumber tidak tersedia.

`exposure_cache` bukan source of truth. Rekonstruksi harus memakai row ledger yang unik, tidak menggandakan invoice asli dan saldo ledger untuk invoice sama. Signed credits/koreksi tidak boleh dibuang atau di-clamp tanpa dasar. `sales_invoice_id` nullable harus ditangani secara eksplisit; baris tanpa invoice tidak boleh hilang dari rekonsiliasi customer.

## 4. Permission dan approval

- Sales yang terbukti pada source: `sales.order.read`, `sales.order.confirm`; perubahan customer/intent memakai `sales.order.update` dengan versi/idempotensi existing. Tidak ada hak Finance tambahan yang otomatis mengikuti grant Sales.
- Lock API §5 menetapkan prefix `finance.customer_credit`: `.create`, `.read`, `.update`, `.deactivate` untuk CRUD profil. Ini **definisi kontrak yang direncanakan**, bukan bukti katalog/assignment aktif. Referensi prefix tersebut tidak ditemukan pada 56 migration source F: yang diperiksa. Database permissions/role assignments tidak dibaca.
- F0-B controller yang diperiksa memakai `approval.action.create`; maker permission berasal dari adapter, approver role/scope dari policy snapshot, dan checker independen tetap wajib. Tidak menciptakan nama izin override baru atau menganggap role Owner/System Admin otomatis berwenang.
- Adapter order approval existing memakai `sales.order.approve` dan validasi harga bawah minimum. Memakai kembali core F0-B kelak memerlukan adapter/subject kredit yang benar, bukan menganggap persetujuan harga mencakup kredit.
- Overdue SLA pada approval queue berbeda dari overdue piutang. SLA/expiry request tidak menentukan grace invoice atau masa berlaku override kredit.
- Kebutuhan menampilkan limit/exposure kepada Sales harus mengikuti kontrak Finance/least privilege. Internal credit-decision port yang terikat Sales tidak otomatis mengizinkan UI membaca profil atau ledger mentah.

## 5. Invariant yang harus dipertahankan

1. Company berasal dari actor; seluruh customer/profile/invoice/allocation/ledger/approval harus berada pada company yang sama. Branch/warehouse/counter dan seluruh line mengikuti scope/DENY terbaru.
2. Grant/context/waktu server terikat transaksi; body/UI/cache tidak menjadi sumber limit, exposure, term atau approval.
3. Perubahan intent/customer melalui command sah menaikkan versi dan memerlukan evaluasi ulang snapshot harga/persetujuan. Draft tidak menambah exposure.
4. Confirm tidak menciptakan AR atau menerima uang. POST kredit kelak harus mengikat invoice, AR, stock/reservation, audit/outbox dan idempotensi secara atomik.
5. Exposure/eligibility diperiksa lagi saat commit/posting. Dua transaksi customer sama, perubahan profil, pembayaran atau override paralel harus tidak menyebabkan limit lolos ganda. Lock order saja tidak membuktikan serialisasi exposure per customer.
6. Due date memakai business/invoice date dan term yang disnapshot; perubahan master kemudian tidak mengubah histori. Jangan memakai tanggal klik UI atau mengubah invoice lama.
7. Replay harus mengembalikan receipt lama setelah otorisasi terkini; key/payload berubah ditolak. Tidak membuat posting kedua karena hasil transport tidak pasti.
8. History/ledger immutable; koreksi melalui entry kompensasi. Guard CASH/ledger pending dan core F0-B tidak dilemahkan sebagai jalan pintas.

## 6. Gap implementasi versus keputusan bisnis

**Dapat disiapkan offline tanpa nilai kredit usaha baru:** rekonstruksi saldo ledger dari snapshot sintetis lengkap, exact decimal, rekonsiliasi per customer/invoice/row tanpa invoice, deteksi duplikasi/foreign scope/incomplete input; rancangan DTO internal dan draft reader/schema yang tidak diaktifkan. Ini belum memberi keputusan ALLOW kredit.

**Memerlukan keputusan/kontrak yang belum lengkap sebelum eligibility diaktifkan:** scope limit company-wide/per branch (BR-AR-01), status eligibility yang sah, overdue BLOCK/WARN/threshold/grace (BR-AR-02), term efektif dan exception (BR-AR-03), serta authority/amount/expiry/scope/penggunaan override. L025-CRD-01 secara eksplisit tidak memilihnya. Jangan menetapkan angka atau enum sendiri.

**Memerlukan tahap runtime terpisah:** penerapan schema/profil/permission definitions dan assignments yang disetujui; reader database yang lengkap; concurrency dan rollback riil; atomic invoice/AR/payment/stock; effective approval dan revocation; HTTP/browser dan recovery. Semua tidak dijalankan pada review ini.

Untuk membentuk full exposure sesuai BR-03.08 dan workflow §7, hubungan invoice/posting/ledger harus menjelaskan bagaimana menghindari hitungan ganda. Belum ada implementasi lengkap yang membuktikannya. Proyeksi ledger sederhana tidak boleh diberi label sebagai credit decision final atau total exposure lengkap.

## 7. Unit kerja berikutnya yang direkomendasikan

**Rekonstruksi outstanding ledger read-only, offline dan belum terhubung ke confirm.** Satu fungsi domain di area canonical receivables dan tes terarah; tidak membuat framework, endpoint, permission, grant atau migration aktif.

Input hanya snapshot ledger yang disediakan caller terpercaya beserta identitas/sumber kelengkapannya; bukan body klien. Gunakan field Lock Database/migration 55 dan arithmetic exact existing. Hasil berupa saldo terurai per invoice, baris tanpa invoice, total customer dan rekonsiliasi, bukan ALLOW/DENY kredit. Missing/incomplete source harus berbeda dari complete-empty zero; duplicate posting/sequence atau scope salah tidak diabaikan.

Kasus minimum: debit/credit/partial settlement, multi-invoice, baris tanpa invoice, zero balance yang sah, duplicate key, scope/customer salah, input incomplete dan batas decimal/overflow tanpa rounding diam-diam. Tidak menghitung grace/aging policy, tidak menambah credit reservation, tidak membaca DB atau mengubah guard pending. Unit ini bernilai bagi LOCAL-029 dan menyediakan sumber numerik yang dapat dipakai kemudian, sambil menunggu keputusan policy.

Tahap setelahnya adalah kontrak reader/schema/profil dan policy bersama, baru binding confirm/posting yang lengkap. Mengaktifkan tombol bukan unit kerja yang layak sekarang. Saldo sintetis/ledger adalah pekerjaan implementasi; tidak meminta owner mengarang saldo sebagai pengganti source canonical.

## 8. Bukti yang dipakai dan batas review

- Kontrak PRD, Business Rules, Lock API/Database, Workflow Sales/Payment dan governance LOCAL025 dibaca dari D: yang diizinkan.
- Bukti historis `LOCAL025_BAGIAN_3_2026-10-15.md` mencatat pengujian intent serta penolakan CREDIT; tidak dipakai sebagai bukti credit sale/AR positif. Angka progres historis 53% di laporan itu tidak mengganti baseline kini 56,50%.
- First-party F: dicocokkan melalui mekanisme akses resmi, tanpa vendor: confirm, posting/context, tipe customer/schema dan referensi pada 56 migration source. Tidak ada I/O error atau denial baru yang teramati pada pembacaan tersebut; bukan pemeriksaan kesehatan drive.
- Tidak ada tes yang dijalankan ulang. Tidak ada DB/query SQL, source code execution, akun/token, layanan, browser, install, perubahan source/kontrak/guard/ACL, Git atau publikasi. Hanya laporan analisis baru ini yang ditulis di D:.
- Schema terpasang, data/saldo, grants dan proses live tidak diperiksa. Tidak menyebut keadaan live sebagai PASS atau ledger kosong.
- Tiga file vendor Next yang pernah ditolak tidak dicoba ulang, tidak dibaca lewat alias/salinan lain. Salinan runtime F: dan seluruh WIP/evidence dipertahankan.

Hash empat input F: yang diamati:

| Input first-party relatif terhadap workspace/pricing-foundation | SHA256 |
| --- | --- |
| `packages/database/migrations/000055_atomic_pickup_cash.sql` | `462a5a47bf2f28077a5b3b565d74b0c7ad5a1c4d584af6aeccc1e2ef79f190dc` |
| `apps/api/src/modules/sales/sales-confirm.service.ts` | `217190b7987e3a9d4a90a00db68b199033e89f2877df40f481e98bcf979e67b8` |
| `apps/api/src/modules/sales/sales-post.service.ts` | `541d463fb290d4bd07de02fc43d4ec97bcf953cff4410aa907181bec4c28786e` |
| `packages/database/src/customer-types.ts` | `696dfdb58261233f7bb750328de2c97bc6d0b11d9067d2c903a979a6a2959dec` |

Kesimpulan: pemetaan selesai; unit outstanding offline dapat disiapkan tanpa keputusan limit/grace baru. Full konfirmasi kredit tetap menunggu kelengkapan data, policy, authority dan pembuktian atomik. Tidak ada implementasi atau runtime kredit yang dimulai pada tahap read-only ini.
