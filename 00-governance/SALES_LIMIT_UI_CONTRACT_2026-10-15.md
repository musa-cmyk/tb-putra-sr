# UI pengelolaan batas gabungan — kontrak teknis additive

Dasar: keputusan SB-02/03/06 pada `SALES_MANUAL_BINDING_OWNER_DECISION_2026-10-15.md` dan `SALES_COMBINED_ALLOWANCE_OWNER_DECISION_2026-10-15.md`; BR-02.04/05, BR-03.03–03.06, BR-04.09; PRD bagian 15–16; AC-GEN-001–011. Ini pelaksanaan lokal dari keputusan yang sudah disetujui, bukan penetapan nominal usaha, grant, policy file, storage atau scanner.

## Izin dan pembacaan

Halaman `/master/pricing/manual-limits` memerlukan `pricing.manual_limit.manage`. Service tetap memakai otoritas pengelolaan existing yang mensyaratkan scope perusahaan, sesi aktif, selected context yang sah dan DENY terkini. Scope cabang saja tidak diperluas menjadi hak pengelolaan. Empat jenis target konfigurasi tetap company/branch/role/user. Pada target cabang, DENY cabang mengalahkan ALLOW perusahaan. Target harus aktif, belum dihapus, dan milik perusahaan yang sama.

Lookup baru `GET /sales-manual-limit-targets` hanya mengembalikan ID, nama/kode yang diperlukan untuk memilih target; pengguna ditampilkan memakai username canonical. Tidak memberikan akses daftar IAM/Master umum, email, identitas, role-permission, maupun kredensial. Query menerima `scope_type`, `search`, `cursor` dan `page_size`; penambahan company/body selector ditolak. Pagination membandingkan UUID dengan urutan yang sama dan hanya menghasilkan cursor dari baris yang terlihat.

`GET /sales-manual-limits` menampilkan konfigurasi terotorisasi, status/versi/efektivitas, metadata pengajuan yang dapat dibaca, pilihan jenis target, serta aturan default nol/gabungan/minimum. Ini bukan provider otorisasi kasir atau simulasi hak override. Detail dan daftar nominal serta lookup dicatat dalam audit read yang menyimpan actor, resource/scope/count/version; nominal dan kredensial tidak disalin ke log. Jika audit gagal, data tidak dikembalikan. Semua respons baca memakai no-store.

## Interaksi dan transaksi

Form tidak memilih nominal positif, target atau periode usaha secara otomatis. Operator memilih target dari lookup canonical, mengisi nominal exact, periode dan alasan, meninjau ringkasan lalu menyimpan belum aktif melalui command existing. Nilai konfigurasi yang sudah dibuat immutable; koreksi memerlukan konfigurasi baru. Dua desimal uang dipertahankan tanpa aritmetika floating-point.

Aktivasi/penonaktifan mengambil ulang detail canonical dan memakai versi terbaru, alasan, kunci idempotensi serta endpoint permintaan F0-B existing. UI tidak menyediakan tombol aktivasi langsung, tidak memilih pemeriksa, dan tidak melonggarkan independensi. Aksi pemeriksa tetap pada halaman Persetujuan yang sudah ada. Request tersimpan tidak berarti konfigurasi sudah aktif. Batas berlaku hanya setelah persetujuan sah dan sesuai periode; penonaktifan tetap mempertahankan histori.

Nominal efektif tetap yang terkecil dari seluruh konfigurasi company/branch/role/user yang berlaku; tanpa konfigurasi nol. Allowance mencakup penurunan harga × kuantitas, diskon baris dan alokasi diskon nota bersama-sama. Izin mengatur batas, override dan checker bawah minimum tetap terpisah. Tidak ada efek ledger stok, uang atau transaksi final pada irisan UI ini.

Cache UI terikat identitas perusahaan/user/sesi/konteks/izin/scope. Pergantian batas identitas tidak memakai pilihan atau nominal sesi lama. Refresh daftar normal tidak membuang input form secara diam-diam; perubahan izin/scope pada server tetap diperiksa kembali pada setiap command. Error, offline, reload, pagination dan receipt ditampilkan dengan label persisten, status tekstual serta ringkasan error terhubung ke field bila tersedia. Bahasa Indonesia/English dan tema existing dipakai pada layout yang sama.

## Bukti dan batas

Gate teknis LIM-UI-01–08 merinci pembacaan/izin/audit/HTTP; bukti browser mencakup create–request–checker–efektif–nonaktif, minimum provider, kegagalan izin/scope/offline serta aksesibilitas desktop/ponsel. Gate ini memetakan kriteria existing, bukan menambah denominator atau bobot baru.

Skema tetap 38 migrasi/90 tabel. Tidak perlu migrasi atau grant baru. Runtime default tetap tertutup dan pengujian hanya target sintetis milik run. Tidak ada perubahan UAT/usaha, upload berkas, akses penyimpanan, scanner, jaringan eksternal, push, merge atau deploy.

UI ini tidak menutup otomatis LOCAL023/025. Pemetaan sisa syarat perlu dibaca bersama batas CMD-01/02/03; posting/invoice/ledger uang berada di paket lain. SB-04 secara eksplisit tidak mengizinkan scanner/pipeline/file-access baru. Jalur lampiran nyata tetap tertutup sampai keputusan yang diperlukan tersedia.
