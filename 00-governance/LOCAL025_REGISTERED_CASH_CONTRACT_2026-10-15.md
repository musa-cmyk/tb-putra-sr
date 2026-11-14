# LOCAL025 bagian5 — CASH pelanggan terdaftar

Status: kontrak implementasi lokal berdasarkan PRD dan delegasi lanjutan, bukan keputusan kredit/pajak/grant usaha baru. Baseline bagian5 mengarsipkan WIP dan seluruh source/bukti bagian4; tidak menulis ulang histori migration40–44. Izin penyimpanan terbaru tercatat pada LOCAL025_STORAGE_BUDGET_OWNER_DECISION_2026-10-15.md.

## Acuan dan cakupan

PRD-SAL-003/004/005, BR-02.12, BR-03.01/02/03/06, BR-04.09, CMD-01/02, SAL-04/05, AC-CMD-02-01..04, AC-SAL-02-02..06 dan AC-GEN; K-PRC-01/02, SB-01..06, ATT-SALES-DEMO-01 serta L025-RSV-01/02 dan L025-CRD-01 tetap. Profil pajak/rounding DEMO yang sudah disetujui tetap khusus data sintetis.

Irisan ini membuka CASH pelanggan aktif pada company yang sama, untuk pickup/delivery demo dengan aturan yang telah diterima. CASH tidak memerlukan profil/limit/term/exposure kredit atau credit_allowed=true. CREDIT tetap tertutup sampai sumber/aturan lengkap. Tidak membuka POST, pembayaran, invoice, issue stok, delivery fisik, RETURNED/PENDING_APPROVAL atau kebijakan kredit baru pada bagian5.

## Otoritas dan sumber harga

Create/update/read/confirm memakai izin Sales existing, sesi/epoch, company/cabang/gudang/counter serta scope seluruh line dan DENY terbaru. Tidak menambah grant Master/Inventory/Finance. Referensi customer harus aktif/undeleted dengan tipe aktif dalam company yang sama. Binding customer/type/version hanya dibentuk server dari row canonical dalam transaksi; body tidak dapat memilih tipe, versi, limit atau hasil harga.

Grant transaksi Sales membawa binding tersebut ke selector pricing canonical existing: kontrak customer, tipe customer, cabang, lalu global dengan specificity dan penolakan ambigu. Tidak membuat selector harga kedua atau memilih numeric priority yang belum disetujui. Snapshot menyimpan ID/version customer dan tipe agar perubahan sumber diperiksa ulang. Receipt walk-in lama yang tidak mempunyai binding tetap kompatibel; identified draft lama tanpa binding harus dihitung ulang sebelum confirm.

GET tambahan terbatas pada `/sales-orders/{orderId}/customer-options` untuk pemilihan pelanggan pada draf yang dapat dibaca/diubah aktor. Wajib konteks penuh, DRAFT demo sah, query pencarian eksplisit dan hasil terbatas. Proyeksi hanya id/customer_no/name, tanpa kontak, pajak, saldo, term, limit, minimum price atau cost. Endpoint Master dan izinnya tetap berlaku seperti semula. Pemilihan belum disimpan tidak menjadi otoritas confirm.

## Command dan efek

SAL-04 menyimpan customer/intent/penyerahan melalui OCC/idempotensi, kalkulasi dan sumber canonical serta versi baru. Harga manual sebelumnya tetap immutable dan dievaluasi/diajukan ulang sesuai SB-01. UI menjelaskan perhitungan ulang dan menampilkan customer tersimpan; confirm ditutup selama pilihan layar belum disimpan. Draft boleh dihitung ulang secara eksplisit walau customer/intent sama.

Confirm CASH pelanggan menjalankan validasi yang sama dengan walk-in, termasuk sumber customer/type/harga/unit/total, manual/approval/reason/file, stock ledger/cache dan konfigurasi reservasi. Semua receipt/snapshot, header/versi, reservasi delivery, audit/outbox/idempotensi commit/rollback bersama; on-hand/ledger/uang tetap. Customer yang dinonaktifkan menahan confirm tetapi tidak boleh menghalangi pelepasan stok melalui cancel yang sah.

Migration berikut hanya menambah/menyesuaikan witness untuk binding customer CASH yang sah, tetap runtime sintetis, NOT_STARTED dan sebelum posting. Tidak mengaktifkan kredit, mengubah source/history lama atau menyetel konfigurasi/grant usaha. Nomor migration dipilih sesudah pemeriksaan paralel.

## Bukti penerimaan

Native/HTTP: precedence kontrak/type/cabang/global, konflik, customer/type tidak aktif atau lintas company, perubahan customer/version/kontrak, CASH dengan credit_allowed false, izin/scope/sesi/DENY, replay/payload/versi, rollback, manual/bawah minimum serta reserve/cancel. Browser melalui Operations/API/PG nyata: cari/pilih customer, simpan hitung ulang, baca harga/identitas canonical, confirm dan baca ulang; error/privasi/a11y/overflow wajib. Uji terarah dan gunakan regresi valid tanpa menggandakan hitungan. Tahap perubahan sumber bersamaan dan approval/RETURNED menyusul sesuai rencana, tidak diklaim selesai dari bagian ini.

Progres tetap 53%; LOCAL025 bobot5/faktor0 sampai acceptance keseluruhan paket terpenuhi. Tidak meminta ulang persetujuan manual release. Exposure/overdue/override dan gap G1/G2 pada rencana tetap tidak diasumsikan selesai.
