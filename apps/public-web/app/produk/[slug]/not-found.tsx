import Link from 'next/link';

/** A product that is unknown or no longer shown. Carries no store data: the site may be closed. */
export default function ProductNotFound() {
  return (
    <main className="notice">
      <h1>Halaman tidak ditemukan</h1>
      <p>Barang ini tidak ada di katalog atau sudah tidak ditampilkan.</p>
      <Link href="/produk" className="button">
        Lihat barang lain
      </Link>
    </main>
  );
}
