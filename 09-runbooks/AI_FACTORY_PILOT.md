# PILOT-01 — Satu tugas dokumentasi melalui cloud

## Tujuan dan batas

Uji satu kartu tugas GitHub menjadi satu Draft Pull Request (usulan perubahan yang masih draf).
Repository: `musa-cmyk/tb-putra-sr`, tetap privat, ID `1369042909`.
Issue: https://github.com/musa-cmyk/tb-putra-sr/issues/5

Satu-satunya file yang boleh ditambahkan adalah `09-runbooks/AI_FACTORY_PILOT.md`.
Tidak ada perubahan aplikasi, kontrak LOCKED, workflow, dependency, database atau Secret.
Tidak ada merge, deployment, pembelian, trigger otomatis atau pekerjaan berulang.
Ini percobaan tata kelola dokumentasi, bukan pilot operasional toko atau implementasi requirement bisnis.

## Otoritas proyek

Ikuti [AGENTS.md](../AGENTS.md), [AI_CONTEXT.md](../AI_CONTEXT.md),
[INDEX.md](../INDEX.md), seluruh active amendment pada `00-governance/` dan
[PRD_FINAL.md](../08-prd/PRD_FINAL.md).
Panduan ini tidak mengubah aturan bisnis, ledger, tenant, API, database atau gate rilis.

Ikuti [AI Factory governance](AI_FACTORY_GOVERNANCE.md).
Issue atau label adalah permintaan kerja; pelaksanaan, publikasi PR, merge dan deployment
mengikuti izin pemilik untuk tindakan masing-masing.

Pemilik telah menjawab "Setuju, jalankan pilot terbatas".
Persetujuan terbaru berlaku hanya untuk satu tugas ChatGPT Work cloud ini, satu branch,
satu commit/publikasi file ini, satu Draft PR dan satu siklus CI yang sudah tersedia.
Pernyataan menunggu izin pada Issue #5 tidak memperluas maupun membatalkan izin terbatas ini.
Merge, deployment, perubahan Secret/akun/izin, database aktif, delegasi dan tugas baru tetap di luar izin.

Tidak ada requirement atau acceptance bisnis yang dinyatakan selesai oleh dokumen ini.
Kriteria yang diperiksa adalah lima kriteria PILOT-01 pada Issue #5.
Role/permission dan scope company/branch/warehouse/counter aplikasi tidak berubah.
State transition, atomic write database/ledger, idempotency dan concurrency aplikasi tidak berubah.
Publikasi GitHub memakai parent baseline tunggal dan pemeriksaan ref; tanpa force, reset atau retry otomatis.

## Persiapan yang telah diperiksa

Pada 10 Oktober 2026:

- Bukti dari chat induk: P06/P07 telah diamankan; 23/23 file cocok dengan GitHub main. Pemeriksaan laptop tidak diulang dalam tugas ini.
- Baseline yang disetujui dan main yang dibaca melalui connector: `1a3e222e83a015fc69520582b8345914daa38a43`.
- CI baseline diperiksa melalui connector: https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38031961436 — `success`, attempt 1, head SHA sama dengan baseline.
- Notifikasi baseline diperiksa melalui connector: https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38033104712 — `success`; job `notify` dan langkah `Kirim ke Telegram` berhasil.
- Hasil di atas adalah bukti baseline; bukan hasil pilot ini. Keberhasilan langkah pengiriman bukan konfirmasi pemilik telah membaca pesan.

## Bukti runtime dan metode akses

Tugas dijalankan dalam runtime container layanan ChatGPT Work yang tersedia pada sesi ini.
Bukti perintah read-only:

- `pwd`: `/workspace/scratch/600025524012`.
- `uname -srm`: `Linux 6.18.44 x86_64`.
- `/etc/os-release`: `Ubuntu 24.04.3 LTS`.
- `systemd-detect-virt --container`: `docker`.
- Metadata eksekusi: chunk `924949` untuk direktori/platform dan `5f035f` untuk container; exit code keduanya 0.
- Skill `cloud-environment-runtime` dan alat metadata URL tugas tidak tersedia pada sesi ini. Tidak ada URL tugas yang dikarang; nama chat bukan bukti runtime.

Akses repo benar-benar berhasil melalui connector GitHub resmi yang tersedia dalam sesi ini,
menggunakan `github_get_repo`, `github_fetch`, `github_fetch_issue` dan `github_fetch_file`.
Identitas privat, ID repository, main SHA dan isi Issue #5 diperiksa langsung.
Dokumen otoritas serta tree dibaca pada exact baseline, bukan dari sumber proyek laptop.
Tidak ada checkout atau working tree proyek lokal yang digunakan.

Shell Git cloud tidak dijalankan. Tidak ada perubahan proxy/network/lingkungan, token baru,
startup, install, build atau script database dalam runtime tugas ini.
Connector PASS tidak membuktikan shell Git, instalasi paket atau keseluruhan coding cloud siap.
Cakupan GitHub App lintas repo dan sisa kuota akun tidak dinyatakan telah terverifikasi.

## Alur percobaan

1. Pastikan tugas benar-benar berjalan di cloud. Catat cara menjalankan dan bukti runtime.
   Jangan menganggap nama chat atau keberadaan Issue sebagai bukti.
2. Baca repository dan main aktual melalui koneksi GitHub yang tersedia dan disetujui.
   Bandingkan identitas repository serta SHA dengan baseline yang diizinkan.
3. Periksa tidak ada branch/PR pilot atau file target yang sudah dibuat. Hentikan jika ada duplikat.
4. Gunakan satu branch khusus dari exact baseline. Tambahkan hanya dokumen ini.
   Periksa tree/diff serta pola rahasia sebelum publikasi; jangan sertakan berkas hasil build.
