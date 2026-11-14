# Keputusan owner LOCAL025 — reservasi delivery dan intent pelunasan

Status: **ACTIVE — OWNER APPROVED**, 15 Oktober 2026. Additive terbatas untuk dua ketentuan di bawah. Tidak memilih angka, expiry, tempo, limit, saldo, penyetuju atau grant usaha.

## Sumber persetujuan

Percakapan induk `01a120d9-c36a-7346-890f-47d074c9f0f1`, disampaikan kepada executor melalui delegasi yang memuat transkrip:

- Assistant **`Sentinel_f71745adfbb48191a6e36927b3e0fcd1`**, **15 Oktober 2026 14:45 UTC**: menyarankan demo menahan stok pesanan kirim ketika pesanan dikonfirmasi; lama pencadangan belum ditetapkan sehingga pengaturan wajib yang belum lengkap tetap menahan proses. Menyarankan pilihan tunai/kredit disimpan bersama pesanan dan diperiksa ulang bila berubah; tunai belum berarti menerima uang; kredit tetap tertutup sampai data pelanggan, piutang dan aturan lengkap. Tidak menentukan nominal atau tempo.
- User/Bos **`Sentinel_d914c9d8aa448191861d1faa4bf655f8`**, **15 Oktober 2026 14:47 UTC**: **“oke setuju”**, menjawab persetujuan kedua rekomendasi.

Parent menginstruksikan executor menyelesaikan tahapan recovery/lampiran/browser yang sedang aktif **secara berurutan terlebih dahulu**, kemudian mengimplementasikan keputusan ini sesuai PRD/dokumen. Tidak ada push/merge/deploy/UAT/grant usaha.

## L025-RSV-01 — reservasi delivery saat confirm

Untuk demo yang disetujui, stok pesanan delivery dicadangkan **saat order dikonfirmasi** (`ON_CONFIRM` sebagai pemetaan teknis kompatibel), supaya tidak dipakai pesanan lain setelah pesanan disepakati. Ini menyelesaikan konflik timing PRD-INV-004/BR-06.05 terhadap BR-04.05 untuk cakupan demo tersebut. Tidak mengubah timing issue pickup pada POST atau issue delivery pada dispatch.

Persetujuan tidak menetapkan durasi/expiry. Jika kontrak atau konfigurasi efektif mensyaratkan expiry/nilai lain yang belum lengkap, command terkait tetap menolak. Tidak memilih default usaha atau mengaktifkan `ON_POST` sebagai alternatif usaha dari persetujuan ini. Struktur reservasi Sales harus additive dan kompatibel dengan reservasi transfer existing; tidak memakai transfer palsu atau merusak histori transfer. Tidak melakukan perubahan pada database UAT yang dipertahankan.

## L025-CRD-01 — intent tunai/kredit tersimpan pada order

Pilihan cara pelunasan **tunai atau kredit** disimpan bersama order dan versi yang relevan, lalu diperiksa ulang bila berubah. Nama field/DTO dan migration kompatibel dapat dirumuskan dalam kontrak implementasi. Tidak menggunakan pilihan pada UI atau nilai dari klien sebagai bukti penerimaan uang.

Kredit belum boleh dibuka tanpa pelanggan/profil serta sumber piutang canonical dan aturan lengkap. Exposure tidak boleh dianggap nol hanya karena sumber belum tersedia; cache bukan pengganti ledger. Persetujuan tidak memilih limit, nominal override, tempo, grace overdue, saldo awal, pihak penyetuju, atau grant apa pun. Nilai/kebijakan wajib yang belum disetujui tetap gagal tertutup.

## Batas yang tetap berlaku

K-PRC-02, SB-01..06 dan ATT-SALES-DEMO-01 tetap berlaku dan tidak dimintakan ulang. Runtime lokal sintetis terverifikasi, izin/scope/sesi/DENY terbaru, command explicit, versi/idempotensi, locking, atomisitas, riwayat immutable, audit/outbox dan pengujian negatif tetap wajib. Tidak mengubah core F0-B. Progres tetap sesuai acceptance asli; keputusan ini bukan penerimaan seluruh LOCAL025 atau izin memberi kredit parsial/progres tambahan.

Tidak ada publikasi GitHub, merge, deploy, hosting/domain/tunnel, perubahan firewall/jaringan, instalasi tambahan, perluasan akses permanen, perubahan data/akun/grant usaha, perubahan UAT, penghapusan WIP/volume/bukti, atau aktivasi AI Factory relay yang diizinkan oleh keputusan ini.
