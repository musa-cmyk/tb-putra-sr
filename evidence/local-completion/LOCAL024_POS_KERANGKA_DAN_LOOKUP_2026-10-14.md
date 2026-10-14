# LOCAL-024 — kerangka /pos dan celah lookup kasir

Status: kerangka terproteksi dibuat; **lookup/integrasi kasir aktif tertahan kontrak**. Base HEAD `80353fa7c691a208106317676aa8fc81b237b14e`, branch `feat/pricing-foundation`. Tidak memberi penerimaan penuh atau mengubah49,25%.

Bagian sah yang dikerjakan: route `apps/operations-web/app/pos/page.tsx`, wrapper `operations-pos-workspace.tsx`, dan navigasi Kasir di AppHeader memakai permission `sales.order.create`. Wrapper memakai konteks sesi existing, mensyaratkan branch/warehouse/counter dengan scope ALLOW dan DENY menang. Workspace tahap sebelumnya dipasang dalam kondisi default tertutup, tanpa port/data/HTTP, fallback Master atau aktivasi runtime. Link daftar draf memakai `sales.order.read` existing.

Hasil: 5 tes UI boundary PASS/0 FAIL/0 SKIP pada `.local/local024-pos-boundary-unit.json`; targeted typecheck dan lint PASS. Kasus: akun read-only, anonymous, counter belum dipilih, warehouse DENY dan konteks sah tanpa HTTP/storage/save. Tes memakai page/component dan hooks/router sintetis; **belum membuktikan HTTP `/pos` Next.js atau editor aktif pada Operations**. Kampanye native/browser/recovery sebelumnya tidak diulang karena55 berkas terkait tidak berubah.

Checkpoint awal `.local/LOCAL024_WRITER_AWAL_CHECKPOINT_2026-10-14.json` mencakup25 WIP dan30 perubahan writer. Hash seluruh55 cocok sebelum dan setelah tahap; staging kosong. Tidak ada runner tertinggal, migrasi, database/akun/grant bisnis atau UAT yang diubah. Tidak commit/push/merge/deploy.

Celah: WF POS-01 menunjuk GET /skus; endpoint existing memakai master.sku.read, barcode juga Master, configured pricing internal memakai master.price_list.read, dan stock-balances memakai inventory.balance.read yang mencakup average cost. Tidak ada kontrak baru yang memetakan izin Sales ke proyeksi lookup terbatas. Writer awal memerlukan Master, sehingga bukti operator fixture bukan bukti kasir tanpa Master.

Usulan tunggal: `.local/USULAN_LOOKUP_KASIR_LOCAL024_2026-10-14.md`, L024-LKP-01..04. Mencakup satu GET /api/v1/pos/items, permission Sales untuk new/resume, header/context fresh, SKU/unit/barcode/harga referensi/available stock tanpa min/cost/approval, port canonical untuk lookup **dan writer**, waktu/order_id/context-switch, default tertutup, serta tes kasir tanpa Master/Inventory/Audit tambahan. Usulan bukan kontrak aktif dan tidak diimplementasikan.

Batas tetap: demo awal walk-in/pickup tanpa diskon/fee positif/override; harga referensi bukan final authorization. Pembayaran, invoice, reservasi, posting/delivery operasional, UAT dan produksi tetap tertutup. Kemampuan PRD lengkap tetap lanjutan. Editor hanya dapat aktif setelah kontrak dan adapter lookup/otoritasnya disetujui serta diuji.
