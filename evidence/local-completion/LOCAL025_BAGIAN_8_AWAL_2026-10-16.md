# LOCAL025 bagian 8 — identifikasi gap dan pemeriksaan awal

Checkpoint ini disiapkan untuk diterima parent **sebelum operasi panjang**. G2 tetap diterima lokal sintetis; penerimaan seluruh LOCAL025 tetap belum selesai dan progres 53%. Tidak ada perintah bisnis, migrasi, grant, container baru, scan, build atau tes database yang dijalankan pada checkpoint awal ini.

## Bukti yang tetap berlaku

Manifest bagian 7 diverifikasi kembali: 44 source dan 303 bukti sesuai SHA256. HEAD `bcbb2e02062bd32e87914fe893d98ec59ae14780`, staging kosong. Tidak ada proses Node proyek, container kampanye atau editor yang terdeteksi pada pemeriksaan awal. WIP dan arsip tidak ditimpa.

Bagian 6 sudah membuktikan penolakan aman saat harga canonical atau konversi UOM berubah, termasuk persaingan nyata dan pemilihan revisi efektif. Bukti: run `20261016021626001_64cb62` (8 kasus sumber) dan `20261016022145147_d48449` (1 kasus UOM, 3 checkpoint). Tidak perlu mengulang race itu hanya untuk menghitung jumlah tes.

Bagian 2 sudah membuktikan pipeline PNG nyata dan confirm dengan hash bytes CLEAN: run `20261015150002382_f909c0`, tiga checkpoint. PNG 74 byte, SHA256 `51781b9499f769bc82b893fc6450dd9aec475c05150042c9a38d629469243006`. Scan/receipt/binary lama tidak boleh dipalsukan, dipindahkan ke parent/company lain atau ditulis ulang. Bukti upload/AV umum tetap historis, bukan bukti otomatis subject baru.

## Gap konkret dan kontrak irisan berikutnya

**Harga/UOM setelah sumber berubah:** SAL-04 mengizinkan edit DRAFT/RETURNED dengan If-Match; CMD-02 mewajibkan perhitungan ulang harga/tax/availability. Saat ini writer PATCH pada `sales-draft-write.service.ts:549` dan grant pada `sales-draft-authority.ts` tetap membaca harga/unit pada `order_at` awal, sedangkan confirm membaca sumber pada jam server saat confirm. Setelah supersession efektif melewati tanggal draf, confirm menolak seperti yang sudah diuji. PATCH pada order yang sama dapat tetap memilih revisi lama; jalur positif memperbarui sumber lalu melanjutkan order yang sama belum terbukti.

Tujuan irisan yang sah: pembaruan harus eksplisit oleh pengguna berizin update pada DRAFT/RETURNED, mempertahankan business `order_at`, menampilkan hasil hitung ulang server, lalu confirm melakukan reevaluasi baru. Izin, sesi/epoch/DENY dan company/branch/warehouse/counter seluruh line, versi, idempotensi, sumber effective-dated, lineage dan histori immutable tetap berlaku. Harga/UOM tidak boleh ditimpa otomatis saat confirm atau memakai nominal dari browser. Proposal/manual approval lama tidak ikut menjadi izin pada versi baru. Detail teknis waktu evaluasi sumber harus konsisten di writer, lookup/proposal, confirm dan audit; mengganti `order_at` bukan perbaikannya.

**Lampiran subject baru:** `sales-file.service.ts:616–621` telah menambah binding `sales.order_confirmation` melalui attempt→proposal, tetapi belum ada unduhan bytes positif oleh checker pada subject tersebut. Tes terarah berikutnya perlu membuktikan file canonical yang sama, assignment independen, permission/session/scope terbaru, parent/company/hash yang tepat, capability terbatas, penolakan assignment/parent salah, serta tidak ada perubahan file/request ketika pemulihan G2 REVISE dilakukan. Tidak perlu mengulang seluruh kampanye malware/upload/backup umum.

Temuan baca-kode tambahan yang belum dibuktikan runtime: cabang pembuat lampiran memakai grant yang hanya menerima DRAFT/RETURNED. Ketika parent sudah PENDING_APPROVAL, unduhan oleh pembuat mungkin tertahan walaupun checker melalui assignment dapat membaca. Uji dulu sebelum mengubah otoritas; jangan memberi akses umum ke semua order PENDING.

