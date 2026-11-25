# Keputusan Owner — Pembayaran Non-Tunai dan Kredit/Tempo, 2026-11-22

Status: ACTIVE. Dasar: keputusan Owner 19 Nov 2026 (`STORE_SETUP_OWNER_DECISION_2026-11-19.md`)
NEXT-01 urutan ketiga ("pembayaran non-tunai") dan NEXT-04 (transfer bank, QRIS statis,
kredit/tempo), serta jawaban Owner 22 Nov 2026 di bawah. Mengisi hal yang dibiarkan terbuka oleh
Workflow 03-B (rule PAY-*, BR-QR-01) dan BR-05 tanpa mengubah aturan LOCKED BR-05.01–05.12.

| ID | Pertanyaan | Keputusan Owner |
|---|---|---|
| NC-01 | Siapa memastikan uang transfer bank / QRIS statis benar-benar masuk sebelum lunas | **Kasir langsung mencatat lunas** dengan nomor referensi transfer/notifikasi (tanpa langkah cek Pemeriksa) |
| NC-02 | Rekening tujuan transfer untuk demo | **Rekening contoh**; rekening asli toko ditambahkan Owner sendiri lewat menu. Nomor rekening tidak diketik di chat |
| CR-01 | Lama jatuh tempo kredit | **Diatur per pelanggan** (mis. 7/14/30 hari) oleh Pemilik; pelanggan tanpa pengaturan tidak boleh kredit (BR-05.05) |
| CR-02 | Penjualan kredit yang membuat utang pelanggan melewati batas kredit | **Perlu persetujuan Pemeriksa** (F0-B); tanpa persetujuan penjualan tidak jalan |

## Akibat yang disepakati

- NC-01: risiko bukti transfer palsu diterima Owner. Pengaman yang tetap ada: nomor referensi
  wajib (metode `requires_reference`), referensi yang sama tidak bisa dipakai dua kali untuk metode
  yang sama, metode harus aktif di loket itu (konteks loket yang disetujui, BR-05.01), pembayaran
  non-tunai tidak boleh lebih dari sisa tagihan (BR-05.03), tercatat di audit, dan tidak menambah
  uang di laci kas.
- NC-02: rekening disimpan dalam bentuk tersamar (`account_no_masked`, mis. `•••• 1234`) sesuai
  skema; daftar rekening untuk kasir tidak menampilkan nomor rekening.
- CR-01/CR-02 berlaku pada tahap kredit/tempo (PR terpisah setelah non-tunai).

## Tahapan

1. **PAY-NC-01a** — rekening bank lewat menu (Lock API `POST /banks`, izin baru
   `master.bank.create`); metode transfer bank dan QRIS boleh diaktifkan di loket lewat
   persetujuan konteks yang sudah ada; data demo: metode Transfer Bank, QRIS, dan satu rekening contoh.
2. **PAY-NC-01b** — kasir mencatat pembayaran transfer/QRIS untuk faktur (PAY-02 buat, PAY-05
   posting) tanpa laci kas.
3. **CRD-01** — pengaturan kredit per pelanggan (tempo + batas), penjualan kredit, persetujuan lewat
   batas, umur piutang.

## PAY-NC-01b — rincian penerapan

- Menu kasir **Bayar transfer / QRIS**: nomor faktur, metode, rekening tujuan (khusus transfer),
  jumlah, dan nomor referensi. Halaman membuat struk (PAY-02) lalu langsung memposting (PAY-05);
  mengulang setelah hasil belum pasti memakai kunci yang sama sehingga tidak dobel.
- Struk non-tunai tidak terikat laci kas (`cash_session_id` kosong) dan tidak membuat pergerakan kas;
  penutupan kas tidak berubah. Daftar Pembayaran (tunai) belum menampilkan struk non-tunai; struk
  penjualan (PRINT-01) menampilkan metode dan nomor referensinya.
- Migration 000079 (hanya tambah): `payment_noncash_drafts` (niat draf yang tidak bisa diubah) dan
  `payment_noncash_postings` (saksi posting; referensi unik per metode selamanya), pemeriksaan saat
  commit (metode aktif di loket, rekening aktif, alokasi = jumlah, entri piutang PAYMENT, tanpa kas,
  saldo faktur cocok), dan aturan "struk POSTED wajib punya posting" diperluas untuk posting non-tunai.
- Batal penjualan (VOID-01) tetap menolak penjualan yang dibayar non-tunai (`NON_CASH_PAYMENT`);
  pengembalian lewat metode asal (BR-05.09) menyusul.

## Keputusan tambahan Owner 2026-11-22 (kredit/tempo)

| ID | Pertanyaan | Keputusan Owner |
|---|---|---|
| CR-03 | Pelanggan dengan faktur kredit lewat jatuh tempo yang belum lunas, boleh kredit baru? (BR-03.10, CONFIG) | **Diblokir dengan toleransi 7 hari**: kredit baru ditolak bila ada faktur telat lebih dari 7 hari; Pemeriksa tetap bisa menyetujui pengecualian |
| CR-04 | Siapa mengatur batas kredit dan lama tempo per pelanggan | **Pemilik langsung** lewat menu (izin `finance.customer_credit.*`), setiap perubahan tercatat di audit; tanpa langkah persetujuan |

