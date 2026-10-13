# Persetujuan publikasi situs lokal

Basis `570d4332fa60c8bcb902a531e37344fdc1ed69e4`, branch `feat/pricing-foundation`. PUB-APR-001..008 disetujui melalui delegasi owner; PUB-APR-009 disetujui lewat elicitation resmi dan dikonfirmasi induk. Bukti persetujuan lengkap tetap lokal di `.local/PERSETUJUAN_OWNER_PUB_APR_009_2026-10-13.json`; kontrak additive di [PUBLICATION_APPROVAL_ADDENDUM_v1.0](../../00-governance/PUBLICATION_APPROVAL_ADDENDUM_v1.0.md).

## Hasil yang terbukti

**60/60 PostgreSQL/browser PASS, nol gagal/skip** pada run `2026-10-13T02-54-17-604Z-0e6845a0cd`. Source tidak berubah selama run. Tiga backup/pemulihan logis masing-masing cocok untuk **82 tabel/32 migrasi**, sumber tidak berubah, dan container/volume disposable dibersihkan setelah identitasnya diperiksa. Semua data sintetis; UAT tidak dipakai atau dimigrasi.

Pengajuan 201 membekukan candidate non-price, versi seluruh setting, hash baseline/dependensi, maker, snapshot ID unik, dan policy/steps F0-B. Publik tetap membaca situs lama sampai checker independen menyetujui. Final memakai satu transaksi untuk setting history, actions/status, audit, outbox dan receipt. Publish/unpublish langsung yang sah tetap 200; policy efektif tetap menutup bypass.

PUB-APR-009 hanya membuka RETURN/REJECT non-aktivasi untuk adapter public_site dengan subject terkini valid/positif. APPROVE/CANCEL dan adapter lain tetap menolak stale. Versi request, izin/scope/DENY, role snapshot, independensi, expiry dan replay tetap diperiksa. Audit/outbox mencatat versi frozen/current dan reason code; alasan action tetap wajib. Browser membuktikan root stale dikembalikan, maker mengikuti tautan pengajuan baru, supersedes tertaut, lalu checker menyetujui snapshot baru. Urutan lock pendahulu sebelum situs diuji terhadap race keputusan/pengganti.

| ID | Status tahap | Bukti/batas |
|---|---|---|
| PUB-APR-001 | Selesai diuji | HTTP 201, permission/tenant/OCC, input strict, versi 0 ditolak |
| PUB-APR-002 | Selesai diuji | Snapshot/hash drift settings/host/branch/product/SKU/category, price unchanged, privasi; timestamp null kompatibel |
| PUB-APR-003 | Selesai diuji | Self-checker, policy absent/ambigu/null-role/self-step/condition, role/izin/akun/session/scope/DENY; policy kemudian diubah tidak mengganti snapshot |
| PUB-APR-004 | Selesai diuji | Final atomicity, dua checker, request/action rollback audit/outbox, concurrency dan lock supersedes |
| PUB-APR-005 | Selesai diuji | RETURN/REJECT/CANCEL/EXPIRED tidak mengaktifkan; role historis tidak membuka proposal checker lain yang isinya sama |
| PUB-APR-006 | Selesai diuji | Receipt awal setelah terminal/master berubah, fresh publisher permission/scope, key berbeda payload, replay dan concurrent retry |
| PUB-APR-007 | Selesai diuji pada batas non-price | Direct 200 kompatibel; harga/promo/analytics/attachment tetap tertutup |
| PUB-APR-008 | Selesai diuji lokal | API/DB nyata lewat browser maker/checker, 21 gambar/axe pada 360/820/1280; teknologi bantu/printer/English/tema gelap belum diuji khusus alur baru |
| PUB-APR-009 | Selesai diuji | Stale RETURN/REJECT/supersedes/approve baru; maker/role salah/DENY/request OCC/alasan/expiry/APPROVE/CANCEL tetap ditolak, rollback, adapter harga tetap menjaga stale guard |

Regresi generic approval/read/request, UI approval dan kontrak: **64/64 PASS**. Lint/format, build API/admin/client, OpenAPI dan generated client cocok; **13/13 pengaman isolasi** PASS. Panduan React diperiksa untuk boundary server/client, identity cache, hooks, mutasi dan aksesibilitas; tidak mengubah CSP atau storage autentikasi.

Run gagal tetap disimpan: pertama 23/38, gabungan 157/160 dan 161/162. Sebagian fixture/audit assertion belum sesuai schema; tes role historis menemukan celah pencocokan proposal identik dan diperbaiki dengan snapshot ID unik. Run 45/45 hijau adalah checkpoint sebelum PUB-APR-009; tidak mewakili extension terakhir. Regresi publikasi existing 118 kasus lulus pada run gabungan terakhir sebelum extension. CI existing untuk SHA commit final dijalankan setelah push dan dicatat dalam checkpoint lokal; laporan ini tidak mengklaim hasil CI sebelum selesai.

## Berkas, demo dan batas

Perubahan meliputi addendum/OpenAPI/client, SitePublicationService transaction port, SiteApprovalAdapter/RequestService/controller/module/schema, capability F0-B terdaftar, UI pengajuan/tautan supersedes, native/browser tests dan alat/guide demo. **Tidak ada migration baru, grant/policy/checker usaha atau perubahan konfigurasi nyata.** Lima WIP lama dipertahankan dan tidak masuk commit. Tidak ada merge/main, hosting/domain, tunnel, firewall, instalasi atau akses permanen baru.

Buka `.local/review-site-approval-mandiri.html` melalui File Explorer atau berbagi layar manual; galeri mandiri tanpa akun/server/internet. Gambar adalah hasil demo, bukan tombol transaksi. Untuk menjalankan demo terverifikasi lagi, ikuti [LOCAL_CLIENT_REVIEW](../../09-runbooks/LOCAL_CLIENT_REVIEW.md). Bukti JSON/log/arsip/gambar berada dalam folder run di atas dan tidak dipush.

Harga angka/perubahan kebijakan harga, asset canonical, stock threshold, promo/analytics riil dan approval publikasi pertama versi 0 tetap belum dibuka. Policy/role checker usaha harus dikonfigurasi berdasarkan keputusan owner. Pemulihan yang diuji adalah data logis sintetis; UAT, mesin penuh, RPO/RTO dan hardware belum diterima. Paket LOCAL-038 tetap parsial 0,5; denominator 100 poin/42 paket, estimasi keseluruhan **49%**, dan poin selesai diuji **43,5** tetap. Ini menutup persetujuan non-price, bukan seluruh proyek.
