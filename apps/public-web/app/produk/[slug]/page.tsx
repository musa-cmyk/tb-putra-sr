import Link from '../../public-link';
import { catalog, type PublicProduct, type PublicSite } from '../../catalog-api';
import { PublicFrame, Inquiry, ProductCard, ProductVisual } from '../../catalog-components';
import { pageMetadata } from '../../page-metadata';
const load = (slug: string) => catalog<PublicProduct>(`products/${encodeURIComponent(slug)}`);
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params,
    [{ data: p }, { data: site }] = await Promise.all([load(slug), catalog<PublicSite>('site')]);
  return pageMetadata(site, {
    title: p.seo.title ?? p.name,
    description:
      p.seo.description ??
      p.description ??
      `${p.name} di ${site.name}. Hubungi toko untuk harga dan ketersediaan.`,
    url: p.canonical_url,
    image: p.image_url,
  });
}
/** Other goods of the same kind. A failure here must not take the product page down. */
async function related(product: PublicProduct) {
  const query = new URLSearchParams({ category: product.category.code, page_size: '5' });
  try {
    const { data } = await catalog<PublicProduct[]>(`products?${query}`);
    return data.filter((other) => other.slug !== product.slug).slice(0, 4);
  } catch {
    return [];
  }
}
export default async function Detail({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params,
    { data: product } = await load(slug),
    others = await related(product),
    category = `/produk?${new URLSearchParams({ category: product.category.code })}`;
  return (
    <PublicFrame>
      <nav className="breadcrumb" aria-label="Jejak navigasi">
        <Link href="/produk">Produk</Link> / <Link href={category}>{product.category.name}</Link>
      </nav>
      <div className="detail">
        <ProductVisual product={product} large />
        <section>
          <h1>{product.name}</h1>
          {product.description && <p className="lead">{product.description}</p>}
          {product.brand && (
            <p>
              Merek <strong>{product.brand.name}</strong>
            </p>
          )}
          <h2>Varian dan satuan</h2>
          <dl className="facts">
            {product.variants.map((variant) => (
              <div key={variant.label}>
                <dt>{variant.label}</dt>
                <dd>Dijual per {variant.unit}</dd>
              </div>
            ))}
          </dl>
          <div className="ask">
            <p>
              {product.price.mode === 'CONTACT_FOR_PRICE'
                ? 'Hubungi toko untuk harga dan ketersediaan.'
                : 'Konfirmasi ketersediaan ke toko.'}
            </p>
            <Inquiry url={product.inquiry_url} />
          </div>
        </section>
      </div>
      {others.length > 0 && (
        <section aria-labelledby="lain-title">
          <div className="section-intro">
            <h2 id="lain-title">Barang lain di {product.category.name}</h2>
            <Link href={category}>Lihat semua</Link>
          </div>
          <div className="product-grid">
            {others.map((other) => (
              <ProductCard key={other.slug} product={other} heading="h3" />
            ))}
          </div>
        </section>
      )}
    </PublicFrame>
  );
}
