# Keputusan owner - pelepasan manual reservasi demo delivery

Status: **ACTIVE - OWNER APPROVED**, 15 Oktober 2026. Berlaku hanya demo sintetis lokal, bukan default usaha/go-live.

Sumber: balasan langsung user pada pertanyaan asinkron `call_0c6c5c344f844ae1a871cc93d4550795`, question item 0. Pertanyaan merujuk Lock Database `stock_reservations.expires_at` nullable, BR-06.06 dan CFG-03, serta merekomendasikan tanpa expiry otomatis supaya durasi usaha tidak ditebak.

Jawaban owner: **"Setujui demo tanpa expiry otomatis; lepas lewat pembatalan pesanan"**.

Keputusan **L025-RSV-02**: demo delivery ON_CONFIRM menggunakan pilihan eksplisit **MANUAL_RELEASE**, expiry_seconds NULL dan expires_at NULL. Stok tetap dicadangkan sampai order dibatalkan melalui command resmi sebelum posting/efek uang/fulfillment irreversible. Tidak melepas stok karena waktu menunggu, tidak memilih durasi, dan tidak mengaktifkan mode FIXED_DURATION. Mode durasi tetap ditahan sampai aturan dan worker lengkap serta keputusan terkait tersedia.

Konfigurasi tetap harus canonical, efektif, berversi, mempunyai alasan dan disahkan melalui checker independen sesuai policy yang tersedia. Tidak mengarang identitas/role checker atau grant. Migration tidak memasang konfigurasi/grant usaha. Dataset fixture memakai aktor/role/config sintetis terisolasi untuk membuktikan kontrak; tidak mengubah UAT atau data usaha.

Pelepasan manual memperbarui reservasi, reserved/available cache, status/versi order, witness, audit, outbox dan idempotensi dalam satu transaksi. Ledger/on-hand tetap. Pembatalan gagal tanpa efek bila scope/permission/sesi/versi/reason tidak sah, reservasi sudah dipakai, ada dependency yang belum dapat dibalik, atau rekonsiliasi tidak cocok. Histori approval/application/transfer tetap.

Keputusan ini melengkapi L025-RSV-01 (timing ON_CONFIRM) dan tidak mengubah K-PRC-02, SB/ATT atau keputusan intent. Tidak memberi izin push/merge/deploy/UAT/grant usaha, jaringan/hosting/domain/tunnel, instalasi atau pembersihan arsip. Progres tetap mengikuti acceptance asli.
