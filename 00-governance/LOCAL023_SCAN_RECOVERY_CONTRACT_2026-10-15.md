# LOCAL023 — pemulihan worker lampiran demo

Detail engineering dalam izin pembangunan/pengujian lokal dan ATT-SALES-DEMO-01 yang sudah disetujui. Instruksi lanjutan parent 15 Oktober meminta penutupan penerimaan LOCAL023, crash SCANNING, penggunaan ulang bukti valid dan fixture antivirus standar existing. Tidak mengubah K-PRC-02/SB-01–06, core F0-B, lifecycle order, aturan usaha, atau denominator progres.

Rujukan: PRD-SAL-004, BR-03.03–06, BR-04.09, AC-GEN-005/007/008/021/022/027, ATT-SALES-DEMO-01. Batas manual harga adalah proposal dan penerapan pada aggregate Sales yang tersimpan; command confirm dan POST tetap dinilai pada LOCAL025/026, kecuali suatu klausa secara eksplisit mensyaratkan bukti lintas command. Penerimaan paket bukan izin transaksi final atau produksi.

## Worker dan pemulihan

- `process` dan `recoverInterrupted` menggunakan advisory transaction lock PostgreSQL yang sama, terikat company dan intake UUID. Worker yang masih hidup menahan lock; proses yang mati melepaskannya lewat koneksi database. Tidak menggunakan timeout untuk menganggap worker mati.
- Sesudah scan, status SCANNING dan versi percobaan harus sama dengan versi yang diklaim. Callback worker lama tidak dapat menerima berkas atau menggagalkan percobaan baru.
- Recovery adalah command internal launcher lokal, tanpa endpoint atau daemon. Runtime database/name/purpose/run harus terverifikasi; sesi, epoch, override, attachment.create, scope dan akses parent pembuat tetap diperiksa. Tidak memberikan hak kepada role/user baru.
- Recovery menolak bila lock worker masih dipegang atau scanner terkait masih aktif. Identitas scanner dibuktikan dari label run/purpose, image pinned, mount bytes privat yang tepat/read-only, volume definisi yang tepat/read-only, network none dan batas memory existing. Jika Docker tidak dapat diverifikasi, recovery menolak.
- Setelah worker dan scanner terbukti berhenti, gunakan transisi existing SCANNING → FAILED, failure_code SCAN_INTERRUPTED, versi bertambah satu, audit/outbox dalam transaksi yang sama. Tidak mengubah migration yang sudah diterapkan. Retry recovery pada hasil FAILED yang sama mengembalikan hasil tersimpan tanpa audit ganda. CLEAN tetap immutable dan tidak dapat dipulihkan sebagai interrupted.
- Operator dapat mengantrekan kembali FAILED dengan command/otoritas existing dan idempotency key baru. Sesi yang tidak sah tidak diperpanjang; pembatalan memakai kontrak existing dan tidak menghapus bytes.
- Hanya harness crash boleh menghentikan child Node dan container scanner yang dibuatnya serta sudah cocok ownership-nya. Tidak menghentikan layanan pengguna, me-reset Git, menghapus bytes/volume atau mengubah OS/Docker/firewall. Browser/build/scanner tetap bergantian dan guard scanner existing 6 GiB tidak dilonggarkan.

## Bukti

Simpan bukti shutdown worker nyata ketika status SCANNING, lock saat worker hidup, scanner masih hidup setelah worker mati, penolakan recovery sebelum scanner berhenti, FAILED/audit tunggal, retry antrean dan scan nyata CLEAN, bytes/hash tetap sama, snapshot proposal dan penolakan otoritas. Fault injection generasi worker dan audit harus diberi label simulasi, terpisah dari crash proses nyata. Status aktual ada pada matriks penerimaan, bukan dijamin oleh dokumen kontrak ini.

“Malware PNG nyata” pada laporan ATT sebelumnya bukan kebutuhan baru dan bukan permintaan membuat atau memperoleh malware. Bukti negatif engine dapat memakai ulang log fixture antivirus standar EICAR yang sudah dijalankan dalam tmpfs Linux, sepanjang image/ownership/log-nya cocok. Receipt scan PNG CLEAN terbaru, validasi hash/MIME/ukuran/parent serta penolakan adapter tetap dibuktikan terpisah. Bukti historis tersebut tidak disebut scan PNG berbahaya hari ini; fixture tidak dihasilkan ulang atau diletakkan di Windows.
