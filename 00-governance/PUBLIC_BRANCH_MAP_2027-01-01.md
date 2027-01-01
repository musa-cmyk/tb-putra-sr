# PUB-MAP-01 — Peta dan alamat toko di katalog publik, 2027-01-01

Status: **DRAFT — menunggu persetujuan Owner.** Dasar: permintaan Owner 1 Januari 2027 ("untuk
alamatnya ditampilkan gambar mapnya dan alamatnya"). Melengkapi PUB-FR-008, PUB-API-005 dan
PUB-ADM-011..014. Tidak ada perubahan database, izin, harga, atau aturan stok.

## Yang dilihat pengunjung

- Halaman Lokasi menampilkan alamat lengkap tiap cabang dan gambar petanya, dengan tanda merah di
  titik toko. Mengetuk peta membuka tautan Maps cabang itu.
- Bila gambar peta gagal dimuat, alamat, tanda toko, dan tombol **Buka di Maps** tetap ada.
- Cabang tanpa titik lokasi tetap tampil dengan alamat dan tombol, tanpa gambar.

## Yang diisi Pemilik (Publikasi cabang)

- **Alamat** kini bisa diisi dan diubah di halaman ini (PUBLIC_WEB_ADDENDUM bagian 10). Sebelumnya
  alamat hanya bisa dibuat sekali, sehingga Toko Pusat di demo tertahan di "Alamat demo". Alamat yang
  sama dipakai struk (`branches.address_json`); bagian lain di dalamnya tidak berubah.
- **Tautan Maps** menentukan titik peta. Titik dibaca dari isi tautan, tanpa permintaan ke Google.
  Tautan pendek `maps.app.goo.gl` tidak memuat titik; pratinjau memberitahukannya.

## Kontrak (hanya menambah, NEXT-02)

- `BranchPublicationCandidate.address` opsional; tidak dikirim berarti alamat tidak berubah.
- `map_point` (`latitude`, `longitude`, atau null) di PUB-API-005 dan pratinjau cabang.
- `address.line2` kini memuat desa dan kecamatan, yang sebelumnya hilang dari katalog.
- Bootstrap operasional tidak lagi menolak start ulang ketika alamat cabang sudah diubah Pemilik.

## Kenapa OpenStreetMap

Gambarnya berupa beberapa ubin kecil yang dimuat saat pengunjung mendekati peta, tanpa kunci, biaya,
skrip, atau iframe. Syaratnya dipenuhi: sumber peta selalu tertulis di peta, alamat ubin resmi,
`Referer` terkirim (`strict-origin-when-cross-origin`), dan cache peramban dipakai. Layanan ini tanpa
jaminan ketersediaan; bila suatu saat tidak cukup, hanya alamat ubin di `branch-map.tsx` yang diganti.
