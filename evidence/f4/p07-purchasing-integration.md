# P06 final checkpoint dan P07 Purchasing UI

Tanggal: 9 Oktober 2026 (Asia/Jakarta). Baseline:
`17ad6f0cbd7eed14726177d413e9021cabf620ee`, branch `main`.

## Batas dan sumber kontrak

Audit membaca AI_CONTEXT, INDEX, governance aktif, PRD 11.5, BR-08,
workflow Purchasing, lock DB/API, OpenAPI aktual, wireframe PUR-01/02,
AC-PUR-01/02 dan AC-CMD-08. Addendum
`00-governance/F4_PURCHASING_CORE_ADDENDUM_v1.0.md` menentukan kontrak F4
terbaru, termasuk DEC-009A dan DEC-011A. Label historis SENT, Reversed dan
posting payable dalam workflow lama tidak mengalahkan batas addendum.

Scope perubahan: frontend Operations Web, regression test dan evidence.
Tidak ada perubahan backend, migration, skema, OpenAPI/generated client,
dependency, policy bisnis atau database aktif. Tidak ada commit, push, merge,
deployment atau operasi stash. Test browser memakai fixture terisolasi;
fixture tidak dimuat ke aplikasi atau database sebagai transaksi nyata.

## P06 checkpoint

Seluruh 13 file P06 awal diperiksa dan diambil snapshot sebelum P07 pada
`.local/p06-p07-20261009/p06-snapshot.json`. Dua belas file tetap identik;
tambahan pada file tes Playwright Transfer menunggu route tujuan dan title metadata Next
sebelum berinteraksi/Axe, setelah kegagalan nyata saat transisi route. Assertion title,
overflow dan seluruh aturan Axe tetap dijalankan.

- Semua pembacaan transfer memerlukan `transfer.read`; timeline audit tambahan
  `audit.read`; rekonsiliasi ledger tambahan `inventory.ledger.read`.
- Create/update/request/cancel/dispatch/receive/discrepancy.resolve/complete
  tetap memakai permission granular dan command kanonis. Server memeriksa
  company/branch/warehouse/DENY dan kedua konteks untuk aksi terkait.
- Dispatch parsial, receipt parsial, exact decimal, If-Match dan key idempotency
  dipertahankan. Receiving saat SHIPPED tidak dibuka; final dispatch harus
  mengantar ke IN_TRANSIT. Completion tetap command terpisah setelah rekonsiliasi.
- Resolusi discrepancy menggunakan approval F0-B dan versi discrepancy.
  Histori dispatch/receipt/audit dibaca, bukan direkonstruksi sebagai bukti palsu.
- Tidak ada direct stock/balance/ledger mutation atau timer/alert sukses.
- Bukti sebelumnya: 203 UI tests, 8 backend/migration tests, 10 Playwright
  executions dan 48 screenshot pada `.local/stitch-transfer-20261008/`.
- Pemeriksaan ulang awal: **37 PASS, 0 FAIL**, 3 suite, meliputi 29 Transfer UI
  dan 8 backend/migration tests (`logs/p06-check.log`).

**P06 SIAP CHECKPOINT.** Tidak ditemukan blocker kritis. Seluruh 10 eksekusi
browser Transfer lulus pada putaran gabungan terakhir; 48 screenshot baru
memverifikasi 1280/820/390 px, overflow dan Axe.

## Pemetaan P07 route → API → permission

Semua endpoint berikut berawalan `/api/v1`. Setiap resource memerlukan sesi
terautentikasi dan company context. Backend tetap menerapkan scope efektif,
branch/warehouse dan DENY, termasuk GR yang ditautkan invoice. UI tidak
menyimpulkan authority dari nama role.

