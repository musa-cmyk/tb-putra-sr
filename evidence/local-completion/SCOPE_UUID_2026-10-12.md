# Regresi keamanan: identitas UUID pada scope

Progres ditutup kembali pada **48,75% atau sekitar 49% (45–51%)**, denominator tetap 100 poin/42 paket; 43,5 poin selesai diuji. Selama bug terbukti dan sebelum gate perbaikan, LOCAL-001 dibuka kembali menjadi faktor 0,5: estimasi sementara 46,75%/39,5 poin teruji. Pemulihan faktor ke 1 memakai bukti targeted di bawah; tidak ada kredit fungsi baru atau perubahan bobot.

## Kontrak dan reproduksi

AC-GEN-004, TECH-AC-AUTH-007/008, TECH-AC-PUB-001 serta invariant tenant/scope: DENY harus menang atas ALLOW untuk entitas yang sama. Database mendefinisikan scope_id sebagai UUID. Sumber authority tetap AGENTS/PRD, Business Rules/Lock Database, dan addendum keamanan/publikasi; tidak mengubah grant atau policy usaha.

CI [38209949785](https://github.com/musa-cmyk/tb-putra-sr/actions/runs/38209949785) untuk commit `0c18bee2171c81110ce52383686dad0fb9942513` telah sukses. Bukti: native existing 340/340, lint/typecheck 24 tugas, coverage 955 lulus dengan 464 kasus opt-in, build 17 tugas, publikasi 90/90, runtime 130/130, E2E 118/118, audit nol kerentanan. Pemetaan opt-in memakai native/runtime tersebut serta bukti emulator lokal 1/1 yang sudah ada; emulator tidak diulang pada CI ini. Ini bukti SHA tersebut; belum mencakup kasus representasi UUID baru.

Uji tambahan pada `.local/local-review/2026-10-12T06-23-32-642Z-5ea7fcc1e3/evidence.json` menghasilkan **52 lulus/1 gagal**: caller ber-company ALLOW dengan branch DENY tetap mendapat 200 jika UUID referensi cabang memakai huruf besar. UUID itu menunjuk baris yang sama pada PostgreSQL, tetapi `isContextAllowed` membandingkan string persis. Run gagal tetap disimpan; tiga pemulihan cocok, sumber tidak berubah dan target uji dibersihkan.

## Perbaikan dan batas perubahan

Pembandingan scope mengubah representasi UUID yang setara menjadi identitas hexadecimal yang sama, untuk company/branch/warehouse/counter. Jenis scope tetap harus cocok dan DENY tetap didahulukan. UUID huruf besar, dengan kurung kurawal, atau tanpa tanda hubung tidak dapat menghindari DENY di service yang memakai identitas PostgreSQL. Validasi transport UUID tetap berlaku; tidak melonggarkan schema API. ID entitas berbeda, jenis scope berbeda, dan label non-UUID tidak disamakan. Scope tanpa ALLOW tetap ditolak.

Tidak menambah permission, role, fallback scope, akses perusahaan lain, maupun field bisnis. Tidak ada migrasi, token baru, perubahan akun/izin/data UAT, pengaturan keamanan/hosts/firewall atau jaringan permanen. Idempotency, state, outbox dan ledger tidak diubah oleh pembandingan ini.

## Bukti penutupan targeted

- Sepuluh kasus unit semantik mencakup keempat jenis scope, DENY/ALLOW, representasi UUID setara, ID/jenis berbeda, non-UUID dan tanpa ALLOW.
- **62/62 lulus, 0 gagal/skip**: 10 unit scope, 15 native situs, 37 native produk/cabang, termasuk HTTP branch uppercase dan service UUID berkurung/tanpa tanda hubung. Browser memakai API compiled yang dibangun ulang dan PostgreSQL sintetis.
- Bukti `.local/local-review/2026-10-12T06-38-22-621Z-220b6af6c6/evidence.json`; source mismatch nol, ketiga pemulihan masing-masing 77 tabel/30 migration cocok, sumber tetap sama dan container/volume run dibersihkan.
- Build/typecheck API, lint berkas yang berubah dan pengaman isolasi 13/13 lulus. Tidak mengulang seluruh coverage/E2E/native lama pada laptop. `--scope-uuid` mereproduksi kumpulan targeted tanpa menerima URL atau target database existing.

Kuota terbaru 80% tersisa; kredit tambahan 0, biaya per bagian tidak tersedia. Commit/push berikutnya hanya koreksi scope, tes/harness dan laporan; WIP lain dipertahankan. Verifikasi CI untuk SHA koreksi dilakukan sebelum fitur berikutnya. Berikutnya tetap PUB-ADM-003/004 dan modul lokal lain sesuai dependency, dengan konfigurasi belum sah tetap ditolak.
