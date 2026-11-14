# UI batas potongan gabungan — hasil tahap lokal

UI `/master/pricing/manual-limits`, daftar konfigurasi dan pemilih target canonical sudah diimplementasikan dan mempunyai bukti penerimaan tahap ini. Runtime tetap hanya sintetis terverifikasi. **Progres tetap 52,25%; LOCAL023/LOCAL025 belum ditutup.** Konfirmasi dan posting tidak disamakan dengan penyimpanan draf atau aktivasi batas.

## Kontrak dan hasil

Dasar: K-PRC-02, SB-02/03/06, BR-02.04/05, BR-03.03–03.06, BR-04.09, PRD bagian 15–16 dan AC-GEN-001–011. Pemetaan teknis baru ada pada `00-governance/SALES_LIMIT_UI_CONTRACT_2026-10-15.md`.

- Izin pengelola `pricing.manual_limit.manage` tetap terpisah dari override dan checker bawah minimum. Otoritas existing mensyaratkan cakupan perusahaan serta selected context yang sah; scope cabang saja ditolak. DENY cabang tetap berlaku pada target dan daftar.
- Pilihan company/branch/role/user berasal dari lookup minimal yang dibatasi server. User memakai username canonical; tidak membuka data IAM/Master umum, email, kredensial atau daftar izin. Query tambahan company ditolak, pagination hanya memakai baris terlihat, respons no-store.
- Nominal awal kosong; tidak ada default positif atau angka usaha yang dipilih. Form meninjau target/periode/alasan dan menyimpan konfigurasi belum aktif. Nilai konfigurasi immutable; tidak ada generic edit/delete atau tombol aktivasi langsung.
- Aktivasi/penonaktifan membaca ulang detail, memakai versi/idempotensi dan F0-B existing dengan checker independen. Fixture membuktikan company 5,00 + branch 3,00 menghasilkan batas efektif 3,00; setelah deactivation kembali 5,00. Angka tersebut hanya data sintetis.
- Allowance tetap gabungan penurunan harga × kuantitas + diskon baris + alokasi invoice, nilai terkecil yang berlaku, dan default tanpa konfigurasi nol. Provider/perhitungan sebelumnya dipakai kembali tanpa menyalin mesin harga ke UI.
- Pembacaan daftar/detail/target dicatat dalam audit dengan actor/resource/scope/count/version; nominal dan kredensial tidak disalin ke audit read. Audit gagal membuat pembacaan gagal. Tidak ada outbox mutasi bisnis pada read.
- Cache UI mengikat identitas/sesi/konteks/izin/scope. Input bertahan saat offline; keadaan request `paused` ditampilkan. Penolakan izin/scope menyingkirkan data/form. Halaman kasir ditolak dengan H1 dan navigasi tanpa meminta endpoint data batas.
- Tidak ada perubahan DDL, grant/migrasi baru, core F0-B, berkas usaha/UAT, scanner/storage/upload, jaringan eksternal atau publikasi Git. Skema tetap 38 migrasi/90 tabel. Penjualan final, stok dan uang tidak diaktifkan.

## Bukti penerimaan tahap ini

Seluruh folder berikut berada di `.local/local024-native/`. PASS per checkpoint tidak digabung menjadi klaim satu kampanye penuh hijau; kegagalan awal tetap disimpan.

