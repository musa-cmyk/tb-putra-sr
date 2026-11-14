# Keputusan owner — lookup kasir dan binding Sales-only

Status: **ACTIVE — OWNER APPROVED**. Persetujuan `Sentinel_030cc0e35f788191b17d8d52d82405a5`, 14 Oktober 2026 12:41:42 UTC, "oke setuju" atas `Sentinel_7200f8ce9bfc81918e2731fae121f272`.

Owner menerima L024-LKP-01..04 pada `.local/USULAN_LOOKUP_KASIR_LOCAL024_2026-10-14.md`: satu GET `/api/v1/pos/items`, proyeksi SKU/satuan/barcode/harga referensi/available stock terikat konteks, serta port canonical untuk lookup dan writer dengan otoritas Sales. Tidak memberikan Master/Inventory/Audit tambahan, tidak impersonasi, tidak membuat mesin harga kedua.

Keranjang baru memerlukan sales.order.create. Resume order_id memerlukan sales.order.read dan sales.order.update, status DRAFT, marker LOCAL024 dan scope seluruh line. Semua memakai fresh session/epoch/assignment/permission/DENY serta company/branch/warehouse/counter canonical. Waktu server untuk baru, order_at existing untuk resume; caller tidak memilih tanggal atau actor. Save resolve ulang atomik dengan CAS/idempotensi existing.

Field publik terbatas pada kebutuhan kasir. Minimum, cost/average cost, allowance, checker/policy/approval/source privat tidak dipublikasikan. Unknown harga/stok tidak menjadi nol. Lookup read-only tidak membuat order, nomor, reservation, financial effect atau event domain. Barcode exact trim-only/current, multi-unit dipilih eksplisit. Fingerprint bukan token akses dan tidak berubah hanya karena polling clock.

Aktif hanya pada target DEMO sintetis loopback yang ownership/purpose-nya terverifikasi, provider default unavailable. Tahap baru walk-in/pickup tanpa diskon/fee positif/override. Jalur di luar batas ini tidak dipaksa ke walk-in/pickup. usable_for_sale=false dan DRAFT_REFERENCE tetap; endpoint Master/Inventory existing tetap berizin seperti semula. Tidak membuka transaksi final, UAT/data/izin nyata, commit/push/merge/deploy, atau relay.

Pembuktian wajib melalui /pos Operations nyata dengan persona Sales-only dan pengujian negatif/privasi/context/dependency yang disebut proposal. L024-WR-01..03 tetap berlaku. Keputusan ini mengizinkan perubahan terkait pada implementasi tahap sebelumnya; WIP lain dan bukti historis dilindungi.
