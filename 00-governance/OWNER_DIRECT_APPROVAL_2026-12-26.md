# OWNER-DIRECT-01 — Perubahan oleh Pemilik langsung berlaku, 2026-12-26

Status: ACTIVE. Dasar: keputusan Owner 26 Des 2026. Owner menilai janggal bila ajuannya harus
disetujui Pemeriksa, lalu memilih **pilihan A**: "Perubahan oleh Owner langsung berlaku, wajib isi
alasan, dan tercatat di Audit. Ajuan karyawan tetap diperiksa."

## Aturan yang berubah

Amandemen ini mendahului bagian berikut, **hanya untuk pengajuan yang dibuat Pemilik sendiri**:

- BR-02.04 dan BR-13.05 (maker-checker untuk perubahan penting);
- SIP-05b (`SALES_RUNTIME_ACTIVATION_OWNER_DECISION_2026-11-14.md`) dan SETUP-03
  (`STORE_SETUP_OWNER_DECISION_2026-11-19.md`): "tetap melarang menyetujui pengajuan sendiri";
- F0-B Approval Execution Addendum, bagian 8: larangan `requested_by = actor_id`;
- RFD-01 (`RETURN_REFUND_TRANSFER_RFD_01_2026-12-04.md`): pencatat transfer balik bukan pengaju.

Untuk semua orang lain aturan lama **tidak berubah**: pembuat tidak boleh menyetujui ajuannya
sendiri, walaupun ia memegang peran Pemeriksa.

## Cara kerja

1. Pemilik menyimpan perubahan seperti biasa. Sistem tetap membuat satu pengajuan persetujuan.
2. Layar langsung bertanya "Berlakukan sekarang?" dan meminta **alasan** (wajib). Setelah diisi,
   perubahan berlaku saat itu juga. Bila memilih "Nanti saja", pengajuan menunggu di Persetujuan:
   Pemilik bisa memberlakukannya kemudian, atau Pemeriksa yang memutus.
   Pengecualian: harga hasil impor disetujui sekaligus dengan tombol "Setujui semua harga" di layar
   Impor, dengan alasan tetap "Harga dari impor data lama".
3. Riwayat persetujuan menulis "Diberlakukan langsung oleh Pemilik" beserta alasannya. Audit
   `approval.action.approved` memuat `owner_direct: true` dan `reason`.

## Siapa yang disebut Pemilik

Pemegang izin baru `approval.owner.direct` (sensitif). Izin ini **hanya** untuk peran Pemilik:
`BUSINESS_OWNER` (memegang semua izin katalog) dan, di demo, `DEMO_PEMILIK`. Jangan diberikan ke
karyawan. DENY tetap menang. Pemilik juga harus memegang peran penyetuju pada aturan persetujuan
yang berlaku (keputusan 5 Des no. 4: Pemilik juga memegang peran Pemeriksa).

## Yang tetap dijaga

- Hanya APPROVE. Menolak atau membatalkan ajuan sendiri lewat jalur ini tidak ada.
- Aturan persetujuan tetap `allow_self_approval=false`; pengecualian melekat pada izin, bukan pada
  aturan, jadi tidak bisa dinyalakan lewat isi permintaan.
- Batas jumlah penyetuju tetap dihitung: bila aturan meminta dua orang, Pemilik adalah satu.
- Semua pemeriksaan lain tetap berjalan: versi data, status, stok, cabang, kedaluwarsa.

## Database (migration 000113)

- Izin katalog `approval.owner.direct`, tanpa pemberian otomatis di migration.
- `approval_actions.owner_direct`: hanya untuk APPROVE dengan alasan terisi; pemicu menolak penanda
  ini bila pelakunya bukan pengaju atau tidak memegang izin.
- Sembilan penjaga lama (harga, batas potongan, aturan reservasi, aktivasi penjualan, harga manual,
  tutup kas, penjualan di bawah minimum, pengecualian kredit, retur) menerima keputusan bertanda
  itu. Impor dan transfer balik memakai pemicu dengan aturan yang sama, menggantikan CHECK lama.

## Risiko yang diterima Owner

Tidak ada orang kedua yang menangkap salah ketik Pemilik sebelum berlaku, dan akun Pemilik yang
dipakai orang lain bisa mengubah harga atau batas kredit tanpa ditahan. Kata sandi akun Pemilik
harus dijaga; semua perubahan tetap terlihat di Audit.