| Gate | Bukti dan hasil |
| --- | --- |
| LIM-UI-01 — target minimal, tanpa grant Master/IAM | PASS `20261015082824329_930064`; pengelola fixture hanya mempunyai dua izin: pengelolaan batas dan baca pengajuan. |
| LIM-UI-02 — scope tidak diperluas | PASS terarah `20261015083024878_3f3d60`; cakupan cabang saja ditolak sesuai otoritas existing. |
| LIM-UI-03 — company ALLOW dan branch DENY | PASS `20261015082824329_930064`; target/nominal cabang terlarang tidak dikembalikan dan detail ditolak. Pencarian browser juga teruji. |
| LIM-UI-04 — pagination/tenant | PASS terarah `20261015083024878_3f3d60`; tidak mengulang baris dan tenant kedua eksplisit tidak dibocorkan. |
| LIM-UI-05 — default nol, gabungan, terkecil, pemisahan izin | PASS `20261015082824329_930064`, ditambah provider nyata dari browser positif; bukti unit/provider lama tetap dipakai dalam cakupannya. |
| LIM-UI-06 — audit sensitif redacted dan fail closed | PASS `20261015082824329_930064`; nominal/kredensial tidak menjadi field audit read dan fault audit menolak hasil baca. |
| LIM-UI-07 — HTTP nyata | PASS terarah `20261015083024878_3f3d60`; autentikasi/izin/scope/query ketat/no-store melalui registrasi modul aplikasi dan guard sebenarnya. |
| LIM-UI-08 — sesi dicabut/runtime default | PASS `20261015082243489_acef07` dan tetap valid pada run berikutnya; tidak ada konfigurasi dikembalikan di runtime default. |
| UI-09 — create, request, independent approval, efektif, deactivation | PASS browser `20261015084235423_2b2947`: login, empat jenis target, validasi tanpa write, input koma, DRAFT limit v1, request tanpa aktivasi otomatis, checker UI existing, provider minimum, deactivation v3 dan histori. |
| UI-10 — aksesibilitas/responsif/lokalisasi | Desktop/ponsel 390/tema gelap/English: PASS pada run positif di atas, empat axe view tanpa temuan/overflow. Minimum 1024×768 dengan tab/keyboard serta ponsel 360 px: checkpoint valid `20261015084717424_a9f04c`, dua axe view tanpa temuan/overflow. |
| UI-11 — offline dan penolakan | Checkpoint valid `20261015085058350_4d005e`: offline/pulih dengan input 2,00 tetap ada, target DENY cabang hilang, hak dicabut menutup data/form dan jumlah konfigurasi tidak bertambah. Run keseluruhan ini FAIL pada selector kasus kasir berikutnya; checkpoint sebelumnya dipertahankan. |
| UI-12 — URL langsung kasir | PASS terarah `20261015085822343_cb824c`: kasir override tidak melihat form, tidak meminta endpoint data batas, heading/navigasi ada, axe tanpa temuan. |

Total native/HTTP baru: **8 kasus unik terliput (5 PASS + 3 PASS terarah)**, bukan penjumlahan semua eksekusi. Browser: alur positif PASS, checkpoint ukuran minimum serta offline/DENY valid, lalu penolakan kasir PASS terarah. Tujuh jenis tampilan axe yang berbeda memiliki 0 temuan. Browser memakai Next, API, JWT/login dan PostgreSQL nyata dengan data sintetis, tanpa request interception. Stok fixture tetap sama dan tidak ada panggilan endpoint Master/IAM umum dari cerita browser.

Build akhir salinan Operations PASS, **38/38 halaman statis**, termasuk `/master/pricing/manual-limits`: `.local/pos-operations-build/20261015085936448/result.json`. OpenAPI lint, **17 tes kontrak** termasuk freshness generated client, typecheck API/klien/tes baru, ESLint dan format diperiksa terpisah. Tes kontrak: `.local/sales-limit-ui-contract-tests.json`.

Pemulihan 90 tabel/38 migrasi pada tahap sebelumnya tetap valid: `20261015080007097_cf6d5b` (9 checkpoint, source utuh dan replay sesudah restart). Tahap UI tidak mengubah migration, konfigurasi service/adapter/apply yang sudah diuji, atau menambah tabel. Kampanye restore tidak diulang tanpa kebutuhan.

### Kegagalan yang disimpan dan perbaikan

