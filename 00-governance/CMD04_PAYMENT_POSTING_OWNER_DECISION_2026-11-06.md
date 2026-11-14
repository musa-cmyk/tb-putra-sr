# CMD-04 — keputusan pemilik 6 November 2026

Status: OWNER APPROVED untuk rancangan dan source nonaktif; bukan penerimaan runtime.

Pemilik menjawab **“setuju”** atas dua rekomendasi berikut:

1. Tunai dicatat setelah uang dan kembalian diperiksa; transfer setelah dana masuk
   diverifikasi; QRIS/kartu setelah konfirmasi berhasil; giro setelah cair. Metode
   yang bukti/integrasinya belum memadai tetap ditahan. Ini bukan VERIFIED-only
   untuk semua metode dan bukan bukti pencairan bank untuk setiap transaksi kartu.
2. Tahap pertama hanya menerima uang yang seluruhnya dialokasikan ke invoice atau
   deposit pelanggan yang sah. Pembayaran sebagian invoice tetap boleh. Penerimaan
   dengan sisa belum dialokasikan ditunda sampai kontraknya lengkap. Kembalian
   tidak otomatis menjadi deposit; BR-05.03/04/08 tetap berlaku.

## Delta teknis terbatas

Acuan: BR-05.01–11, PAY-01, AC-PAY-01-02..05, CMD-04, Lock Database
`payment_receipts/payment_lines/payment_allocations`, dan posting atomic matrix.
Bagian di bawah menerjemahkan keputusan ke source, bukan menambah kebijakan kredit.

- Slice awal: direct-post tunai DRAFT/PENDING_VERIFICATION untuk invoice pelanggan
  POSTED/LOCKED pada cabang yang sama. Invoice dan ledger piutang harus sudah
  tersedia dan cocok. Tidak membuat invoice/piutang baru, tidak memakai cache
  sebagai sumber tunggal, dan tidak menganggap ledger kosong sebagai utang nol.
- Setiap metode harus memiliki konfigurasi konteks cabang/counter eksplisit yang
  aktif dan efektif. Tidak ada konfigurasi/konfigurasi ambigu: BLOCKED. Tidak ada
  default izin direct-post, seed, assignment atau grant pada perubahan ini.
- `payment_lines.amount` dan `payment_receipts.total_amount` adalah uang bersih
  yang ditahan/dialokasikan. Untuk cash line: tender - change = amount, tender
  >= amount, change >= 0. Dua decimal exact; nilai bukan binary floating point.
- Snapshot tender/change per line immutable, terikat receipt, session/counter,
  method/context version, actor, posting dan server time. Snapshot hanya dibuat
  di transaksi posting; bukan marker client sebagai bukti non-tunai.
- Kode settlement yang didukung slice cash: UNSETTLED -> SETTLED. Tidak membuat
  enum/default global untuk metode lain. VERIFIED receipt belum didukung slice
  direct-post ini; tidak mengubahnya kembali menjadi draft atau mengarang verifier.
- Cash ledger mencatat PAYMENT_RECEIPT sebesar tender dan PAYMENT_CHANGE sebesar
  minus change bila nonzero. Net tepat sebesar amount, satu kali; opening float
  tidak ditambahkan sebagai mutasi. Cache kas dihitung dari opening + ledger,
  bukan bukti bahwa seluruh producer untuk penutupan telah lengkap.
- Invoice payment cache: PARTIAL bila remaining > 0, PAID bila remaining = 0.
  Ini proyeksi saldo ledger untuk slice ini, bukan pengganti invoice lifecycle.
- AR PAYMENT negatif per allocation, reference payment_receipt, id allocation
  canonical; allocation/AR/invoice cache/cash/snapshot/receipt/audit/outbox dan
  idempotency receipt harus commit/rollback bersama. Deposit tidak disentuh oleh
  slice invoice ini. Deposit/noncash tetap DEPENDENCY_UNAVAILABLE, bukan ALLOW.
- Semua AR insert mengambil barrier customer dan invoice pada READ COMMITTED;
  target invoice dikunci terurut; line/receipt/session dan konfigurasi terkunci.
  Konflik ditolak tanpa retry otomatis. Tidak memakai reader Finance transaksi
  read-only kedua, atau memberi kasir permission Finance tambahan.
- Server identity + session/security epoch + payment.receipt.post + scope branch/
  counter diperiksa sekarang, termasuk replay. Explicit DENY tetap menang.
  Replay mengembalikan receipt asli setelah otorisasi dan binding sumber diperiksa,
  tanpa menulis ulang ledger; session kas yang kemudian ditutup tidak mengulang
  pembayaran. Idempotency scope post terpisah dari key pembuatan receipt.

## API source nonaktif

CMD-04 tetap POST `/payment-receipts/{receiptId}/post`, Idempotency-Key dan
expected_version wajib. Slice ini menambahkan `cash_tenders[]` (line id, tender,
change) dan memerlukan `allocations[]` invoice penuh. Client tidak mengirim company,
actor, saldo, posting id, method scope atau status berhasil. Response POSTED baru
dikembalikan sesudah commit. Tidak ada endpoint/worker aktif pada AppModule.

Noncash proof binding, normalisasi/keunikan referensi bank menurut channel, payment
attachment ACL/policy/scanner, deposit writer dan invoice-origin posting tetap
prasyarat source/integrasi masing-masing; keputusan ini bukan bukti ketersediaannya.
Guard penonaktifan organisasi dan penutupan kas penuh tetap tertutup.

Tidak ada SQL/migration apply, DB/transaksi uang/UAT, runtime, akun/grant, push atau
deploy yang disetujui oleh keputusan ini. Bukti mock harus dilabeli sebagai mock.
