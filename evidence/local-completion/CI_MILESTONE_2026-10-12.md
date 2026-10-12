# CI milestone lokal - 12 Oktober 2026

Push pertama berhasil pada `feat/pricing-foundation`: SHA lokal dan remote sama, `1d5394d8fbe84a71c4ee4605bbc63f1dad1106ff`. Main tetap `a65f74356aa2b2abc66d54c45f5b94789ba8907e`. Tiga JSON keluaran lokal tetap untracked dan tidak dikirim. Tidak membuat PR, merge, deploy atau mengubah UAT.

CI pertama [38199232514](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38199232514) gagal pada `pnpm test:postgres`. Sebanyak 332 kasus lulus; suite `pricing.http.integration.test.ts` gagal dimuat karena entry package `@tbpsr/observability` belum tersedia pada checkout bersih. Delapan kasus HTTP belum berjalan. Tahap berikutnya dilewati akibat failure; bukan dianggap PASS.

Perbaikan hanya workflow milestone: tambahkan build paket observability sebelum release/test PostgreSQL, melengkapi database/config/security yang sudah dibangun. Tidak mengubah source aplikasi, assertion, timeout, permission, data usaha atau jalur UAT. Build/lint/format/configuration yang relevan diperiksa sebelum commit/push perbaikan; bukti unit, browser dan native aplikasi sebelumnya tetap karena source runtime sama. CI untuk SHA berikutnya harus selesai hijau sebelum modul selanjutnya.

Metadata CI dibaca dengan autentikasi Git existing yang ditangani hanya di dalam proses; token/credential tidak ditampilkan atau ditulis ke disk. Log job dibaca melalui konektor GitHub; tidak membuat token, menambah scope atau akses permanen. Nama workflow berbeda dari pemicu notifikasi Telegram existing; relay tidak diaktifkan. Seluruh test/restore tetap ephemeral/sintetis.

Compiler TypeScript yang sudah terpasang telah menjalankan tepat script build paket observability (`tsc -p packages/observability/tsconfig.json`): PASS, entry `dist/index.js`/logger tersedia. Wrapper pnpm lokal sempat menawarkan penggantian modules directory dan menolak tanpa TTY; tidak dilakukan purge, install, perubahan konfigurasi atau pelemahan guard. CI sudah menjalankan install bersih sebelum build, sehingga kondisi wrapper lokal tersebut tidak dijadikan alasan melewati pemeriksaan CI. Format YAML/diff lulus.

Workflow milestone juga menetapkan satu worker/isolasi pada coverage dan `--concurrency=1` pada build; tahap berat tetap berurutan. Batas waktu dan assertion tidak diubah.

Penilaian dampak tambahan mengoreksi alasan awal bahwa source tes tidak berubah: import modul/permission catalog tetap dapat memengaruhi komposisi. Sebelum push perbaikan, seluruh 43 opt-in ditutup dengan bukti baru: `--runtime` PASS 130/130 dengan 42 judul target cocok, dan Pub/Sub emulator PASS 1/1. Rincian di `PENILAIAN_SKIP_43_2026-10-12.md`. Runtime ditambahkan pada CI setelah build. Status CI tetap belum hijau sampai SHA perbaikan diverifikasi.