**Alasan CANCEL memerlukan lampiran:** G2 yang disetujui menerima reason dan note tanpa field lampiran pembatalan; implementasi menolak reason dengan `requires_attachment=true` menggunakan DEPENDENCY_UNAVAILABLE. Ini batas aman yang telah dilaporkan, bukan otomatis syarat baru G2 atau LOCAL025. Jangan menambah field/transport pembatalan atau menyatakan gap ini wajib ditutup tanpa menelusuri requirement asli dan cakupan persetujuannya. Yang langsung perlu diverifikasi adalah lampiran harga yang sudah menjadi bagian kontrak, pada binding subject dan pemulihan baru.

## Kredit untuk parent sebelum operasi panjang

Paket terpisah `.local/PAKET_KEPUTUSAN_KREDIT_G1_G3_G4_2026-10-16.md` memuat kutipan acuan, gap, pilihan, rekomendasi demo dan dampak awam. Tidak ada kebijakan kredit baru yang diterapkan. Keputusan yang sudah LOCKED tidak dimintakan ulang. Parent dapat membundelnya untuk Bos.

Kanal pengiriman langsung ke cloud parent tidak tersedia pada tools executor saat ini; hasil final checkpoint ini diteruskan platform otomatis kepada parent. Karena parent meminta menerima teks keputusan sebelum operasi panjang, checkpoint awal dikirim dahulu. Ini serah-terima urutan kerja, bukan permintaan persetujuan ulang pembangunan lokal.

## Kapasitas dan urutan yang dapat dilanjutkan

Ukur 16 Oktober 2026 04:35:33 UTC: RAM Available 9.26 GiB, Committed 23,5%; C bebas 22,09 GiB, D bebas sekitar 11,55 GiB. Baseline D tetap 19.466.752.000 byte, pertumbuhan maksimal 7 GiB; sisa anggaran sekitar 0,417 GiB. Tidak mereset baseline atau menghapus bukti.

Ukuran logical volume existing dari Docker secara baca-saja: PG browser 75,47 MB, recovery 94,24 MB dan 93,19 MB; volume definisi ClamAV existing 175,6 MB. Ini ukuran isi logical, bukan jaminan pertumbuhan VHD fisik atau pengukuran puncak.

Rencana konservatif untuk **satu kampanye PG terarah**: alokasikan 192 MiB untuk volume/layer/WAL, 32 MiB untuk arsip source/worker/log/bukti, dan sisakan 128 MiB cadangan disk yang tidak dipakai; total 352 MiB. Secara awal muat dalam sisa anggaran sekitar 427 MiB. Ukur ulang tepat sebelum operasi; satu kampanye saja, pantau kapasitas, hentikan jika estimasi/cadangan tidak lagi muat. Tidak menjalankan native/HTTP/browser bersamaan. Definisi/image scan existing tidak diunduh ulang tanpa kebutuhan dan preflight terpisah.

**Build web baru tertahan kapasitas:** estimasi konservatif existing 500 MiB ditambah cadangan disk 128 MiB = 628 MiB, melebihi sisa anggaran. Jangan memulai build baru, menghapus build/bukti lama atau menaikkan cap sendiri. Tes backend/lampiran yang tidak mengubah UI dapat memakai source API terkini dan salinan web bagian 7 yang masih cocok, sesudah memastikan kecocokan kembali. Jika perbaikan harga memerlukan UI baru, implementasi dan tes ringan dapat disiapkan, tetapi build/browser untuk UI baru tetap belum diterima sebelum kapasitas sah cukup.

Urutan lanjutan: parent menerima paket kredit; baseline sumber yang akan disentuh; uji terarah lampiran subject/G2 dengan pipeline canonical; perbaiki hanya kegagalan yang terbukti; finalisasi pembaruan sumber harga/UOM secara konsisten; tes kasus terdampak saja dan catat bagian browser yang tertahan. Tidak menjadikan backup penuh, pembayaran atau release paket lain sebagai syarat tambahan LOCAL025.
