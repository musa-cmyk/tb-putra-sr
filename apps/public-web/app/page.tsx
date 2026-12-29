import Link from './public-link';
import { catalog, type PublicBrand, type PublicProduct, type PublicSite } from './catalog-api';
import { BrandList, PublicFrame, ProductCard } from './catalog-components';

export async function generateMetadata() {
  const { data: site } = await catalog<PublicSite>('site');
  return {
    title: site.seo.title ?? site.name,
    description: site.seo.description ?? site.tagline ?? undefined,
    alternates: { canonical: site.canonical_url },
  };
}
export default async function Home() {
  const [{ data: site }, { data: products }, { data: brands }] = await Promise.all([
    catalog<PublicSite>('site'),
    catalog<PublicProduct[]>('products?page_size=6'),
    catalog<PublicBrand[]>('brands'),
  ]);
  return (
    <PublicFrame>
      <section className="hero">
        <p className="eyebrow">{site.tagline}</p>
        <h1>{site.hero.title ?? site.name}</h1>
        {site.hero.body && <p>{site.hero.body}</p>}
        <Link href="/produk" className="button">
          Lihat katalog produk
        </Link>
      </section>
      <section aria-labelledby="produk-title">
        <div className="section-intro">
          <h2 id="produk-title">Temukan produk di toko kami</h2>
          <Link href="/produk">Lihat semua produk</Link>
        </div>
        {products.length ? (
          <div className="product-grid">
            {products.map((product) => (
              <ProductCard key={product.slug} product={product} />
            ))}
          </div>
        ) : (
          <p className="empty-state">Belum ada produk yang ditampilkan. Silakan hubungi toko.</p>
        )}
      </section>
      <BrandList brands={brands} />
      <section className="section-intro">
        <div>
          <h2>Butuh informasi lebih lanjut?</h2>
          <p>Hubungi toko untuk harga dan ketersediaan produk.</p>
        </div>
        <Link href="/kontak" className="button">
          Hubungi toko
        </Link>
      </section>
    </PublicFrame>
  );
}
