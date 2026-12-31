import Link from './public-link';
import type { ReactNode } from 'react';
import { maker } from './maker';
import SiteNav from './site-nav';
import {
  catalog,
  statusLabel,
  type PublicBranch,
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
            {/* Approved original logo; only the empty margin around the mark is left out. */}
            <img src="/brand/logo-putra-sr-kecil.png" alt="" width="62" height="56" />
            {site.name}
          </Link>
          <SiteNav items={site.navigation} />
          {site.contact.inquiry_url ? (
            <a
              className="button header-chat"
              href={site.contact.inquiry_url}
              target="_blank"
              rel="noopener noreferrer"
            >
              Chat toko<span className="sr-only"> (membuka WhatsApp)</span>
            </a>
          ) : null}
        </div>
      </header>
      <main id="konten" className="container" tabIndex={-1}>
        {children}
      </main>
      <footer>
        <div className="container footer-inner">
          <div>
            <strong>{site.name}</strong>
            {site.tagline && <p>{site.tagline}</p>}
            <p>{statusLabel[site.opening_status]}</p>
          </div>
          <ul>
            {site.navigation.map((item) => (
              <li key={item.href}>
                <Link href={item.href as '/'}>{item.label}</Link>
              </li>
            ))}
          </ul>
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
/** Row of houses in the hero: photos of three kinds of shown goods, or the logo while there are none. */
export function HeroHouses({ products }: { products: PublicProduct[] }) {
  const kinds = new Map<string, string>();
  for (const product of products) {
    const src = photoPath(product);
    if (src && !kinds.has(product.category.code)) kinds.set(product.category.code, src);
  }
  const photos = [...kinds.values()].slice(0, 3);
  return (
    <div className={photos.length === 3 ? 'houses' : 'houses single'} aria-hidden="true">
      {photos.length === 3 ? (
        photos.map((src) => <img src={src} alt="" width="320" height="320" key={src} />)
      ) : (
        <img
          className="logo"
          src="/brand/logo-putra-sr-kecil.png"
          alt=""
          width="247"
          height="224"
        />
      )}
    </div>
  );
}
/** Product photo, or the brand name / TB Putra SR logo when the product has none (IMG-01). */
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
        width="640"
        height="640"
        loading={large ? 'eager' : 'lazy'}
        decoding="async"
      />
    </div>
  ) : (
    <div className="product-visual placeholder" aria-hidden="true">
      {product.brand?.name ? (
        <strong className="brand-name">{product.brand.name}</strong>
      ) : (
        <img src="/brand/logo-putra-sr-kecil.png" alt="" width="66" height="60" />
      )}
      <span>Foto belum tersedia</span>
    </div>
  );
}
export function ProductCard({
  product,
  heading: Heading = 'h2',
}: {
  product: PublicProduct;
  heading?: 'h2' | 'h3';
}) {
  return (
    <article className="product-card">
      <ProductVisual product={product} />
      <Heading>
        <Link href={`/produk/${product.slug}`}>{product.name}</Link>
      </Heading>
      <p>{[product.category.name, product.brand?.name].filter(Boolean).join(', ')}</p>
    </article>
  );
}
/** PUB-FR-004 / PUB-BRAND-01: kinds of goods the store shows, each with its brands. */
export function GoodsIndex({
  categories,
  brands,
}: {
  categories: Array<{ code: string; name: string }>;
  brands: PublicBrand[];
}) {
  if (!categories.length) return null;
  return (
    <section aria-labelledby="jenis-title">
      <h2 id="jenis-title">Jenis barang dan merek</h2>
      <ul className="goods-index">
        {categories.map(({ code, name }) => (
          <li key={code}>
            <h3>
              <Link href={`/produk?${new URLSearchParams({ category: code })}`}>{name}</Link>
            </h3>
            <div>
              {brands
                .filter((brand) => brand.categories.some((category) => category.code === code))
                .map((brand) => (
                  <Link
                    key={brand.code}
                    href={`/produk?${new URLSearchParams({ category: code, brand: brand.code })}`}
                  >
                    {brand.name}
                    <span className="sr-only"> untuk {name}</span>
                  </Link>
                ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
export function branchAddress(branch: PublicBranch) {
  const { line1, line2, city, province, postal_code } = branch.address;
  return [line1, line2, city, [province, postal_code].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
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
