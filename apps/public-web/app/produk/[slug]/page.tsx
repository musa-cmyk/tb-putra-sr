import Link from '../../public-link';
import { catalog, type PublicProduct } from '../../catalog-api';
import { PublicFrame, Inquiry, ProductVisual } from '../../catalog-components';
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params,
    { data: p } = await catalog<PublicProduct>(`products/${encodeURIComponent(slug)}`);
  return {
    title: p.seo.title ?? p.name,
    description: p.seo.description ?? p.description ?? undefined,
    alternates: { canonical: p.canonical_url },
  };
}
export default async function Detail({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params,
    { data: product } = await catalog<PublicProduct>(`products/${encodeURIComponent(slug)}`);
  return (
    <PublicFrame>
      <nav className="breadcrumb" aria-label="Jejak navigasi">
        <Link href="/produk">Produk</Link> / {product.name}
      </nav>
      <div className="detail">
        <ProductVisual product={product} large />
        <section>
          <p className="eyebrow">{product.category.name}</p>
          <h1>{product.name}</h1>
          {product.brand && (
            <p>
              Merek <strong>{product.brand.name}</strong>
            </p>
          )}
          {product.description && <p>{product.description}</p>}
          {product.price.mode === 'CONTACT_FOR_PRICE' && (
            <p>
              <strong>Hubungi toko untuk harga</strong>
            </p>
          )}
          <p>Konfirmasi ketersediaan ke toko</p>
          <h2>Varian dan satuan</h2>
          <ul>
            {product.variants.map((variant) => (
              <li key={variant.label}>
                {variant.label} — {variant.unit}
              </li>
            ))}
          </ul>
          <Inquiry url={product.inquiry_url} />
        </section>
      </div>
    </PublicFrame>
  );
}