### CRD-01a — profil kredit pelanggan (Lock API customer-credit-profiles)

- Tabel `customer_credit_profiles` sesuai Lock Database: `credit_limit` (≥ 0), `payment_term_days`,
  `credit_status` (`ACTIVE`/`INACTIVE`), `exposure_cache` (bukan sumber kebenaran; paparan selalu
  dihitung dari `receivable_ledger`), `last_reconciled_at`. Satu profil per pelanggan.
- API `GET/POST /customer-credit-profiles`, `GET/PATCH /customer-credit-profiles/{id}` (versi wajib),
  `POST /customer-credit-profiles/{id}/deactivate`. Izin katalog baru (migration 000080):
  `finance.customer_credit.read`, `.create`, `.update`, `.deactivate` (tanpa grant; Pemilik lewat SETUP-03).
- Pelanggan tanpa profil aktif, atau dengan tempo 0 hari, **tidak boleh kredit** (BR-05.05).
- Paparan (BR-03.08) = saldo piutang pelanggan saat ini; ditampilkan bersama batas, sisa batas,
  dan faktur yang telat lebih dari toleransi.

### CRD-01b — penjualan kredit di kasir

- Kasir memilih **Kredit / tempo (bayar nanti)** untuk pelanggan terdaftar yang mengambil sendiri
  barangnya. Konfirmasi menolak pelanggan tanpa profil kredit aktif, tempo 0 hari, atau batas 0
  (BR-05.05, `BUSINESS_RULE_VIOLATION`). Penjualan kredit dengan pengantaran atau harga khusus di
  bawah minimum belum tersedia.
- Saat posting, server mengunci profil kredit pelanggan lalu menghitung ulang utang dari piutang:
  ditolak `409 CREDIT_LIMIT_EXCEEDED` bila utang + penjualan melewati batas (BR-03.09) atau ada
  faktur telat lebih dari 7 hari (BR-03.10, CR-03). Dua penjualan bersamaan tidak bisa memakai
  batas yang sama.
- Faktur kredit jatuh tempo pada tanggal faktur + tempo profil (BR-05.06); entri piutang membawa
  jatuh tempo yang sama; struk mencetak **Jatuh tempo**. Pelanggan membayar nanti lewat menu
  pembayaran yang sudah ada (tunai, transfer, QRIS).
- **Pengecualian kredit** (BR-03.11, CR-02/CR-03): kasir mengajukan dengan alasan modul
  `sales.credit_override` (izin baru `sales.order.credit_override`, migration 000081); Pemeriksa
  independen menyetujui lewat F0-B. Pengecualian hanya untuk satu penjualan pada versi dan nilai itu,
  dengan batas = total penjualan, berlaku sampai akhir hari, dipakai sekali saat posting, dan gugur
  bila utang pelanggan bertambah sejak diajukan. Batas kredit pelanggan tidak berubah.
- Migration 000081 (hanya tambah): fungsi `customer_credit_exposure` (satu definisi utang untuk
  layanan dan pemeriksaan commit), saksi `sales_credit_overrides` dan `sales_credit_postings`,
  pemeriksaan saat commit (profil aktif pada versi yang dipakai, jatuh tempo sesuai tempo, batas dan
  aturan telat tetap terpenuhi atau pengecualian yang dipakai cocok), serta penjaga header penjualan
  yang hanya menerima CREDIT dengan saksi tersebut.
- Batal penjualan kredit yang belum dibayar pada hari yang sama memakai VOID-01 (tanpa uang kembali).
- Menyusul: laporan umur piutang (CRD-01c).

### CRD-01c — umur piutang (Lock API PAY-07/PAY-08, REC-01)

- Keputusan Owner 2026-11-25: dikerjakan berikutnya ("Umur piutang"). Hanya baca; tidak ada
  migration, izin, atau grant baru.
- `GET /api/v1/receivables` (PAY-07) dan `GET /api/v1/customers/{customerId}/receivable-ledger`
  (PAY-08), izin `finance.receivable.read`. Karena memuat utang seluruh pelanggan, hanya akun dengan
  akses **seluruh perusahaan** tanpa DENY yang boleh membaca; akun satu cabang ditolak
  `SCOPE_FORBIDDEN` dan menu disembunyikan.
- Kelompok umur (BR-05.12) dari hari lewat jatuh tempo faktur: belum jatuh tempo, 1–30, 31–60,
  61–90, lebih dari 90 hari. Saldo dihitung ulang dari `receivable_ledger` dalam satu snapshot;
  jumlah kelompok + kelebihan bayar harus sama dengan total pelanggan, bila tidak dijawab 503 dan
  tidak ditampilkan. Keadaan "Kredit baru ditahan" memakai aturan telat lebih dari 7 hari (CR-03).
- Rincian pelanggan memakai pembaca kanonik piutang (snapshot repeatable read): faktur terbuka,
  riwayat dengan saldo berjalan, dan nomor bukti bayar. Halaman `/finance/receivables` menyediakan
  saringan (yang masih berutang / hanya yang telat / semua), pencarian, dan unduhan CSV dari baris
  yang ditampilkan.
