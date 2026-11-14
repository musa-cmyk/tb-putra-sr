# Faktur penjualan — keputusan pemilik 14 November 2026

Status: **OWNER APPROVED** untuk parameter di bawah. Ini dasar kontrak tahap "posting
penjualan → faktur". Implementasi tetap harus lulus CI, tes negatif, dan review Owner
per Pull Request; dokumen ini bukan penerimaan runtime.

Sumber: jawaban Owner atas empat pertanyaan pilihan di sesi Claude (14 Nov 2026),
mengisi parameter Business Rules §7 butir 3, 10, dan 11 serta BR-SAL-07/08 yang
sebelumnya PENDING.

## Keputusan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| SIP-01 | PPN | **Belum diputuskan.** | Pajak tetap dimodelkan sebagai tax profile ber-versi (BR-03.07, BR-02.04/05) tetapi **tidak ada profil aktif**. Faktur nyata menyimpan `tax_total = 0` dan snapshot "tanpa pajak". Mengaktifkan PPN kelak = keputusan baru + maker-checker; faktur lama tidak berubah. Profil DEMO 10% (ATT-SALES-DEMO) **tidak boleh** dipakai untuk faktur nyata. |
| SIP-02 | Pembulatan total | **Ke Rp100 terdekat.** | `grand_total` dibulatkan HALF_UP ke kelipatan Rp100 (…49 turun, …50 naik); selisih bertanda disimpan di `rounding_adjustment` (L024-WR-01). Perhitungan baris tetap presisi dua desimal (BR-00.09). |
| SIP-03 | Nomor faktur | **`INV/{KODE_CABANG}/{YYYYMM}/{0001}`**, urutan per cabang, mulai ulang tiap bulan. | Dibuat saat POST (BR-04.12), unik per cabang+periode, tidak dipakai ulang walau faktur di-void (BR-13.01). Template disimpan sebagai konfigurasi penomoran ber-approval (BR-02.04). |
| SIP-04 | HPP | **Rata-rata tertimbang (weighted average).** | Mengunci Business Rules §7 butir 3. Rata-rata perpetual per SKU per lokasi stok di `stock_balances.average_cost` (tingkat yang sama dengan saldo stok): penerimaan ber-harga menggeser rata-rata; barang keluar dan penyesuaian tanpa harga dinilai pada rata-rata saat itu; transfer membawa biaya asal. Biaya yang tidak diketahui tetap NULL, tidak ditebak. HPP baris faktur di-snapshot saat stok keluar. Impor saldo awal (cutover) **wajib** membawa harga modal. |

## Batas tahap pertama (slice SIP-A)

Disarankan dikerjakan sebagai slice kecil terpisah, masing-masing PR sendiri:

1. Profil hitung nyata: tanpa pajak + pembulatan Rp100, menggantikan profil DEMO
   hanya untuk dokumen nyata (DEMO tetap untuk data sintetis yang sudah ada).
2. Konfigurasi penomoran faktur SIP-03 lewat proposal ber-approval.
3. Perintah POST untuk pesanan **ambil sendiri** yang sudah CONFIRMED/APPROVED:
   faktur POSTED + baris, stok keluar dari ledger, piutang awal di
   `receivable_ledger`, HPP SIP-04, audit + outbox, idempoten, satu transaksi.
   Setelah itu pembayaran tunai CMD-04 yang sudah ada bisa melunasinya.

Di luar slice ini: pengiriman (stok keluar saat dispatch), pembayaran non-tunai/campuran,
kredit dan limit, void/reversal, cetak struk/faktur. Masing-masing butuh kontrak sendiri.

## Status implementasi

| Langkah | PR | Isi | Batas |
|---|---|---|---|
| HPP SIP-04 | #21 `feat/inventory-average-cost` | Mesin rata-rata tertimbang di ledger stok. | — |
| POST ambil sendiri (butir 3) | `feat/sales-pickup-posting` | Migrasi 000064 (izin `sales.order.post`, tabel bukti `sales_order_postings`, penjaga DB status POSTED dan faktur POSTED), `POST /api/v1/sales-orders/{orderId}/post` (SAL-07). | Masih hanya pada runtime DEMO terverifikasi (database sintetis LOCAL024), nomor `DEMO-INV-{SEQ}`. Wajib pelanggan (pakai pelanggan "Umum" untuk pembeli tanpa nama), hanya CASH + PICKUP tanpa biaya. HPP `null` bila stok lama belum punya harga modal. |
| Profil hitung nyata + penomoran SIP-03 (butir 1–2) | berikutnya | Mode usaha (LIVE). | Menunggu PR di atas. |
