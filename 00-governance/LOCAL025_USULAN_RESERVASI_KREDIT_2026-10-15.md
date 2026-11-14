# Usulan terbatas LOCAL025 — reservasi dan kredit

Status: **USULAN, BELUM DISETUJUI**. Tidak menjadi konfigurasi usaha, tidak memberi hak, dan tidak mengaktifkan jalur terkait. Diajukan kepada parent untuk koordinasi keputusan owner. Implementasi independen pickup harga standar tetap berjalan.

## L025-RSV-01: waktu reservasi delivery

Sumber: PRD-INV-004 dan BR-06.05 menyebut order delivery confirmed; BR-04.05 menyebut saat POST; CFG-03 menyebut timing/expiry configurable. CMD-02 menyediakan `reservation_policy` tetapi enum/default belum ditulis. Tabel reservasi migration 18 masih mewajibkan parent transfer.

Rekomendasi kontrak additive: bedakan kebijakan `ON_CONFIRM` dan `ON_POST`; pilihan harus berasal dari konfigurasi company efektif yang disetujui, bukan pilihan bebas kasir. Tidak ada nilai otomatis jika konfigurasi belum tersedia. Untuk demo delivery pertama, rekomendasikan **ON_CONFIRM**, agar barang tidak dipakai transaksi lain sesudah pesanan disepakati. Owner tetap perlu memilih timing yang akan disetujui untuk demo; ini belum memasang default usaha. Tidak menetapkan expiry/TTL; jika kebijakan memerlukan expiry tetapi nilainya belum disetujui, command menolak.

Dampak awam: ON_CONFIRM menahan barang lebih awal; ON_POST membuat stok masih dapat dipakai transaksi lain sampai posting sehingga harus diperiksa ulang. Keduanya belum mengeluarkan barang secara fisik. Rekomendasi struktur teknis: tambah parent Sales dan referensi source pada reservasi secara additive, pertahankan seluruh parent/constraint/receipt transfer dan buktikan regresinya. Jangan mengganti transfer dengan record Sales palsu. Detail kompatibilitas struktur bukan izin mengubah data UAT.

Keputusan yang diminta: setujui kontrak pilihan timing berbasis konfigurasi efektif, penolakan saat konfigurasi belum ada, dan pilih **ON_CONFIRM** atau **ON_POST** untuk alur delivery demo. Pengaturan expiry nyata boleh tetap tertunda dan jalur yang membutuhkannya tetap tertutup.

## L025-CRD-01: intent kredit dan sumber exposure

Sumber: BR-03.08/09/10/11, PRD-SAL-003, BR-05.05. CMD-02 tidak membawa intent cash/credit; Sales header belum menyimpannya. Customer credit profile dan canonical receivable ledger belum tersedia pada migration 1–39. Exposure cache bukan sumber kebenaran.

Rekomendasi: kontrak additive untuk **intent cara pelunasan** yang disimpan bersama versi order sebelum confirm; perubahan intent wajib memicu pemeriksaan ulang. Bedakan intent tunai dari penerimaan uang. Kredit hanya untuk pelanggan teridentifikasi, profil/limit/tempo efektif sah, dan exposure dari sumber canonical. Tanpa sumber lengkap, gagal tertutup; jangan menganggap exposure nol. Bila ada overdue, jangan menebak BLOCK/WARN/grace. Override hanya melalui policy/permission, nominal dan waktu efektif serta checker independen yang ditentukan kemudian, tanpa grant bawaan.

Dampak awam: aplikasi dapat membedakan pesanan yang akan dibayar langsung dari pesanan tempo, tetapi tidak akan menganggap uang telah diterima hanya karena intent tunai dipilih. Penjualan kredit belum dapat dipakai sampai data piutang serta ketentuannya lengkap.

Keputusan yang diminta saat detail siap: setujui lokasi/format intent pada kontrak order dan aturan kapan perubahan intent memerlukan persetujuan. **Usulan ini tidak meminta atau menetapkan angka limit, hari tempo/grace, saldo awal, pajak, penyetuju atau default kredit nyata.** Detail nominal tersebut harus datang dari keputusan usaha tersendiri. Sumber canonical piutang merupakan pekerjaan implementasi, bukan alasan meminta owner mengisi saldo sintetis yang dikarang.

## Yang bukan keputusan baru

Harga manual, batas gabungan, alasan/lampiran dan checker di bawah minimum sudah diputuskan K-PRC-02/SB-01..06/ATT-SALES-DEMO-01. Adapter revalidasi penerapan manual pada confirm masih pekerjaan engineering; tidak perlu meminta persetujuan ulang keputusan itu. POST/invoice, pemotongan stok pickup, pembayaran dan pencatatan piutang adalah LOCAL026 dan paket keuangan terkait. LOCAL025 tetap bernilai nol pada rubric sampai keseluruhan paketnya diterima; bukti bagian pickup tidak mengubah denominator atau bobot.
