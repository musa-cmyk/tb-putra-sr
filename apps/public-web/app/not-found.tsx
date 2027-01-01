import Link from 'next/link';

export default function NotFoundPage() {
  return (
    <main className="notice">
      <h1>Halaman tidak ditemukan</h1>
      <p>Situs yang diminta tidak tersedia. Periksa kembali alamatnya.</p>
      <Link href="/" className="button">
        Ke Beranda
      </Link>
    </main>
  );
}