5. Berdasarkan izin publikasi pilot ini, buat satu commit dan satu Draft PR menuju main.
   Commit message: `docs(factory): record bounded cloud pilot`.
   Judul PR: `docs(factory): bounded cloud pilot for PILOT-01`.
   Tautkan Issue #5 tanpa perintah penutupan otomatis.
6. Biarkan CI yang sudah ada memeriksa commit PR menggunakan PostgreSQL sementara.
   Catat SHA PR dan head SHA CI; keduanya harus sama. Jangan dispatch atau rerun.
7. Periksa notifikasi Telegram dari run/job/step yang benar-benar tersedia.
   Jangan membaca Secret atau mengirim pesan tambahan.
8. Serahkan hasil untuk review pemilik. Keberhasilan CI tidak mengizinkan merge.

Workflow baseline `.github/workflows/ci.yml` bernama `F0-A contract verification`:
job `verify`, PostgreSQL `17.9-bookworm`, database pengujian `tbpsr_test` pada runner sementara,
izin `contents: read`, `persist-credentials: false` dan concurrency tanpa membatalkan run aktif.
Pemeriksaan penuh yang sudah ada tetap dijalankan oleh CI; tidak dijalankan manual pada tugas ini.

Workflow `.github/workflows/telegram-notify.yml` bernama `AI Factory Telegram notifications`
menerima `pull_request_target` untuk PR baru dan `workflow_run` setelah CI selesai.
Workflow hanya membaca metadata, tidak checkout atau menjalankan kode PR.
Hasil pengiriman pilot harus diperiksa terpisah dari notifikasi baseline.

Jika shell Git cloud gagal, hentikan percobaan tersebut tanpa retry atau perubahan proxy.
Koneksi GitHub melalui connector harus dibuktikan secara terpisah sebelum dipakai.
Penggunaan connector tidak membuktikan shell Git, instalasi paket atau seluruh lingkungan coding siap.

## Bukti pilot

Snapshot ini dibuat sebelum commit dan publikasi. **PREFLIGHT PASS** untuk runtime sesi,
akses/identitas repo, baseline, pembacaan otoritas dan pemeriksaan duplikat.
Tahap berikutnya belum terjadi saat snapshot disusun; statusnya ditulis **NOT RUN**.
Hasil publikasi dan CI selanjutnya dicatat pada metadata PR/laporan, tanpa commit kedua.

| Pemeriksaan                  | Status saat penyusunan                    | Bukti                                                                                                                   |
| ---------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Agent berjalan di cloud      | PASS untuk sesi ChatGPT Work ini          | Container Docker; Ubuntu 24.04.3; Linux 6.18.44 x86_64; direktori dan metadata eksekusi di bawah.                       |
| Koneksi GitHub di cloud      | PASS melalui connector                    | Repository PRIVATE; ID `1369042909`; main SHA cocok. Shell Git tidak diuji.                                             |
| Tidak ada duplikat pilot     | PASS                                      | Enam branch dan lima PR yang tersedia diperiksa; file target tidak ada pada tree baseline maupun daftar file PR.        |
| Branch dan satu commit       | NOT RUN                                   | Rencana branch `factory/pilot-01-cloud-documentation`; parent wajib baseline yang disetujui.                            |
| Diff satu file tanpa rahasia | PASS untuk rancangan; diff commit NOT RUN | Rancangan hanya dokumen ini; review isi/pola rahasia. Tree dan diff commit wajib diverifikasi sebelum publikasi branch. |
| Draft PR                     | NOT RUN                                   | Satu Draft PR menuju main; nomor dan URL dicatat pada laporan setelah dibuat.                                           |
| CI commit PR                 | NOT RUN                                   | Run URL, head SHA, job/step dan hasil dicatat setelah CI pull_request berjalan satu kali.                               |
| Notifikasi Telegram pilot    | NOT RUN                                   | Workflow tersedia; hasil langkah pengiriman untuk PR/CI pilot belum terjadi.                                            |
| Review/merge                 | MENUNGGU PEMILIK                          | Review manual; merge dan deployment tidak diizinkan oleh pilot ini.                                                     |

SHA commit pilot dicatat pada metadata PR/laporan setelah commit dibuat.
Jangan memasukkan SHA dari commit lain sebagai hasil pilot.
CI baseline tidak boleh dipakai sebagai bukti CI pilot.

## Batas pemakaian dan kondisi berhenti

- Satu tugas cloud, satu branch, satu commit publikasi, satu Draft PR.
- Maksimum dua pesan koordinasi dari chat induk; tugas ini tidak mengirim pesan balik ke chat induk.
- Tanpa delegasi, subagent, chat/tugas baru, autonomous agent atau trigger Issue otomatis.
- Pakai kuota akun dan workflow CI yang sudah ada; jangan membeli kredit atau runner.
- Satu pemicu CI dari PR; tidak menjalankan ulang CI otomatis jika gagal.
- Tunggu hasil secara terbatas; tidak poll cepat atau memblokir lebih dari 60 detik tanpa update.
- Jangan membaca credential lokal, `.env`, Secret GitHub/Cloudflare atau data aktif toko.
- Jangan mengakses Windows lokal, sumber proyek laptop atau melakukan perubahan izin/network.
- Hentikan jika akses, identitas repo, baseline, duplikat, diff, pemeriksaan keamanan atau CI gagal.
- Laporkan PASS, FAIL dan NOT RUN secara terpisah beserta keterbatasannya.