| Workspace / route kanonis | API | Permission |
| --- | --- | --- |
| Overview `/purchasing` | Tidak ada aggregate endpoint; navigasi difilter permission | Salah satu permission baca workspace; tanpa statistik perusahaan rekaan |
| Supplier `/purchasing/suppliers[/{id}]` | GET `/master/suppliers[/{id}]`; POST koleksi; PATCH detail; POST `/{id}/deactivate` | `master.supplier.read/create/update/deactivate` sesuai aksi |
| Contacts, dalam detail supplier | Kontak dari GET supplier; POST/PATCH `/master/suppliers/{id}/contacts[/{contactId}]`; POST contact `/deactivate` | `master.supplier_contact.read/create/update/deactivate` terpisah |
| PO `/purchasing/orders[/{id}]` | GET/POST `/purchase-orders`; GET/PATCH `/{id}`; POST `/{id}/submit`, `/mark-sent`, `/cancel`, `/close` | `purchase.order.read/create/update/submit/send/cancel/close` |
| Approval melalui `/approvals/{id}` | GET `/approval-requests/{id}`; POST `/{id}/actions` pada workspace F0-B yang sudah ada | `approval.request.read`, `approval.action.create`; checker/policy server, tanpa self-approval |
| Receiving Queue `/purchasing/receiving` | GET `/purchase-orders?receiving_queue=true`; buka PO dan POST `/goods-receipts` | `purchase.order.read`; tambahan `purchase.receipt.create` untuk draft GR |
| GR `/purchasing/goods-receipts[/{id}]` | GET/POST `/goods-receipts`; GET `/{id}` dan `/options?warehouse_id=…`; POST `/{id}/post`, `/{id}/reverse` | `purchase.receipt.read/create/post/reverse` |
| Invoice `/purchasing/invoices[/{id}]` | GET/POST `/supplier-invoices`; GET `/{id}` termasuk matching facts | `payable.invoice.read/create`; tidak menawarkan Finance POST |
| Receipt policies `/purchasing/receipt-policies` | GET/POST `/master/skus/{skuId}/receipt-policies`; PATCH `/{id}`; POST `/{id}/deactivate` | `master.sku_receipt_policy.read/create/update/deactivate` |
| SKU/UOM/barcode selector | GET `/master/products`, `/master/products/{id}/skus`, `/master/skus/{id}/units`, `/master/barcodes/{barcode}` | `master.product.read`, `master.sku.read`, `master.sku_unit.read`; barcode memakai `master.sku.read` |
| Context picker | GET `/me/contexts` | Sesi aktif; context yang diizinkan server |

Alias `/purchasing/receipts[/{id}]` dan `/master/suppliers[/{id}]` tetap
menggunakan implementasi workspace yang sama. Navigasi P07 hanya menunjuk
route Purchasing kanonis; tidak ada command atau business workspace kedua.
Standalone contact API tetap tersedia di backend; UI memakai nested contact
dengan supplier owner yang jelas.

## Implemented versus remaining

| Area | Implemented |
| --- | --- |
| Overview | Kartu workspace berpermission, penjelasan alur dan batas domain, tanpa angka aggregate palsu |
| Supplier | List/search/pagination, detail profil, create/edit, masked tax preservation, deactivate, kontak beserta field dan permission tersendiri |
| PO | List/form/detail, snapshot komersial, quantity/UOM/discount/tax/totals, receipt/invoice progress, submit/resubmit, generic approval link, sent evidence, cancel/close dengan reason |
| Queue | Filter server untuk APPROVED/PARTIAL_RECEIVED, sisa penerimaan dan draft GR dari PO |
| GR | List/create/detail, frozen PO lineage dan scanner, accepted/rejected, destination/quarantine, batch/expiry, discrepancy, separate posting, partial reversal linked ke baris asli, histori reversal dan policy saat posting |
| Invoice | Draft form/list/detail, status matching dan commercial facts server; tidak menyebut MATCHED berdasarkan perhitungan browser |
| Receipt policies | SKU selector, explicit true/false (tanpa default), company scope, effective interval guidance, create/edit/deactivate, refresh/conflict handling |
| State/security | Permission query/form gates, canonical per-resource filters, cached data disembunyikan saat read gagal, refresh setelah conflict, scope-keyed remount/cache, pagination kembali/lanjut |
| Presentation | Scoped CSS Module, tokens global, `@tbpsr/ui` PageShell/Notice/StatusBadge, AppHeader, kartu metrik halaman, responsive navigation dan tabel scroll keyboard |

