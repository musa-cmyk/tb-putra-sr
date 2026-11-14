# Keputusan owner — allowance gabungan per baris

Status: **ACTIVE — OWNER APPROVED**, 15 Oktober 2026. Additive terhadap K-PRC-02 dan lima pilihan SB-01..05. Tidak menulis ulang keputusan atau bukti sebelumnya.

Sumber: percakapan induk `01a120d9-c36a-7346-890f-47d074c9f0f1`. Pertanyaan `Sentinel_0ac4138682248191a819aca2ae07f135` menjelaskan bahwa penurunan harga dan diskon tambahan memakai satu batas rupiah. Jawaban Bos: `Sentinel_7b692400128081918e414b7154205daa`, **15 Oktober 2026 13:31 WIB**, “Oke paham setuju”; ditegaskan oleh `Sentinel_60765b0515a481918f16d07c835e6e51`, **13:32 WIB**, “Aku setuju gabungan”. Executor menerima instruksi eksplisit untuk melanjutkan provider, proposal F0-B dan penerapan lokal secara bertahap.

**SB-06:** penurunan harga manual untuk seluruh kuantitas baris, diskon baris tambahan, dan alokasi diskon invoice memakai **satu allowance nominal rupiah per baris**. Komponen tidak mendapat dua allowance terpisah. Batas efektif tetap yang paling kecil dari konfigurasi company/branch/role/user yang berlaku; tanpa konfigurasi nol. Kenaikan harga tidak boleh mengimbangi/mengurangi penggunaan allowance potongan.

Minimum tetap diperiksa setelah diskon baris dan alokasi invoice proporsional SB-05; allowance tidak menggantikan checker independen bawah minimum. Versi order, alasan/lampiran sah, otoritas/scope/DENY terkini dan riwayat immutable tetap wajib. Tidak ada angka limit usaha atau grant aktual yang dipilih oleh keputusan ini. Angka pada contoh pertanyaan hanya ilustrasi, bukan konfigurasi.

Pembangunan dan pengujian memakai target sintetis terpisah, kampanye berat berurutan, bukti valid dipakai kembali, seluruh WIP/checkpoint dipertahankan. Tidak ada perubahan usaha/UAT, push tambahan, merge, deploy, perluasan akses permanen, hosting/domain/tunnel atau aktivasi relay. Progres hanya berubah setelah seluruh syarat paket diterima.

Engineering awal menambahkan konfigurasi draft yang hanya aktif melalui adapter F0-B existing dengan checker independen. Migration hanya DDL/catalog tanpa data/nominal/grant usaha. Semua nilai/role/grant yang diperlukan pengujian positif dibuat secara eksplisit sebagai fixture pada database disposable milik run, bukan seed aplikasi atau assignment aktual. Runtime default tetap unavailable di luar target sintetis terverifikasi.
