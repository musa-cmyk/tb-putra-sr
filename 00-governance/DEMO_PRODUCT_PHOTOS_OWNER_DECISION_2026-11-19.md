# Keputusan Owner — Foto Produk Demo (DEMO-PHOTO-1) dan Batas Sesi (SES-01), 2026-11-19

Status: ACTIVE. Berlaku untuk demo online (laptop Owner) saja. Production tidak pernah menjalankan
seed demo (AGENTS.md: "Production must start clean and must never run demo seeds").

## Keputusan

| ID | Pertanyaan | Jawaban Owner |
| --- | --- | --- |
| DEMO-PHOTO-1a | Dari mana foto produk demo? | Gambar buatan AI di Canva ("kamu bisa gunakan canva jika tidak bisa menggunakan GPT"), satu barang per gambar, latar polos. Dibuat dengan akun Canva belajar.id milik Owner. |
| DEMO-PHOTO-1b | Bagaimana foto masuk ke demo? | Owner mengunduh dari Canva ke `Pictures` di laptop, diberi nama kode produk; Claude memasukkannya ke seed demo agar terpasang otomatis. |
| SES-01 | Satu akun maksimal 5 perangkat aktif; perangkat ke-6? | "ya, 1 akun max 5 device" — aturan sekarang dipertahankan (perangkat ke-6 ditolak dengan pesan bahasa sederhana). Tidak ada perubahan kode. |

## Batas

- Foto di `infra/demo/seed/photos/` adalah **contoh** buatan AI, bukan foto barang asli. Tulisan
  pada karung/kaleng (mis. "Portland Cement", "SNI") bukan merek yang dijual toko. Untuk jualan
  sungguhan, Admin/Gudang mengganti dengan foto asli lewat menu foto produk (IMG-01).
- Setiap file diperkecil ke 640x640 JPEG tanpa metadata (≤ 60 KB; batas server 512 KB).
- Seed memasang foto lewat API IMG-01 yang sama (`PUT /api/v1/master/products/{id}/image`, bytes,
  `If-Match`, `Idempotency-Key`); foto yang sudah sama (SHA-256) dilewati, jadi seed boleh diulang.
- Tidak ada perubahan database, izin, API, atau kontrak LOCKED.
