# Telegram tahap 1 — panduan pemasangan
Tanggal: 9 Oktober 2026 (Asia/Jakarta).

## Ruang lingkup
Konfigurasi ini menambahkan notifikasi Telegram pada repository privat TB Putra SR. Konfigurasi tidak menjalankan agent, merge, deployment atau pekerjaan berulang. Pengiriman pesan nyata memerlukan Secrets, workflow yang sudah disetujui pada main, dan sakelar aktivasi.
Perubahan aplikasi P06/P07 yang belum di-commit harus tetap terpisah dari konfigurasi ini. Sidik jari file membuktikan kesamaan isi selama pemeriksaan, tetapi bukan pengganti backup atau checkpoint yang disetujui.

## Yang akan dikirim
- PR dibuat, berubah dari draft menjadi siap review, atau mendapat permintaan review.
- Issue/PR diberi label status:needs-approval. Label bukan persetujuan.
- CI workflow F0-A contract verification selesai, dengan hasil berhasil/gagal/dibatalkan/batas waktu sesuai metadata dan SHA commit.
- Ringkasan melalui tombol Run workflow, mode status: jumlah Issue/PR pada halaman pertama maks. 100, label menunggu persetujuan, dan CI main terbaru. Tidak menyimpulkan agent aktif dari Issue terbuka.
- Setiap pesan diawali identitas [AI Factory | owner/repository].
Judul/body Issue/PR, log tes, artifact, isi kode dan nilai secret tidak dikirim. Pesan diterima melalui chat pribadi bot; informasi proyek privat akan berada di Telegram penerima.

