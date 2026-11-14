# LOCAL025 bagian 3 - intent cara pelunasan tersimpan

Status: kontrak implementasi lokal berdasarkan **L025-CRD-01 yang telah disetujui owner**, bukan keputusan nominal/kredit baru. Baseline `.local/LOCAL025_PART3_BEFORE_2026-10-15.json` melindungi 209 WIP dan bukti bagian 2, total 236 path unik; HEAD/staging tetap, proses kampanye sebelumnya telah berhenti.

## Acuan dan batas

L025-CRD-01, PRD-SAL-003, BR-03.08..11, BR-05.05, SAL-02/03/04/05, CMD-01/02, AC-CMD-02-01..04 dan AC-GEN-003..011/014. Acuan: PRD, Lock API/Database, keputusan owner reservasi/intent 15 Oktober, kontrak LOCAL024 writer dan LOCAL025 bagian 1/2. Tidak mengaktifkan pembayaran, kredit, POST, invoice, AR, cash session, grant usaha, UAT atau publikasi.

Field additive **`sales_orders.settlement_intent`** menyimpan `CASH` atau `CREDIT`. Nullable tanpa default/backfill supaya histori lama tidak ditafsirkan sebagai pilihan baru. Create/PATCH boleh menyimpan pilihan eksplisit; bila dihilangkan pada create tetap NULL, dan bila dihilangkan pada PATCH pilihan lama dipertahankan. NULL berarti belum dipilih; tidak boleh dikonfirmasi. Enum di luar dua nilai ditolak. Tidak menerima `payment_status`, saldo, limit atau nominal persetujuan dari payload ini.

UI review konfirmasi menampilkan pilihan tersimpan dan menyediakan pilihan kosong/tunai/kredit. Menyimpan pilihan memakai SAL-04/If-Match dan izin update existing. Tombol menjelaskan bahwa writer menghitung ulang draf: harga dan total standar dievaluasi ulang sebagaimana PATCH writer existing; penerapan/pengajuan manual versi lama tidak dibawa sebagai izin pada versi baru. Kasir meninjau hasil dan mengulangi proses harga manual jika diperlukan. Pilihan tersimpan tidak berubah hanya karena dropdown di layar berubah. Konfirmasi hanya memakai nilai canonical tersimpan.

## Otoritas, status dan efek

Izin create/update/read/confirm existing, company dari identitas, sesi/epoch dan konteks cabang/gudang/counter terbaru, scope seluruh line dan DENY tetap. Tidak memberi hak Master/Finance tambahan. Writer tetap hanya DRAFT DEMO; perubahan intent setelah CONFIRMED ditolak dan histori immutable. Setiap perubahan melalui PATCH menaikkan versi, audit/outbox/idempotensi dan kalkulasi writer commit atau rollback bersama; request versi lama ditolak dan retry key sama mengembalikan receipt yang sama. Approval/application manual lama tidak dihapus atau diubah.

Confirm memerlukan intent **CASH** yang tersimpan dan seluruh guard bagian 1/2. CASH tetap `payment_status=NOT_STARTED`, tanpa money/AR/stock issue. CREDIT walk-in ditolak dengan kebutuhan pelanggan teridentifikasi. CREDIT dengan pelanggan tetap menolak dependency sampai profil/term/limit serta ledger exposure/overdue/override canonical lengkap. Tidak memakai exposure nol, cache, rekomendasi grace atau nominal rekaan. Konfigurasi kredit usaha belum disetujui oleh kontrak ini.

Migration **000042** additive menambah column/constraint dan memperketat witness header konfirmasi untuk CASH; tidak menulis ulang migration 000040/000041 atau mengubah row historis. Receipt/read/OpenAPI/client dan snapshot konfirmasi menyatakan intent. Receipt lama tetap replay persis, dengan izin/scope terbaru. Database uji baru saja yang dimigrasikan.

## Bukti yang diperlukan

Native/HTTP/browser: pilihan kosong menahan confirm tanpa efek, CASH tersimpan/readback lalu confirm, CREDIT walk-in/pelanggan menolak tanpa efek, enum/field terlarang, izin/scope/session/DENY, stale version, replay/payload berubah, atomic rollback/concurrency, perubahan intent menaikkan versi dan memerlukan evaluasi harga manual ulang, histori application/approval lama tetap. Uji delta ini dan regresi bagian 1/2 yang terpengaruh; bukti lama dipertahankan, tidak dianggap membuktikan field baru. Tidak mengulang scan PNG yang masih valid tanpa perubahan pipeline.

Reservasi delivery ON_CONFIRM adalah keputusan terpisah yang sudah disetujui; struktur kompatibel transfer dan expiry wajib tetap pekerjaan berikutnya. Kontrak ini tidak memilih expiry/durasi atau membuka delivery. Progres tetap 53% dan LOCAL025 faktor 0 sampai acceptance keseluruhan.
