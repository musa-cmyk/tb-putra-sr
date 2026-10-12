# Penilaian dampak 43 pemeriksaan tambahan

Penjelasan source masing-masing tes tidak berubah saja tidak cukup: import Pricing/Public pada AppModule dan permission catalog migration baru dapat memengaruhi komposisi dependency serta bootstrap otoritas. Karena itu belum menyatakan gate keseluruhan selesai. Commit awal `1d5394d` telah dikirim sebagai milestone source; CI gagal dan modul berikutnya tidak dimulai.

Sebelum push perbaikan CI, jalankan tambahan yang relevan di lingkungan sintetis:

| Kelompok | Opt-in yang dilewati | Alasan perlu dibuktikan |
|---|---:|---|
| Customer reviewer authority native | 34 | Permission catalog bertambah; pastikan tetap tepat dua grant baca, scope/DENY/revocation dan replay/rollback |
| Inventory configuration CLI native | 2 | Guard target lokal dan dampak konfigurasi/otoritas tetap benar setelah migration |
| Receipt-policy CLI native | 2 | Catalog/role allowlist, revocation dan concurrency tetap benar |
| Compiled ceremony CLI | 1 | Memuat DI AppModule aktual setelah Pricing/Public ditambahkan |
| Inventory native concurrency dan browser nyata | 2 | Komposisi approval/inventory serta UI yang memakai API nyata |
| Maker-checker browser nyata | 1 | Persetujuan independen nyata dan transport auth/proxy |
| Pub/Sub emulator | 1 | Dispatcher/outbox existing masih mengakui publish canonical; perubahan public menambah jenis event |

Total 43. Bukan pengecualian hanya karena skip bawaan. Runner `--runtime` memakai container PG baru yang identitas/label/image/volume/loopback-nya dibuktikan; nama DB `tbpsr` diwajibkan guard ceremony tetapi merupakan database sintetis pada server baru, bukan UAT yang dipertahankan. URL tidak diambil dari environment bisnis atau diberikan caller. Seed/config/actor hanya fixture. Port frontend/API 13000/14000 harus kosong dahulu, mengikat loopback dan ditutup setelah uji. Build yang sudah lulus dipakai, satu worker, tanpa build/coverage lain bersamaan.

Pub/Sub diuji terpisah sesudah PG/browser selesai. Image official emulator sudah ada lokal; tidak menarik/install image, membuka firewall atau memanggil Pub/Sub cloud. Tidak menjalankan Compose/UAT retained, mengubah akun bisnis, atau melakukan restore database aktif. Bukti kegagalan/success dan snapshot disimpan `.local`; tidak dikirim ke GitHub.

## Penutupan dengan bukti baru

Run `.local/local-review/2026-10-12T03-41-56-102Z-1516243ad6/evidence.json`: **PASS 130/130, 0 skip**, pada enam berkas terkait. Perbandingan judul terhadap peta skip sebelumnya membuktikan **42 target**, tidak ada judul yang hilang. Termasuk native authority 34, dua inventory CLI, dua receipt-policy CLI, compiled ceremony satu, satu native concurrency inventory dan dua browser API nyata maker-checker/inventory. Kasus pendukung pada kelompok yang sama tidak dihitung sebagai tambahan unique coverage.

Keempat database sintetis (`tbpsr_test`, dua database customer/pricing ber-nonce dan `tbpsr` milik container baru) dipulihkan: 77 tabel cocok, 30 migration, source tidak berubah. Server frontend sendiri ditutup; container/volume sendiri dihapus dengan guard identitas. UAT retained tidak dibuka.

Run `.local/local-review/emulator-2026-10-12T03-47-09-552Z-9aa0b7b104/evidence.json`: **PASS 1/1**, 0 skip. Official emulator lokal menerima inisialisasi/replay dan mengakui canonical outbox publish. Container sendiri dibersihkan. Total 43 opt-in tambahan sudah terbukti baru; bukan pengecualian hanya karena skip. Empat skip concurrency embedded juga cocok judul dengan PASS native sebelumnya; 402 lainnya berada pada native existing/publication terpisah.

Pengujian `--runtime` ditambahkan ke workflow milestone setelah build dan publication, satu worker dengan server loopback serta database ephemeral baru. Emulator satu tetap dibuktikan lokal tanpa pull/instalasi; tidak mengklaim emulator cloud atau semua penerimaan v0.1 selesai.