- `20261015082243489_acef07`: lookup sempat menyebut `full_name` yang tidak ada; diperbaiki ke username canonical. Asumsi tes bahwa scope cabang saja dapat mengelola batas diperbaiki agar mengikuti otoritas existing, tanpa memperluas akses.
- `20261015082824329_930064`: tiga kasus belum lulus; fixture tenant kedua dibuat eksplisit dan assertion scope/HTTP diperbaiki. Run terarah `20261015083024878_3f3d60` menutup ketiganya. Filter pertama ikut memilih kasus runtime yang sudah valid karena nama suite cocok; suite/filter berikutnya diperbaiki.
- `20261015083944431_727bcb`: selector role alert bertabrakan dengan route announcer Next; selector dibatasi ke Notice aplikasi.
- `20261015084717424_a9f04c`: ukuran minimum/keyboard sudah valid, kemudian offline mengungkap request paused belum mempunyai pesan. UI paused serta pelestarian input diperbaiki.
- `20261015085058350_4d005e`: offline/DENY valid, lalu kasus kasir memakai teks pesan yang salah. Opsi errors sempat ikut menjalankan ulang alur positif; pemilihan mode berikutnya dibetulkan agar tidak mengulang hasil valid.
- `20261015085511173_fb0560`: penolakan kasir sudah benar, axe menemukan tidak ada H1 pada fallback. Shell penolakan diperbaiki hanya untuk halaman batas; komponen keamanan global dan guard API tetap sama. Run `20261015085822343_cb824c` lulus.

Tidak ada kegagalan yang ditutupi dengan menghapus bukti, mematikan pemeriksaan axe, melonggarkan FK, memberikan hak usaha atau mem-bypass aturan approval.

## Perlindungan pekerjaan dan penerimaan tersisa

Sebelum perubahan, 61 berkas lama dan 36 berkas tahap sebelumnya seluruhnya SHA cocok dan disalin ke `.local/sales-limit-ui-before-2026-10-15/`; manifest `.local/SALES_LIMIT_UI_BEFORE_2026-10-15.json`. Seluruh **61 berkas lama tetap byte-identik**. Dari 36 berkas tahap sebelumnya, **29 tetap identik dan 7 penghubung diperluas secara additive**: SalesModule, controller manual, AppHeader, OpenAPI utama/manual, test allowlist kontrak dan generated client. Salinan asli seluruh 97 berkas tetap utuh. Daftar/SHA perubahan tahap ini dicatat pada JSON pendamping.

HEAD tetap `bcbb2e02062bd32e87914fe893d98ec59ae14780`, branch `feat/pricing-foundation`, staging kosong. Tidak ada commit/push/CI baru, merge, deploy, hosting/domain/tunnel, perubahan firewall, token, perluasan akses permanen atau aktivasi relay.

| Status | Ruang lingkup |
| --- | --- |
| Selesai diuji | UI pengelolaan batas dan read-model dengan gate tahap ini; konfigurasi sintetis, F0-B, provider minimum, negatif dan aksesibilitas yang dijabarkan di atas. |
| Sedang dikerjakan | LOCAL023 kemampuan manual harga lengkap dan LOCAL025 konfirmasi/harga/stock/credit; tidak diberi kredit tambahan hanya karena UI selesai. |
| Tertahan keputusan/izin | Lampiran nyata: SB-04 tidak mengizinkan scanner, pipeline malware atau akses storage baru. Jenis/ukuran/klasifikasi, parent/retensi/quarantine, lokasi terisolasi dan verifier perlu kontrak serta izin terpisah sebelum jalur baru dibuat. |
| Belum dimulai/belum teruji pada irisan ini | Browser diskon invoice banyak baris; handshake harga ke confirm; CMD-02 reservation/credit/rollback; transaksi final CMD-03 dan paket uang/delivery/retur berikutnya. |

Pemetaan lengkap ada pada `LOCAL023025_SYARAT_KONKRET_2026-10-15.md`. **Confirm/reservation/credit adalah LOCAL025; POST/invoice/snapshot final/issue pickup adalah LOCAL026.** Pembayaran dan delivery/retur tidak ditambahkan sebagai syarat tersembunyi ke UI batas atau dinyatakan selesai di sini.

Galeri klien: `.local/REVIEW_UI_BATAS_POTONGAN_2026-10-15.html`. Panduan dan cara menjalankan: `09-runbooks/REVIEW_UI_BATAS_POTONGAN_LOKAL.md`. Semuanya untuk komputer pengguna/berbagi layar dengan data sintetis; tidak ada akun atau data usaha yang dibagikan otomatis.