## 1. Buat bot sendiri
1. Buka Telegram dan cari akun resmi @BotFather (tautan https://t.me/BotFather).
2. Tekan Start, kirim /newbot.
3. Ikuti permintaan nama bot dan username yang berakhiran bot.
4. Simpan token yang diberikan di tempat pribadi. Jangan tempel ke percakapan ini, alamat browser, Issue, PR atau repository.
5. Buka bot Anda, tekan Start.
BotFather cukup untuk membuat bot. Tahap pertama tidak memerlukan setWebhook, server, VPS atau permission admin grup.

## 2. Ambil CHAT_ID tanpa mengirim token ke orang lain
Gunakan tools/ai-factory/get-telegram-chat-id.ps1 pada komputer Anda. Helper meminta token secara tersembunyi, meminta Anda mengirim kode setup ke chat pribadi bot, lalu menampilkan ID chat dan ID pengguna. Helper hanya menghubungi Bot API Telegram; tidak membuat file secret dan tidak menghapus webhook yang sudah ada.
1. Buka file helper dan tinjau isinya.
2. Buka folder helper di File Explorer. Klik bilah alamat folder, ketik powershell, lalu Enter. Terminal terbuka di folder helper.
3. Jalankan perintah berikut. Token tidak menjadi bagian perintah atau riwayat:
   powershell -NoProfile -ExecutionPolicy Bypass -File ".\get-telegram-chat-id.ps1"
4. Tempel token pada prompt tersembunyi, tekan Enter.
5. Buka bot yang disebut helper; tekan Start, kirim teks FACTORY_SETUP_... yang ditampilkan.
6. Kembali ke PowerShell, tekan Enter. Salin angka TELEGRAM_CHAT_ID.
ExecutionPolicy Bypass di perintah ini hanya berlaku untuk proses helper tersebut. Pemeriksaan sintaks helper tidak membuktikan koneksi ke bot Anda. Gunakan bot baru yang belum memiliki penerima command; getUpdates tidak boleh dipakai bersamaan dengan poller tahap dua.

## 3. Simpan GitHub Secrets
1. Buka https://github.com/musa-cmyk/tb-putra-sr
2. Klik Settings di baris tab repository.
3. Di menu kiri, buka Secrets and variables -> Actions.
4. Pada tab Secrets, klik New repository secret.
5. Name: TELEGRAM_BOT_TOKEN. Secret: token dari BotFather. Klik Add secret.
6. Klik New repository secret lagi.
7. Name: TELEGRAM_CHAT_ID. Secret: angka dari helper. Klik Add secret.
8. Jangan membuat secret production lain untuk notifikasi.
Token dan CHAT_ID disimpan sebagai Secret; jangan masukkan nilainya ke Variables. GitHub tidak menampilkan nilai secret setelah disimpan.

## 4. Buat sakelar aktivasi, tetap mati dulu
1. Masih di Secrets and variables -> Actions, buka tab Variables.
2. Klik New repository variable.
3. Name: TELEGRAM_NOTIFICATIONS_ENABLED.
4. Value: false. Klik Add variable.
Ini bukan token. Nilai false menjaga job notifikasi tetap mati sebelum workflow ditinjau dan diterapkan.

## 5. Tinjau empat berkas pada Draft Pull Request
- .github/workflows/telegram-notify.yml
- 09-runbooks/AI_FACTORY_TELEGRAM.md (panduan ini)
- tools/ai-factory/get-telegram-chat-id.ps1
- tools/ai-factory/telegram-notify.test.mjs
Jalankan node --test tools/ai-factory/telegram-notify.test.mjs untuk menguji kode inline workflow dengan data buatan, tanpa jaringan dan tanpa token nyata. CI proyek juga harus lulus pada SHA commit yang sedang ditinjau.
Publikasi dilakukan pada branch terpisah melalui Draft PR sesuai persetujuan terbatas pemilik. Persetujuan tersebut tidak mencakup merge atau aktivasi agent. Tidak ada edit kode produksi atau 23 file WIP.
PR memicu CI existing, yang menjalankan db:release hanya pada PostgreSQL sementara di runner pengujian. Database TBPSR aktif tetap dilarang. Jangan mengganti DATABASE_URL pengujian dengan secret database aktif.
Pengguna meninjau PR dan memutuskan merge secara terpisah. Workflow issues/workflow_run membutuhkan file pada default branch; tidak akan dianggap aktif hanya karena ada draft PR. CI existing tidak dilemahkan.

## 6. Uji koneksi setelah workflow disetujui dan berada di main
1. Periksa kuota GitHub Actions dan budget agar tidak ada penggunaan berbayar tambahan.
2. Ubah Variable TELEGRAM_NOTIFICATIONS_ENABLED menjadi true.
3. Klik tab Actions.
4. Pilih AI Factory Telegram notifications di daftar kiri.
5. Klik Run workflow.
6. Pilih Branch: main. Mode: test.
7. Klik tombol Run workflow.
8. Buka run tersebut. Langkah Kirim ke Telegram harus success, lalu periksa chat bot.
9. Ulangi mode status untuk ringkasan metadata.
Jangan mengirim token atau screenshot token saat meminta bantuan. Cukup beri tahu status success/failure dan teks error generik yang aman.

## 7. Uji event, tanpa mengubah aplikasi
Setelah pengguna mengizinkan uji:
- Uji persetujuan: hapus lalu pasang kembali label status:needs-approval pada Issue #3. Perubahan label tidak menjalankan AI.
- Uji PR: gunakan PR dokumentasi yang disetujui; periksa pesan draft dan ready for review. Jangan membuat PR tambahan tanpa scope yang jelas.
- Uji CI berhasil/gagal memakai hasil run nyata berikutnya. Jangan merusak tes supaya gagal. Fixture sudah memeriksa pemetaan gagal; delivery CI gagal nyata masih NOT VERIFIED sampai kejadian yang sah tersedia.
Catat run GitHub, SHA, message_id jika diperlukan tanpa menyalin payload atau token. Pesan tes tidak membuktikan agent cloud siap.

## Pengamanan yang diterapkan dalam berkas
- Tidak ada checkout, install dependency proyek, cache atau unduh artifact PR.
- Kode inline dari workflow yang ditinjau; github-script dipin ke SHA resmi ed597411d8f924073f98dfc5c65a23a2325f34cd.
- Event PR memakai pull_request_target hanya untuk metadata; tidak mengambil atau menjalankan kode PR. workflow_run juga hanya membaca metadata.
- Job hanya berjalan pada ref main dan sakelar true; izin GitHub hanya issues/pull-requests/actions read.
- Secret Telegram diberikan hanya pada langkah sender. URL API dan exception tidak dicetak; token/CHAT_ID dimask; redirect ditolak.
- Teks event tidak diinterpolasi ke shell/script dan tidak dipakai sebagai perintah. Hasil CI diikat SHA. Tidak ada parse_mode Telegram.
- Satu request per notifikasi, timeout kirim 15 detik, job 2 menit, tanpa retry/schedule/agent otomatis. Replay/rerun manual dapat mengirim ulang pesan; ini bukan ledger exactly-once.
- Kegagalan Telegram membuat workflow notifikasi gagal, tanpa mengubah hasil CI sumber. Check notifikasi jangan diwajibkan untuk merge.
- GitHub Secrets bukan benteng terhadap orang yang boleh mengubah workflow tepercaya. Jangan beri agent/sumber tidak tepercaya hak menulis workflow atau main; review perubahan workflow sebelum merge. Perlindungan main pada repo privat masih terhalang paket akun.
- Jangan merujuk secret Telegram pada job CI yang menjalankan kode PR. Jika nanti menerima kontribusi write-access yang tidak tepercaya, gunakan sender terpusat pada repo kontrol terpisah dengan kredensial yang tidak dibagikan ke repo aplikasi, atau fitur environment protection yang benar-benar tersedia; audit dahulu.

## Beberapa proyek
Salin workflow yang telah ditinjau ke masing-masing repo yang disetujui; sesuaikan nama workflow CI pemicu. Identitas otomatis berasal dari owner/repository. Pilih repo satu per satu, jangan memperluas token GitHub ke seluruh akun.
Satu bot boleh mengirim notifikasi beberapa repo ke chat yang sama. Pada tahap awal token bot yang sama disimpan pada repo yang dipercaya; bila satu token bocor, rotasi di BotFather dan perbarui seluruh repo pemakainya.
Command tahap dua harus memakai SATU penerima update terpusat. Jangan menjalankan getUpdates pada masing-masing repository untuk bot yang sama.

## Mematikan dan pemulihan
Ubah TELEGRAM_NOTIFICATIONS_ENABLED menjadi false. Bila token bocor, gunakan BotFather untuk mencabut/mengganti token, perbarui GitHub Secret, dan hapus log yang terpapar bila ada. Jangan hanya mengandalkan masking. Tidak ada layanan tambahan yang dibeli.

## Sumber resmi
- BotFather: https://core.telegram.org/bots/features#botfather
- Bot API sendMessage/getUpdates: https://core.telegram.org/bots/api
- GitHub Secrets: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets
- Keamanan pull_request_target: https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target
