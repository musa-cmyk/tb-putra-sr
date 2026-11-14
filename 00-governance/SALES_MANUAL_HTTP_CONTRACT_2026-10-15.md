# Kontrak teknis HTTP harga manual pada draf sintetis

Status: pelaksanaan lokal SB-01–SB-06 setelah keputusan owner batas gabungan, 15 Oktober 2026. Rujukan: `SALES_MANUAL_BINDING_OWNER_DECISION_2026-10-15.md`, `SALES_COMBINED_ALLOWANCE_OWNER_DECISION_2026-10-15.md`, BR-03.03–03.05, BR-04.09, LOCAL023/LOCAL025. Dokumen ini memetakan perintah yang sudah disetujui ke HTTP; tidak menetapkan nominal usaha atau memberikan hak kepada akun nyata.

Semua rute memakai autentikasi aplikasi dan izin server yang diperiksa kembali. Rute kasir memerlukan konteks perusahaan, cabang, gudang dan kasir yang cocok dengan sesi. Seluruh baris draf harus berada dalam cakupan pengguna. Versi mengikat order, bukan versi baris yang tidak ada pada tabel canonical. Runtime produksi tetap tertutup; fixture hanya mengaktifkan database sintetis lokal yang telah diverifikasi ownership-nya.

| Perintah | Rute setelah `/api/v1` | Izin |
| --- | --- | --- |
| Baca konteks dan alasan | GET `/sales-orders/{orderId}/manual-price-context` | `sales.price.override` serta baca/edit order |
| Simpan proposal | POST `/sales-orders/{orderId}/manual-price-proposals` | `sales.price.override` serta baca/edit order |
| Terapkan proposal | POST `/sales-manual-price-proposals/{proposalId}/apply` | maker/sesi yang sama, izin override saat ini |
| Ajukan pemeriksaan | POST `/sales-manual-price-proposals/{proposalId}/approval-requests` | maker/sesi yang sama, izin override saat ini |
| Buat konfigurasi belum aktif | POST `/sales-manual-limits` | `pricing.manual_limit.manage`, cakupan target |
| Baca konfigurasi | GET `/sales-manual-limits/{limitId}` | pengelola, cakupan target |
| Ajukan aktivasi/nonaktif | POST `/sales-manual-limits/{limitId}/approval-requests` | pengelola, cakupan target |

POST memerlukan `Idempotency-Key`; perubahan pada resource existing juga memakai `If-Match: "vN"`. Pembuatan proposal menerima `lines` (UUID baris, harga usulan, diskon baris, alasan, catatan, UUID lampiran) dan `invoice_discount_amount`. Identitas order dan versi berasal dari path/header. Jumlah barang, total, status, actor dan pernyataan persetujuan tidak dapat diisi klien. Apply/ajukan proposal menerima objek kosong. Permintaan konfigurasi menerima target aktif dan alasan; nominal/scope/periode konfigurasi yang sudah dibuat tidak dapat diubah.

Respons kasir menyembunyikan minimum, nominal batas, serta sumber persetujuan harga. Konteks baca mengembalikan rincian diskon dari aplikasi immutable yang cocok dengan versi order saat ini; diskon tanpa bukti rincian ditolak. Lampiran wajib tidak dapat dilewati: pemilih berkas belum tersedia pada tahap ini dan verifikasi berkas yang belum tersedia tetap menolak penerapan.

Penyimpanan proposal dan penerapan menyertakan audit, outbox dan receipt idempotensi dalam transaksi atomik. Penerapan menaikkan versi draf sekali, memperbarui nominal canonical baris/header, serta menyimpan hubungan proposal/aplikasi immutable. Stok, reservasi dan pembayaran tidak berubah. Harga setelah diskon di bawah minimum memakai request dan aksi F0-B canonical dengan checker independen serta izin khusus; tidak ada endpoint persetujuan alternatif. Perubahan material membatalkan kelayakan snapshot lama dan memerlukan proposal baru.

Ini belum memenuhi seluruh penerimaan LOCAL023/LOCAL025. Tampilan browser, pemeriksaan berkas nyata, pemulihan skema baru, serta penjualan final tetap harus dibuktikan terpisah. Progres keseluruhan tetap 52,25%.
