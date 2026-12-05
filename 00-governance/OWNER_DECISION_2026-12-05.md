# Keputusan Owner 2026-12-05

Jawaban Owner atas pertanyaan laporan pagi 5 Desember 2026 (dicatat apa adanya, dengan cara
penerapannya).

| No | Pertanyaan | Jawaban Owner | Penerapan |
|---|---|---|---|
| 1 | Batas selisih tagihan pemasok (BR-08.12) | "cukup harus disetujui pemeriksa" | Setiap selisih tagihan vs PO/penerimaan disetujui Pemeriksa (toleransi Rp 0), seperti AP-01 (no. 26). |
| 2 | Bayar pemasok dan retur pembelian tanpa Pemeriksa? | "ya retur dengan persetujuan pemeriksa" | **Retur pembelian** wajib disetujui Pemeriksa sebelum dikirim (AP-03, no. 28). **Pembayaran pemasok** tetap tanpa persetujuan (AP-02, no. 27). |
| 3 | Desain deposit pelanggan | Minta rekomendasi | Rekomendasi dikirim ke Owner; menunggu jawaban sebelum dibangun. |
| 4 | Owner juga boleh menyetujui yang biasa disetujui Pemeriksa | "setuju" | Tanpa ubah kode F0-B (satu peran penyetuju per langkah): akun Owner **diberi peran Pemeriksa juga**. Persetujuan diri sendiri tetap ditolak. Demo: admin memegang `DEMO_PEMILIK` dan `DEMO_PEMERIKSA`. Data asli: Pemilik memberi akunnya peran Pemeriksa lewat Admin → Pengguna. |
| 5 | Istilah "draft"/"posting" diganti "konsep"/"bukukan" | "setuju" | Dikerjakan sebagai perubahan tampilan tersendiri (teks layar saja; kode status di database dan API tetap). |
