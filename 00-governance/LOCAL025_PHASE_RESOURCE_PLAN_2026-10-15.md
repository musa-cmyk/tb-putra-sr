# LOCAL025 - penghitungan sumber daya per fase

Catatan teknis berdasarkan instruksi parent 15 Oktober 2026 setelah checkpoint bagian 5; tidak mengubah batas scanner, disk atau konfigurasi usaha.

Checkpoint awal menolak startup PostgreSQL pada Available 4,70 GiB karena runner memakai estimasi dingin 4 GiB tambahan ditambah cadangan 1 GiB. Itu bukan batas universal 6 GiB. Native 14/14 sudah lulus dan tidak diulang.

Docker Desktop tetap berjalan setelah container tes berhenti. VM/daemon yang sudah aktif sudah mengurangi Available saat pengukuran. Menghitung kebutuhan startup VM dingin sekali lagi akan menghitung beban yang sama dua kali. Launcher bagian 5 kini memeriksa engine secara read-only sebelum mengukur kapasitas; respons engine sukses membuat estimasi tambahan menjadi 2 GiB: PostgreSQL baru dibatasi 768 MiB, worker Vitest/API 512 MiB, margin startup 768 MiB. Cadangan bebas tetap 1 GiB. Bila engine belum siap, estimasi lama 4+1 GiB tetap berlaku. Perubahan hanya overlay launcher baru; runner dasar dan scanner tetap.

Run native 20261015175318382_754556 menunjukkan Available turun dari 5.382.230.016 menjadi 4.738.973.696 byte ketika PG siap (sekitar 0,60 GiB). Sampel native aktif kemudian 4.881.301.504 dan 4.939.448.320 byte. Sampel ini mendukung estimasi tambahan 2 GiB yang tetap memberi margin; bukan klaim pengukuran peak kontinu. Launcher terus mengukur saat worker aktif dan berhenti bila cadangan 1 GiB atau Committed di bawah 90% tidak dapat dipertahankan.

Fase sesudah PG siap menambahkan estimasi worker/API 1 GiB plus cadangan 1 GiB. Browser mengukur lagi sesudah API/PG aktif: tambahan Next 2 GiB plus cadangan 1 GiB, lalu setelah Next aktif tambahan Chromium 1 GiB plus cadangan 1 GiB. Stack yang sudah aktif tidak dijumlahkan ulang. Recovery worker tambahan 1 GiB plus cadangan 1 GiB. Satu kampanye berat pada satu waktu.

Pengukuran 18:29:23 UTC: Available 7.487.004.672 byte, Committed 11.075.502.080 / 33.740.480.512 byte (sekitar 32,8%); engine merespons dan tidak ada container kampanye aktif. C free 26.106.920.960 byte, D free 13.054.668.800 byte. Budget pertumbuhan kumulatif D 7 GiB dengan baseline tetap dan free D minimal 10 GiB; C 5 GiB dengan koreksi pemulihan pengguna yang sudah dicatat dan free C minimal 12 GiB.

Tidak menghentikan proses pengguna/Windows, menghapus volume/bukti, mengubah batas scanner, membuka jaringan atau menerapkan migrasi pada UAT. Checkpoint parsial sebelumnya disimpan di `.local/local025-part5-partial-20261015T1806/`; laporan akhir harus memisahkan bukti yang benar-benar berjalan dari tes yang hanya disiapkan.
