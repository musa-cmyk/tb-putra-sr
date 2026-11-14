import Link from './public-link';
import type { ReactNode } from 'react';
import { catalog, statusLabel, type PublicProduct, type PublicSite } from './catalog-api';

export async function PublicFrame({ children }: { children: ReactNode }) {
  const { data: site } = await catalog<PublicSite>('site');
  return (
    <>
      <a className="skip-link" href="#konten">
        Langsung ke konten
      </a>
      <header className="site-header">
        <div className="container header-inner">
          <Link href="/" className="brand">
            {/* Approved original logo; preserve its proportions and full image. */}
            <img src="/brand/logo-putra-sr.png" alt="" width="64" height="80" />
            {site.name}
          </Link>
          <nav aria-label="Navigasi utama">
            {site.navigation.map((item) => (
              <Link href={item.href as '/'} key={item.href}>
                {item.label}
              </Link>
            ))}
          </nav>
          <p className="store-status">{statusLabel[site.opening_status]}</p>
        </div>
      </header>
      <main id="konten" className="container" tabIndex={-1}>
        {children}
      </main>
      <footer>
        <div className="container">
          <strong>{site.name}</strong>
          <p>{site.tagline}</p>
          <Link href="/kontak">Hubungi kami</Link>
        </div>
      </footer>
    </>
  );
}
export function ProductCard({ product }: { product: PublicProduct }) {
  return (
    <article className="product-card">
      <div className="product-visual" aria-hidden="true">
        <span>Informasi produk</span>
      </div>
      <div className="card-body">
        <p className="eyebrow">{product.category.name}</p>
        <h2>
          <Link href={`/produk/${product.slug}`}>{product.name}</Link>
        </h2>
        {product.brand && <p>{product.brand.name}</p>}
        <p>
          {product.price.mode === 'CONTACT_FOR_PRICE'
            ? 'Hubungi toko untuk harga'
            : 'Informasi produk tersedia'}
        </p>
        <p className="availability">Konfirmasi ketersediaan ke toko</p>
        <Link className="text-link" href={`/produk/${product.slug}`}>
          Lihat produk<span className="sr-only"> {product.name}</span>{' '}
          <span aria-hidden="true">→</span>
        </Link>
      </div>
    </article>
  );
}
export function Inquiry({
  url,
  label = 'Tanyakan melalui WhatsApp',
}: {
  url: string | null;
  label?: string;
}) {
  return url ? (
    <a className="button" href={url} target="_blank" rel="noopener noreferrer">
      {label}
      <span className="sr-only"> (membuka WhatsApp)</span>
    </a>
  ) : (
    <p>Silakan gunakan kontak toko yang tersedia.</p>
  );
}
