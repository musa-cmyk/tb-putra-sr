# L025-APR-REC-01 — pemulihan pesanan setelah permintaan berakhir

Status: **DISETUJUI OWNER, 16 Oktober 2026 02:33 UTC**. Implementasi dan pengujian lokal sintetis diizinkan; penerimaan tetap bergantung bukti.

Rujukan percakapan induk `01a120d9-c36a-7346-890f-47d074c9f0f1`: usulan assistant `Sentinel_c47ba0a21c008191ab87de3f118c0e8d` pada 02:32 UTC; jawaban owner `Sentinel_ae697b0c76388191a8912d0b5ef5d616` pada 02:33 UTC: **“ok setuju”**. Delegasi induk menegaskan persetujuan atas rincian `.local/USULAN_G2_PEMULIHAN_ORDER_APPROVAL_2026-10-16.md`. Berkas usulan historis itu tidak ditulis ulang.

Ini tambahan terbatas pada SAL-04/05/08, PRD-SAL-003/004/005, AC-CMD-02/14 dan DEC-001/002 yang sudah berlaku. Tidak menambah enum status atau mengubah core F0-B.

Command baru `POST /api/v1/sales-orders/{orderId}/approval-recovery` menerima `expected_version`, `approval_request_id`, `resolution: REVISE|CANCEL`, dan `note` wajib. CANCEL juga wajib `reason_code_id` aktif. REVISE memerlukan `sales.order.update` dan `sales.order.read`; CANCEL memerlukan `sales.order.cancel` dan `sales.order.read`. Identitas, sesi/epoch, DENY serta perusahaan/cabang/gudang/counter dan semua line diperiksa kembali, termasuk sebelum replay.

Hanya order PENDING_APPROVAL dan request canonical terikat order/versinya yang sudah REJECTED/CANCELLED/EXPIRED dapat dipulihkan. EXPIRED harus dimaterialisasi oleh lifecycle canonical dahulu. REVISE menuju RETURNED, CANCEL menuju CANCELLED dengan alasan/catatan dan pelepasan hanya reservasi milik order melalui domain yang sah. Belum boleh posting, pembayaran atau pemenuhan. Request masih terbuka/APPROVED ditolak; RETURN memakai proyeksi DEC-002.

Histori request/proposal/harga tetap immutable. Witness append-only, perubahan versi/status, audit/outbox serta receipt idempotensi harus commit/rollback bersama. Retry identik mengembalikan receipt lama setelah otorisasi terkini; key dengan payload berubah ditolak. Tidak mengarang harga, limit, approver, grant, exposure, overdue atau credit override. Batas lingkungan, disk dan RAM yang disetujui tetap berlaku. Tidak mencakup push/merge/deploy/UAT/jaringan atau data/izin usaha nyata.
