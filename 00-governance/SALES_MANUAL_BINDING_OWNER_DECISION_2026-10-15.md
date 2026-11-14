# Keputusan owner — lima pilihan binding Sales

Status: **ACTIVE — OWNER APPROVED**, 15 Oktober 2026. Melengkapi K-PRC-02; tidak mengganti riwayat keputusan 11 Oktober atau bukti yang sudah ada.

Sumber otorisasi: percakapan induk `01a120d9-c36a-7346-890f-47d074c9f0f1`. Usulan pada pesan `Sentinel_0950057ef0548191b0e9cdd76f90618d`; jawaban Bos pada `Sentinel_73ef594245888191b61e089c0c0c3a1a`, **15 Oktober 2026 09:56 WIB**, berbunyi **“Oke, saya setuju.”** Transkrip diteruskan secara eksplisit kepada executor untuk implementasi lokal bertahap.

## Isi yang disetujui

1. **SB-01 — versi order:** jika order diedit, pengajuan perubahan harga sebelumnya harus diperiksa ulang; memakai versi order yang sudah ada. UUID baris tetap mengidentifikasi baris; tidak diam-diam menciptakan versi line baru.
2. **SB-02 — pemisahan hak:** pisahkan hak mengubah harga, mengatur batas potongan, dan menyetujui harga di bawah minimum. Persetujuan ini **tidak memberikan hak otomatis kepada siapa pun**. Kode teknis yang kompatibel dapat dirumuskan; role/user usaha tidak di-seed atau ditunjuk oleh keputusan ini.
3. **SB-03 — limit nominal per baris:** batas potongan berupa nominal rupiah per baris barang. Jika beberapa batas berlaku, gunakan yang paling kecil. Tanpa pengaturan, batasnya nol. Tidak menetapkan angka limit nyata atau memilih default positif.
4. **SB-04 — alasan/lampiran:** alasan perubahan harga dan lampiran yang diwajibkan disimpan bersama pengajuan. Lampiran harus milik perusahaan yang sama dan sudah lolos pemeriksaan. Ini tidak menyetujui instalasi scanner, pipeline malware baru, perluasan akses file atau pengabaian syarat lampiran.
5. **SB-05 — diskon nota/payload:** diskon seluruh nota dibagi proporsional. Sisa pembulatannya diberikan ke baris dengan pecahan terbesar; jika sama, mengikuti nomor baris. Persetujuan menyimpan rincian harga dan diskon yang diperiksa. Urutan BR-03.05 tetap: diskon baris sebelum alokasi diskon invoice.

Aturan K-PRC-02 tetap berlaku: scope dan sesi/izin/DENY terbaru, konfigurasi efektif, alasan wajib, minimum setelah diskon, checker independen di bawah minimum selain otoritas biasa, reevaluasi perubahan material, serta snapshot dan riwayat immutable. Tidak ada pengecualian untuk SYSTEM_ADMIN.

## Batas pelaksanaan

Pembangunan/pengujian lokal bertahap diizinkan, memakai target sintetis terpisah dan bukti valid yang dapat digunakan kembali. Kelima pilihan di atas tidak dimintakan persetujuan ulang. Detail teknis kompatibel dapat dikerjakan; detail konsekuensial yang benar-benar di luar kelima pilihan harus dikonsultasikan saat diperlukan, tanpa menghalangi pekerjaan independen.

Tidak memberi izin mengubah data/akun/grant usaha atau UAT, push tambahan, merge, deploy, hosting/domain, tunnel, perubahan firewall, token atau perluasan akses permanen. Semua WIP dan bukti sebelumnya dipertahankan. Pengujian berat dilakukan bergantian. Persentase hanya diubah setelah paket memenuhi seluruh syarat penerimaannya.

Bagian pertama memakai versi order nyata, kalkulasi exact dan alokasi diskon internal. Hasil kalkulasi/fingerprint tidak merupakan izin harga final. Provider, command, approval, file dan UI masing-masing memerlukan implementasi serta bukti sebelum dapat dipakai. Kasus yang belum tersedia harus ditolak; jumlah nol tidak boleh menggantikan komponen yang belum diketahui.

## Pemetaan teknis implementasi awal

Pemetaan berikut merupakan detail engineering kompatibel, bukan tambahan persetujuan role/user/angka konfigurasi:

- Override: `sales.price.override`; pengelolaan limit: `pricing.manual_limit.manage`; checker bawah minimum: `sales.price.below_minimum.approve`. Migration additive `000036` hanya memasukkan tiga baris catalog permission sensitif, tanpa grant. Pemeriksaan operasi POS menggunakan authorizer sesi/konteks/scope existing. Ini prasyarat, bukan approval final atau command konfigurasi.
- Applicability alasan memakai module khusus `sales.price`. Tidak membuat reason usaha default. Snapshot menyimpan reason ID/version/code/flags dan catatan, terikat UUID baris serta versi order.
- Lampiran diperiksa sebagai milik company dan parent `sales_order` yang sama; referensi/hash/version-nya ikut snapshot baris. Hak `attachment.read` serta verifier policy/bytes/MIME/hash/scan existing tetap wajib. Provider default unavailable; tidak memasang scanner atau membuka download.
- Kalkulasi alokasi memakai nilai setelah diskon baris, pecahan terbesar, lalu nomor baris untuk seri; aritmetika BigInt dengan uang/qty canonical. Tidak mengubah pajak/rounding writer LOCAL024 atau membuka diskon pada writer profil lama.

Satu detail konfigurasi lanjutan sedang dikonsultasikan terpisah: apakah satu batas nominal mencakup gabungan penurunan harga + diskon baris + alokasi diskon nota, atau batas penurunan harga dan diskon terpisah. Persetujuan SB-03 tetap berlaku; keputusan tentang penggabungan belum diasumsikan. Seam normalized lama K-PRC-02 tidak dijadikan format policy usaha. Kalkulasi dan pemisahan izin yang independen tetap dilanjutkan.
