# LOCAL025 bagian 6 - perubahan sumber bersamaan

Kontrak implementasi/pengujian teknis berdasarkan delegasi lanjutan Bos 16 Oktober 2026, PRD-SAL-003/004/005, BR-03.01/02/03/06, CMD-02, AC-CMD-02-01..04 dan AC-SAL-02-02/04/05. Tidak menambah aturan usaha atau mengubah keputusan harga, reservasi, kredit dan F0-B yang sudah dikunci.

## Cakupan

Pengujian konfirmasi CASH yang sudah ada ketika customer/type, unit, harga/kontrak, atau kebijakan reservasi berubah sebelum/selama transaksi. Dua koneksi dan barrier pada transaksi milik fixture membuktikan urutan sumber; bukan dugaan dari sleep. Perubahan master/persetujuan memakai command canonical bila tersedia. Mutasi adversarial SQL terbatas pada fixture sintetis dan harus disebut sebagai uji negatif, bukan bukti lifecycle canonical.

Hasil harus satu snapshot canonical yang konsisten pada waktu server yang disimpan, atau konflik/dependency yang terkontrol. Perubahan sumber tidak boleh diam-diam mengganti nominal pada order. Konfirmasi sukses/replay tetap satu receipt, audit, outbox dan key; kegagalan tidak menyisakan status, reservasi atau efek bisnis parsial. Tidak ada ledger fisik/uang/POST. Izin Sales, sesi/epoch, company/cabang/gudang/counter, seluruh scope line dan DENY tetap diperiksa.

Urutan lock pada layanan/adapter kebijakan reservasi ditinjau dan diuji dua arah. Dugaan inversi dari inspeksi belum dianggap bug yang terbukti. Bila terjadi deadlock atau error internal, perbaikan dibatasi domain terkait dan pengujian yang membuktikannya. F0-B core, privilege, default konfigurasi, expiry otomatis dan sejarah tetap.

## Bukti dan kelanjutan

Gunakan database baru pada loopback dengan purpose/run/ownership terverifikasi, schema45 dan data sintetis. Snapshot/reconciliation membedakan efek master yang sah dari efek Sales yang harus rollback. Catat hasil asli, konflik, blocked lock yang diamati, versi/sumber receipt, replay dan riwayat. Bukti bagian5 dipertahankan; hanya regresi yang terdampak perubahan yang diulang. Progres tetap53% dan LOCAL025 bobot5/faktor0 sampai paket asli lengkap.

Baseline baru mengarsipkan WIP serta31sumber/63bukti bagian5, tanpa mengganti296arsip awal. Sebelum operasi ukur C/D dan RAM: pertumbuhan kumulatif D maksimal7GiB dari baseline19.466.752.000byte, Dfree minimal10GiB; C5GiB dengan koreksi pemulihan yang sudah dicatat dan Cfree12GiB. Docker aktif sudah terhitung Available; fase PG/API/margin2GiB+reserve1GiB ketika engine siap, jika belum siap4+1GiB. Committed di bawah90%; scanner tetap terpisah. Estimasi tambahan tahap ini maksimal32MiB untuk source/arsip/bukti, tanpa build Next/browser ulang.

Workflow PENDING_APPROVAL/RETURNED menyusul berdasarkan DEC001/002 yang sudah terkunci, setelah bukti concurrency. Kontraknya harus mempertahankan satu lineage persetujuan, RETURN request/order atomik, edit/reconfirm sah dan jalan keluar untuk terminal nonRETURN. Gap G2 yang belum jelas tidak diatasi dengan status buatan atau perubahan core F0-B. Exposure/overdue/credit override tetap ditahan; tidak ada push/merge/deploy/UAT/grant atau penghapusan.
