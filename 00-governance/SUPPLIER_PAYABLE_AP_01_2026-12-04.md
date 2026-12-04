# AP-01 — Tagihan supplier dibukukan menjadi hutang, 2026-12-04

Dasar: keputusan Owner 2026-12-04 nomor 2 (`OWNER_DECISION_2026-12-04.md`): hutang ke supplier
dan retur pembelian dibuat **sekarang**. Kontrak: PRD-PUR-005, BR-08.06 (tagihan membuat hutang,
stok tidak berubah), BR-08.07 (3-way match; selisih masuk persetujuan), CMD-09, AC-CMD-09-01/02,
Lock Database `payable_ledger`. Menggantikan batas "DEPENDENCY_UNAVAILABLE" F4-DEC-013 untuk
pembukuan tagihan.

## Isi

- `POST /api/v1/supplier-invoices/{id}/post` (izin `payable.invoice.post`, Idempotency-Key,
  `expected_version`):
  - tagihan **cocok** (MATCHED) → langsung **POSTED**: satu baris `payable_ledger` INVOICE sebesar
    nilai tagihan, jatuh tempo ikut tagihan; sisa hutang = nilai tagihan; stok tidak berubah;
    audit/outbox `supplier.invoice.posted`;
  - tagihan **tidak cocok** (MISMATCH) → **menunggu Pemeriksa** (F0-B subject
    `payable.supplier_invoice`, action `payable.invoice.post`, pembuat tidak boleh menyetujui
    sendiri). Disetujui → otomatis dibukukan seperti di atas. Ditolak/dikembalikan → tagihan
    kembali draf dan boleh diajukan lagi.
- Rincian tagihan menampilkan `payable_balance` dan status persetujuan.
- Layar Pembelian → Tagihan pemasok: tombol **Bukukan jadi hutang** / **Ajukan ke Pemeriksa**;
  setelah dibukukan tampil sisa hutang.

## Database (migration 000096, aditif)

- `payable_ledger` (buku hutang, tidak bisa diubah/dihapus; satu INVOICE per tagihan).
- `supplier_invoices`: status DRAFT / PENDING_APPROVAL / POSTED, `approval_request_id`,
  `paid_amount_cache`, `remaining_amount_cache`, `payable_posting_id`, `posted_at`, `posted_by`.
  Fakta tagihan tetap tidak bisa diubah; hanya transisi resmi yang boleh. Saat commit, tagihan
  POSTED harus cocok dengan buku hutangnya (sisa = jumlah buku).

## Keputusan yang masih ditunggu dari Owner (BR-08.12)

- **Batas selisih** (toleransi) tagihan vs PO: sementara **Rp 0** — setiap selisih perlu
  persetujuan Pemeriksa.
- Batas nilai (approval band) per cabang belum ada; semua tagihan cocok langsung dibukukan.

## Bukan cakupan

Pembayaran ke supplier (AP-02) dan retur pembelian (AP-03) menyusul di PR berikutnya.

## Demo (bukan produksi)

Kebijakan persetujuan `('purchasing','payable.invoice.post')` → Pemeriksa.

## Bukti uji

- PostgreSQL `purchasing.postgres.integration.test.ts` 46/46 (baru: tagihan cocok dibukukan,
  ulang aman, versi lama ditolak, tanpa izin ditolak, stok tetap, database menolak mengubah buku
  hutang/fakta tagihan/sisa hutang tanpa buku; tagihan tidak cocok menunggu Pemeriksa, pembuat
  tidak bisa menyetujui sendiri, ditolak → ajukan lagi → disetujui → hutang).
- Web pembelian 98/98; kontrak 46/46.