Command tetap melalui `purchasingCommand`/`apiRequest` dan session recovery
yang ada: stable idempotency key per payload, current expected_version/If-Match,
CSRF/session/auth boundary dan single-flight refresh. Tidak ada optimistic stock
posting. Backend menjaga transaksi Inventory, ledger/balance, audit/outbox,
partial/concurrent receipt, reversal cumulative limits dan immutable origins.

Remaining / batas yang disengaja:

- Tidak ada endpoint PATCH GR draft pada kontrak aktual; UI tidak mengarang
  edit/delete atau cancellation command GR.
- Invoice F4 hanya DRAFT/matching, tanpa AP, pembayaran, settlement atau public
  Purchase Return workflow. Rematching manual bukan command yang tersedia.
- Tidak ada aggregate Purchasing API; metrik list diberi label **halaman ini**.
- Selector master saat ini membaca satu halaman maksimal 100. Pencarian master
  skala besar dan assisted invoice GR-line picker dapat menjadi slice UX berikutnya;
  input lineage invoice saat ini memakai ID kanonis dan tetap divalidasi server.
- Threshold, tolerance, tax/costing/non-PO/numbering/settlement CONFIG/PENDING
  tidak diberi default oleh frontend. Konfigurasi/otoritas yang kurang tetap
  menghasilkan error server, bukan authority atau policy otomatis.

## Files changed

P06: 13 file sebelumnya tetap WIP, sesuai daftar pada
`evidence/f2-a/stitch-transfer-integration.md`; hanya tambahan assertion metadata
pada `e2e/inventory-transfer-ui.spec.ts` selama checkpoint ini, beserta assertion URL tujuan.

P07 menambah/mengubah 10 file:

1. `apps/operations-web/app/components/app-header.tsx`
2. `apps/operations-web/app/purchasing/purchasing-workspaces.tsx`
3. `apps/operations-web/app/purchasing/purchasing-workspace.tsx` (baru)
4. `apps/operations-web/app/purchasing/purchasing-workspace.module.css` (baru)
5. `apps/operations-web/app/purchasing/purchasing-editor.tsx`
6. `apps/operations-web/app/purchasing/supplier-contacts.tsx`
7. `apps/operations-web/app/purchasing/receipt-policies/page.tsx`
8. `apps/operations-web/test/purchasing-ui.test.tsx`
9. `e2e/purchasing-workspaces-ui.spec.ts` (baru)
10. `evidence/f4/p07-purchasing-integration.md` (baru)

## Verifikasi

Bukti lokal di `.local/p06-p07-20261009/`, diabaikan Git. Log/trace putaran
gagal dipertahankan; hasil final tidak menimpa evidence lama.

| Pemeriksaan | Hasil / evidence |
| --- | --- |
| P06 targeted UI/backend/immutability | 37 PASS, 0 FAIL; `logs/p06-check.log` |
| Purchasing targeted UI | 35 PASS, 0 FAIL; `logs/p07-unit-02.log` |
| Seluruh Ops UI + F4 real Nest HTTP/quantity/API contract + Inventory read/post/adjustment/opname/transfer | 318 PASS, 0 FAIL, 26 suite; `logs/p07-regression-01.log` |
| Seluruh Ops UI setelah perbaikan markup terakhir | 221 PASS, 0 FAIL, 18 suite; `logs/p07-ui-final.log` (subset dari 318, bukan tambahan) |
| Operations UI typecheck | PASS; `logs/p07-type-final.log` |
| API typecheck | PASS; `logs/p07-api-type.log` |
| Changed-file ESLint | PASS, 19 TS/TSX; `logs/p07-lint-final-02.log` |
| Final browser/responsive/accessibility | 24 PASS, 0 FAIL, 0 SKIPPED; `logs/p07-browser-04.log`, `playwright-04/` |
| Final changed-file Prettier | PASS, 21 source files; `logs/p07-format-final-02.log`; Markdown dikecualikan oleh konfigurasi repository |
| Diff / secret / scope review | PASS; `git diff --check`, `source-review.json`: 0 nilai secret lokal, private key, JWT, .env atau file di luar scope |
| Native PostgreSQL full campaign / active runtime / production deployment | NOT RUN untuk perubahan frontend ini; HTTP integration memakai database PGlite terisolasi |

