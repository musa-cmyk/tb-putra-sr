# Keputusan Owner — Kata Sandi Karyawan (DEMO-B1), 2026-11-18

Status: ACTIVE. Menambah (bukan mengganti) kontrak F0-A.

## Keputusan

| ID | Pertanyaan | Jawaban Owner |
| --- | --- | --- |
| PWD-01 | Bagaimana karyawan baru mendapat kata sandi pertama? | **Kata sandi sementara** diketik admin; karyawan **wajib menggantinya** saat masuk pertama. |
| PWD-02 | Bagaimana bila karyawan lupa kata sandi? | Fitur **lupa kata sandi dengan verifikasi email** (dikerjakan terpisah, memakai Gmail toko). |
| PWD-03 | Admin bisa melihat kata sandi karyawan? | **Tidak diterapkan.** ADR-0001 mewajibkan Argon2id (hash satu arah); kata sandi tidak dapat dibaca siapa pun. Pengganti: PWD-02, dan admin dapat mengatur kata sandi sementara baru. |

## Perilaku

- `POST /api/v1/users/{id}/temporary-password` (izin `admin.user.update`, wajib `If-Match` dan
  `Idempotency-Key`). Menyimpan hash Argon2id dan `users.password_change_required = true`,
  menaikkan versi, mengeluarkan semua sesi pengguna itu, dan mencatat audit/outbox
  `admin.user.temporary_password_set` tanpa kata sandi atau hash.
- Ditolak bila: untuk diri sendiri (409), pengguna nonaktif (409), versi basi (409), atau pengguna
  sasaran memegang izin yang **tidak** dimiliki admin (403) — mencegah admin terbatas mengambil
  alih akun pemilik/admin lain.
- `POST /api/v1/auth/login` dengan kata sandi sementara yang benar mengembalikan
  `403 PASSWORD_CHANGE_REQUIRED` tanpa membuat sesi. Kata sandi salah tetap `401` umum.
- `POST /api/v1/auth/password/change-required` (publik, sama seperti login: batas percobaan dan
  `401` umum) mengganti kata sandi sementara, menjadikan akun `ACTIVE`, mencatat
  `auth.password.changed`; klien lalu masuk memakai kata sandi baru.
- Syarat kata sandi baru: minimal 12 karakter, tanpa spasi di awal/akhir, tidak memuat username,
  minimal 4 karakter berbeda, dan tidak sama dengan kata sandi sementara.

## Lupa kata sandi lewat email (PWD-02)

- Pengirim: **Gmail toko** lewat SMTP dengan *App Password* (pilihan Owner 2026-11-18). Kredensial
  hanya di variabel lingkungan `MAIL_SMTP_*`; tanpa itu fitur menjawab `503` "belum diaktifkan".
- `POST /api/v1/auth/password/forgot` — jawaban selalu sama (`202`, masa berlaku kode) baik akun
  ada atau tidak; satu kunci idempotensi tidak mengirim email kedua; dibatasi per pengenal+sumber.
- Kode 6 digit, berlaku 15 menit (bisa diatur 5–60), sekali pakai, maksimal 5 percobaan lalu
  terkunci; yang disimpan hanya HMAC terikat pengguna (tabel `password_reset_requests`, migration
  `000073`). Permintaan baru menggantikan kode lama.
- `POST /api/v1/auth/password/reset` — kode salah/kedaluwarsa/terpakai/terkunci dan akun tidak
  dikenal semuanya `401 AUTH_RESET_INVALID`; sukses: kata sandi baru, akun `ACTIVE`, penanda kata
  sandi sementara dihapus, semua sesi dikeluarkan, audit `auth.password_reset.completed`.
- Email dikirim setelah jawaban diberikan sehingga lama respons tidak membocorkan akun; kegagalan
  kirim dicatat di audit `auth.password_reset.delivery_failed` tanpa kode.
- Admin bisa mengisi **Email untuk lupa kata sandi** di menu Akses.

## Skema

Migration `000072_user_password_change_required.sql` hanya menambah kolom
`password_change_required` (default `false`) dan `password_changed_at` pada `users`, plus syarat
bahwa penanda itu hanya boleh aktif bila hash ada. Pengguna lama tidak berubah perilakunya.

## Di luar lingkup

Kedaluwarsa otomatis kata sandi sementara, kebijakan rotasi kata sandi, dan ubah kata
sandi sendiri saat sudah masuk.
