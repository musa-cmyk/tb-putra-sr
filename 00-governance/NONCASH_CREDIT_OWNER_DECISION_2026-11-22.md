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