Real HTTP F4 suite memeriksa supplier, contact, policy RBAC/OCC/overlap,
approval independen, GR exact-once stock, invoice, wrong company/checker,
partial reversal PENDING tanpa stock effect dan retry. Browser tests menguji
interaksi UI serta payload dengan mock API, **bukan bukti transaksi database**.

Kegagalan yang ditemukan: TypeScript optional label/test option, tiga lint issues
test, accessible link name regression, fixture navigation tanpa cookie persisten,
struktur definition-list metrik, selector dropdown, serta race metadata/navigasi pada tes browser. Perbaikan tidak
mengurangi assertion permission/state, menonaktifkan Axe, atau mengubah backend.

**P07 integrasi frontend PASS untuk scope teruji.** Putaran terakhir mencakup
10 eksekusi Transfer, 4 regresi F4 lama dan 10 eksekusi P07 baru. Tersedia
120 screenshot: 48 P06 dan 72 P07, pada desktop 1280, tablet 820 dan mobile
390 px; dua proyek Playwright juga mempertahankan workflow mobile 360.
Screenshot desktop/mobile overview diperiksa visual. Setiap capture memeriksa
overflow halaman dan Axe tanpa menonaktifkan aturan. Tabel lebar tetap dapat
di-scroll melalui keyboard dalam container.

Tidak ada failure tersisa pada suite yang dijalankan atau keputusan bisnis baru
yang diperlukan. Putaran browser 01–03 dan typecheck/lint awal yang gagal tetap
tersimpan bersama trace dan konteks kegagalan. Pengujian native PostgreSQL penuh
dan smoke aktif tidak dijalankan ulang untuk integrasi frontend ini.

HEAD tetap `17ad6f0cbd7eed14726177d413e9021cabf620ee`; tag F2-A tetap
`4300d8fded5a2d6315e156f6839abdd3d45c9adb`. Stash
`2074f7feed1232d9838ceccd1f513037e68db8f6` tetap ada dan tidak disentuh.
23 file WIP: 13 P06 dan 10 P07. Tidak ada file backend/DB/API yang berubah.
Langkah berikutnya: review diff/evidence P06–P07 dan tentukan checkpoint source
control melalui persetujuan owner; belum ada commit/push/deploy.

## Git status --short

```text
 M apps/operations-web/app/components/app-header.tsx
 M apps/operations-web/app/inventory/transfers/[transferId]/page.tsx
 M apps/operations-web/app/inventory/transfers/[transferId]/receive/page.tsx
 M apps/operations-web/app/inventory/transfers/page.tsx
 M apps/operations-web/app/inventory/transfers/transfer-forms.tsx
 M apps/operations-web/app/inventory/transfers/transfer-i18n.ts
 M apps/operations-web/app/purchasing/purchasing-editor.tsx
 M apps/operations-web/app/purchasing/purchasing-workspaces.tsx
 M apps/operations-web/app/purchasing/receipt-policies/page.tsx
 M apps/operations-web/app/purchasing/supplier-contacts.tsx
 M apps/operations-web/test/inventory-transfer-ui.test.tsx
 M apps/operations-web/test/purchasing-ui.test.tsx
 M e2e/inventory-transfer-ui.spec.ts
?? apps/operations-web/app/inventory/transfers/[transferId]/complete/page.tsx
?? apps/operations-web/app/inventory/transfers/[transferId]/discrepancy/page.tsx
?? apps/operations-web/app/inventory/transfers/[transferId]/dispatch/page.tsx
?? apps/operations-web/app/inventory/transfers/transfer-workspace.module.css
?? apps/operations-web/app/inventory/transfers/transfer-workspace.tsx
?? apps/operations-web/app/purchasing/purchasing-workspace.module.css
?? apps/operations-web/app/purchasing/purchasing-workspace.tsx
?? e2e/purchasing-workspaces-ui.spec.ts
?? evidence/f2-a/stitch-transfer-integration.md
?? evidence/f4/p07-purchasing-integration.md
```
