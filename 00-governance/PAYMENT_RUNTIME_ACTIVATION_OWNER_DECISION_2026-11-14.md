# Keputusan Owner — Menyalakan Pembayaran dan Kas (SIP-06)

Status: **ACTIVE — keputusan Owner 14 November 2026**, melengkapi SIP-05
(`SALES_RUNTIME_ACTIVATION_OWNER_DECISION_2026-11-14.md`), CMD-04
(`CMD04_PAYMENT_POSTING_OWNER_DECISION_2026-11-06.md`) dan CSH-CLOSE
(`CSH_CLOSING_VARIANCE_OWNER_DECISION_2026-11-05.md`).

Sumber: jawaban Owner di sesi Claude (14 Nov 2026) atas dua pertanyaan pilihan.

## Keputusan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| SIP-06a | Cara menyalakan pembayaran tunai dan buka/tutup kas | **Ikut aktivasi penjualan usaha.** | Modul pembayaran, sesi kas dan konfigurasi pembayaran didaftarkan di API, tetapi penulisnya hanya berjalan bila perusahaan memiliki aktivasi penjualan usaha yang disetujui (SIP-05) atau runtime DEMO terverifikasi. Tiap loket tetap memerlukan konfigurasi konteks kas yang disetujui (CMD-04). Tidak ada saklar env. |
| SIP-06b | Metode pembayaran saat toko mulai memakai aplikasi | **Tunai + transfer bank + QRIS.** | Tunai lebih dulu (sudah ada fondasinya). Transfer dicatat setelah dana masuk diverifikasi; QRIS setelah konfirmasi berhasil (CMD-04 butir 1). Transfer/QRIS memerlukan kontrak bukti non-tunai, rekening/penyedia, dan keputusan verifikator — ditanyakan per tahap. Go-live menunggu ketiganya siap. |

## Tahapan

1. Daftarkan modul pembayaran/kas di API, gerbang ke aktivasi penjualan (SIP-06a).
2. Tutup kas harian dengan selisih Rp0 otomatis + alasan dan persetujuan pihak lain (CSH-CLOSE).
3. Transfer bank: bukti dana masuk + verifikasi.
4. QRIS: konfirmasi penyedia.

Setiap tahap: PR terpisah, CI hijau, review dan merge oleh Owner.

## Keputusan tambahan

| ID | Topik | Keputusan Owner | Akibat untuk sistem |
|---|---|---|---|
| SIP-06c | Draf struk tunai yang belum diposting saat tutup kas | **Tutup kas ditolak dulu.** | Kasir harus memposting atau membatalkan draf (beralasan, tercatat) sebelum menutup kas. Pembatalan: `POST /payment-receipts/{id}/cancel`, DRAFT → FAILED, hanya kasir pemilik laci yang masih buka. |

## Status implementasi

| Tahap | Branch / PR | Isi |
|---|---|---|
| 1 | PR #26 (di `main` via #27) | Modul pembayaran/kas terdaftar di balik aktivasi penjualan. |
| 2 | `feat/cash-session-close` | CMD-13 tutup kas (CSH-CLOSE-01..04) + pembatalan draf struk (SIP-06c). Migrasi 000068. |
| 2b | `feat/cash-ui` | Layar kasir: form tutup kas di detail sesi kas, tombol batalkan draf struk, halaman kas/pembayaran/master bank/metode bayar/konfigurasi dinyalakan, menu Kas & Pembayaran di header. Semua penulisan tetap melewati aktivasi penjualan (SIP-06a). |
