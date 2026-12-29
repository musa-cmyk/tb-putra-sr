import Link from './public-link';
import type { ReactNode } from 'react';
import { maker } from './maker';
import {
  catalog,
  statusLabel,
  type PublicBrand,
  type PublicProduct,
  type PublicSite,
} from './catalog-api';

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
          {/* MAKER-01: who built the system. */}
          <p className="maker-credit">
            Sistem dibuat oleh{' '}
            <a href={maker.github} target="_blank" rel="noopener noreferrer">
              {maker.name}
            </a>
            {maker.website ? (
              <>
                {', '}
                <a href={maker.website} target="_blank" rel="noopener noreferrer">
                  Ruang Digital
                </a>
              </>
            ) : null}
          </p>
        </div>
      </footer>
    </>
  );
}
/** IMG-01: same-host path of the product photo (the API gives an absolute canonical URL). */
function photoPath(product: PublicProduct) {
  if (!product.image_url) return null;
  try {
    const url = new URL(product.image_url);
    return url.pathname.startsWith(`/produk/${product.slug}/foto`)
      ? url.pathname + url.search
      : null;
  } catch {
    return null;
  }
}
/** Product photo, or the TB Putra SR logo placeholder when the product has none (IMG-01). */
export function ProductVisual({
  product,
  large = false,
}: {
  product: PublicProduct;
  large?: boolean;
}) {
  const src = photoPath(product);
  return src ? (
    <div className="product-visual has-photo">
      <img
        src={src}
        alt={`Foto ${product.name}`}
        width={large ? 640 : 320}
        height={large ? 480 : 240}
        loading={large ? 'eager' : 'lazy'}
        decoding="async"
      />
    </div>
  ) : (
    <div className="product-visual placeholder" aria-hidden="true">
      {product.brand?.name ? (
        <strong className="brand-name">{product.brand.name}</strong>
      ) : (
        <img src="/brand/logo-putra-sr.png" alt="" width="48" height="60" />
      )}
      <span>Foto belum tersedia</span>
    </div>
  );
}
export function ProductCard({ product }: { product: PublicProduct }) {
  return (
    <article className="product-card">
      <ProductVisual product={product} />
      <div className="card-body">
        <p className="eyebrow">
          {[product.category.name, product.brand?.name].filter(Boolean).join(', ')}
        </p>
        <h2>
          <Link href={`/produk/${product.slug}`}>{product.name}</Link>
        </h2>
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
/** PUB-BRAND-01: the brands the store shows, grouped by kind of goods. */
export function BrandList({ brands }: { brands: PublicBrand[] }) {
  const groups = new Map<string, { code: string; name: string; brands: PublicBrand[] }>();
  for (const brand of brands)
    for (const category of brand.categories) {
      const group = groups.get(category.code) ?? { ...category, brands: [] };
      group.brands.push(brand);
      groups.set(category.code, group);
    }
  if (!groups.size) return null;
  return (
    <section aria-labelledby="merek-title">
      <div className="section-intro">
        <h2 id="merek-title">Merek yang tersedia</h2>
      </div>
      <dl className="brand-list">
        {[...groups.values()]
          .sort((a, b) => a.name.localeCompare(b.name, 'id'))
          .map((group) => (
            <div key={group.code}>
              <dt>{group.name}</dt>
              <dd>
                {group.brands.map((brand) => (
                  <Link
                    key={brand.code}
                    href={`/produk?${new URLSearchParams({ category: group.code, brand: brand.code })}`}
                  >
                    {brand.name}
                  </Link>
                ))}
              </dd>
            </div>
          ))}
      </dl>
    </section>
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
