# LOCAL025 bagian 2 — adapter konfirmasi harga manual

Status: implementasi lokal berdasarkan keputusan existing, bukan kebijakan reservasi/kredit baru. Baseline `.local/LOCAL025_PART2_BEFORE_2026-10-15.json` mengarsipkan 187 WIP, 25 berkas bagian 1 dan 21 bukti; total 209 path unik. HEAD/staging tidak berubah, tidak ada editor/proses proyek aktif saat pemeriksaan awal.

## Acuan dan batas

CMD-02/SAL-05, AC-CMD-02-01..04, AC-GEN-003..011/014; PRD-SAL-004/005; BR-03.03..06, BR-04.09; K-PRC-02, SB-01..06, ATT-SALES-DEMO-01 dan kontrak bagian 1. Profil pajak/rounding sintetis LOCAL024 tetap sama. Tidak membuka kredit, delivery, reservation_policy, fee, POST, invoice, cash, AR, grant usaha, UAT atau F0-B core.

Jalur manual hanya menerima **penerapan canonical** yang terikat versi order sekarang. Snapshot proposal tetap versi sebelum penerapan. Adapter membaca application immutable, memverifikasi hash/ID/proposal/versi sebelum→sesudah dan current order, serta menelusuri rantai penerapan hingga audit writer yang menyimpan sumber unit/harga. Tidak mengubah proposal/application lama, tidak menurunkan versi order sementara, dan tidak menyamakan hash pembacaan dengan izin transaksi.

## Otoritas dan pemeriksaan ulang

Confirm tetap memerlukan `sales.order.confirm`/read serta sesi/epoch/context/scope terbaru. Penggunaan manual mempertahankan identitas maker/sesi/epoch yang sudah terikat pada proposal; actor/sesi berbeda ditolak, tanpa membuat kebijakan serah-terima baru. Maker tetap harus mempunyai override/update/read dan scope terbaru. Tidak memberi hak otomatis kepada confirmer atau checker. Pembacaan policy checker hanya memakai company/user identity yang benar; tidak membuat sesi checker palsu atau mensyaratkan sesi historis yang memang tidak disimpan pada action F0-B.

Pemeriksaan ulang pada transaksi yang sama: harga sumber **saat confirm**, unit/kuantitas, limit gabungan efektif/default nol, alasan/flag/catatan, lampiran parent/company/bytes/MIME/hash/CLEAN melalui port existing, alokasi diskon exact, minimum sesudah semua potongan, tax/rounding, dan monetary state hasil penerapan. Bukti material dibandingkan dengan proposal lama setelah mengeluarkan hanya field pembacaan yang memang berubah akibat penerapan (versi order/fingerprint pembacaan/current selling/discount). Nilai bisnis, authority/config/source, alasan/lampiran dan komponen kalkulasi tetap harus cocok; perubahan material menolak untuk ditinjau/diajukan ulang.

Jika bawah minimum, application harus menunjuk request/action F0-B yang APPROVED, payload/hash/subject/version yang tepat, semua step/minimum approval terpenuhi dan maker independen. Eligibility checker (user aktif, role step, permission khusus dan scope/DENY terbaru) diperiksa lagi; tidak mengarang nama/role/policy. Pengajuan baru pada versi order aktif yang belum diterapkan tetap menahan confirm agar tidak menjadi pengajuan stale yang tertinggal.

## Efek atomic dan kompatibilitas

Status/versi order, receipt snapshot confirm (termasuk referensi application/proposal/approval dan bukti evaluasi ulang), audit, outbox dan idempotensi satu transaksi SERIALIZABLE. Replay melewati izin/scope terbaru tanpa membuat penerapan/approval baru. Stok pickup hanya diperiksa dan dikunci, tidak dicadangkan/dikeluarkan. Migration **000041** additive mengizinkan discount pada header confirm hanya bila witness transaksi terikat application canonical yang sama; migration 000040 tidak diedit. Posting tetap ditutup.

Bagian standar memakai perhitungan/guard bagian 1; adapter manual tidak dapat dikonfigurasi dari payload API. Bila adapter/provider tidak tersedia, jalur manual menolak. Flag resolver/proposal `usable_for_sale:false` tetap benar karena POST belum tersedia. UI cukup menjelaskan harga manual yang **sudah diterapkan dan diperiksa ulang**; tidak menerima nominal/approval dari klien.

## Bukti dan pemulihan yang dituju

Native/HTTP: normal manual, gabungan diskon, bawah minimum dengan checker canonical, material source/config/reason/file/quantity/order berubah, permission/DENY/session/scope, immutable lineage, pending proposal, replay/concurrency dan rollback. Pakai ulang bukti upload/scan/F0-B/kalkulasi existing; uji baru hanya integrasinya dengan confirm. Scanner tidak dipasang ulang dan fixture antivirus tidak diulang. Bila lampiran baru diperlukan untuk integrasi, satu PNG sintetis saja melalui pipeline existing dengan guard scan 6 GiB, terpisah dari kampanye browser/native biasa.

AC-CMD-02-04/AC-GEN-009 menuntut replay setelah response hilang; AC-GEN-011 menuntut rollback setelah intermediate write. Bukti recovery terarah akan menguji worker/proses mati sebelum commit dan commit yang responsnya tidak sampai, lalu read-back/replay melalui koneksi baru dengan rekonsiliasi receipt/audit/outbox/snapshot. Restart normal bagian 1 tetap bukti valid; bukan pengganti dua titik kegagalan tersebut. Restore backup menyeluruh/RPO/RTO adalah LOCAL041; tidak dijadikan blocker buatan LOCAL025. Tidak menutup kredit/reservasi yang belum disetujui dan tidak menaikkan progres paket dari bagian parsial.
