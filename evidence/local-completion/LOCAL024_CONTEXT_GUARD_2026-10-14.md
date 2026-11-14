# LOCAL024 — clear/save sebelum pindah Konteks

Lingkup BR-01.03/BR-04.08, PRD-SAL-008 dan L024-WR/LKP yang sudah disetujui. Tidak mengubah kebijakan, izin/scope/core auth, API/state bisnis, schema atau data UAT. DRAF tetap memakai writer/CAS/idempotensi existing; tidak disimpan otomatis dan tidak dibuang tanpa tindakan pengguna.

## Perubahan dan perilaku

Workspace `/pos` mendaftarkan kontrol navigasi editor. Link Konteks dan link keluar editor lain ditahan selama cart dirty, sehingga Beranda bukan jalan memutar yang menghilangkan input. Dialog native memberi pilihan:

- **Batal pindah/Escape:** editor dan input tetap, tanpa write atau navigasi.
- **Bersihkan dan pindah:** tindakan eksplisit membuang input layar sebelum berpindah. Draf server tidak dihapus.
- **Simpan dan pindah:** hanya setelah klik pengguna, writer existing menyimpan/menahan DRAFT dan editor ditutup, baru navigasi dilanjutkan. Validasi/save gagal tetap membuka dialog dan mempertahankan input. Permintaan aktif menahan navigasi; Escape saat save aktif tidak membatalkan operasi yang hasilnya belum diketahui.

Cart yang sudah tersimpan dan tidak dirty ditutup sebelum navigasi, tanpa save tambahan. Reload/keluar dokumen ketika dirty memakai peringatan browser. Listener/kontrol dilepas ketika editor unmount; tidak menyimpan cart/token ke storage. Data dari sesi/konteks lama tetap dibuang melalui boundary existing, tanpa menghambat pencabutan akses.

Implementasi pada `draft-workspace.tsx`, CSS, `operations-pos-workspace.tsx`, tipe kontrol baru `pos-context-control.ts`, tes unit dan helper browser terarah. `AppHeader` kembali identik dengan checkpoint 108 sebelum tahap ini; proteksi berada pada workspace POS, bukan perubahan shell/auth global. Runner menambah pilihan `pos-context`; kampanye valid lama tidak diulang.

## Bukti

- **8/8 unit PASS** `.local/local024-context-unit.json`: batal, clear eksplisit, save sukses/gagal, qty invalid, busy request, unmount/beforeunload, Escape saat save aktif. jsdom tidak menyediakan dialog API; mock open-state hanya pada tes. Dialog/fokus dibuktikan pada Chromium nyata.
- **Browser Operations nyata, fokus konteks PASS**, enam kelompok alur: `.local/local024-native/20261014153315657_32a248/operations-pos-proof.json`. Dialog/fokus dan Escape, link Beranda, batal tanpa write, clear sebelum pindah, qty invalid, save terpilih POST201/NOT_STARTED, cache bersih pada konteks baru, dan membuka kembali UUID/nomor/versi DRAFT server. Dialog **Axe 0 pelanggaran**.
- Data di PostgreSQL sintetis purpose/ownership terverifikasi; tidak ada reservation/ledger baru. Clear tidak membuat order. Save eksplisit satu DRAFT; membaca kembali dan pindah dari cart clean tidak membuat save tambahan. Browser/API/Next/PG runner tersebut sudah berhenti; volume/bukti tetap dipertahankan.
- TypeScript terarah dan lint source/helper/tes terkait diperiksa. Build produksi PASS di .local/pos-operations-build/20261014153057168/result.json, TypeScript dan prerender36/36 selesai; typecheck/typedRoutes tidak dinonaktifkan. Sampling kapasitas memakai helper existing dan satu runner per fase.

Percobaan browser pertama gagal pada assertion tes `payment_status` yang tidak tersedia pada DTO reader. Assertion dipindahkan ke query DB sintetis, tanpa perubahan API. Build sebelumnya menemukan pengetikan URL callback versus typedRoutes; protokol same-origin http/https divalidasi dan disimpan sebagai nilai bertipe sebelum callback. Kegagalan/bukti dipertahankan, tidak ada retry mutasi dengan hasil tidak diketahui.

## Penerimaan dan batas

Gap guard clear/save yang ditemukan pada rekonsiliasi sebelumnya ditutup oleh bukti tahap ini. Ini **belum menerima seluruh LOCAL024**: khususnya native alternate-UOM factor pecahan yang menghasilkan qty_base tidak representable, variasi dependency/UOM material lebih luas, dan closure penerimaan formal masih belum dibuktikan secara penuh. Native positif fraction yang tersedia memakai factor 1; lookup multi-unit factor 2 tersedia, tetapi bukan pembuktian inexact-base pada writer.

Prioritas sah terkecil setelah koordinasi: satu negative native test atas alternate conversion pecahan canonical/approved, harga referensi sah dan qty valid menurut scale tetapi hasil base inexact; harus ditolak atomik tanpa order/nomor/event. Tidak perlu aturan konversi/pajak/hold baru. Tidak dijalankan pada tahap guard ini.

Payment/credit/cash session, confirm/POST/invoice, delivery/retur, print/receipt final dan pemulihan operasional seluruh usaha tetap paket lain (LOCAL025..033/041), bukan alasan menolak milestone DRAFT terbatas. Rubrik/faktor/persentase **49,25% tetap**; tidak menambah poin parsial.

Seluruh delapan WIP lama tetap dilindungi. Dari 108 calon berkas sebelumnya, hanya source/runner terkait guard dan laporan/manifest yang diperbarui; sisanya cocok SHA pada checkpoint akhir. Tambahan tiga source/helper/tes dan laporan guard menjadikan **112 calon berkas** (LOCAL02474, build38). Calon publikasi terbaru tercatat di `LOCAL024_PUBLICATION_CANDIDATES_2026-10-14.json`. Source scoped layak ditinjau sebagai checkpoint DEMO dengan batasnya; belum commit/push, belum CI gabungan/remote atau deploy. Tes baru browser tetap opt-in melalui runner.

Perintah fokus: siapkan salinan `prepare-pos-operations.mjs --prepare-dev`, lalu `verify-sales-draft.mjs pos-context`. Semua dijalankan bergantian dengan Node/Docker existing pada checkout ini. Kuota akhir mingguan: 41% terpakai/**59% tersisa**; batas lima jam tidak tersedia. Setelah laporan ini menunggu koordinasi; tidak melanjutkan native precision atau publikasi otomatis.
