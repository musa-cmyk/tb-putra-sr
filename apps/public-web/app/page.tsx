import Form from 'next/form';
import Link from './public-link';
import {
  catalog,
  statusLabel,
  type PublicBranch,
  type PublicBrand,
  type PublicProduct,
  type PublicSite,
} from './catalog-api';
import {
  branchAddress,
  GoodsIndex,
  HeroHouses,
  Inquiry,
  ProductCard,
  PublicFrame,
} from './catalog-components';
import { pageMetadata } from './page-metadata';
import SearchSubmit from './search-submit';

export async function generateMetadata() {
  const { data: site } = await catalog<PublicSite>('site');
  return pageMetadata(site, {
    title: site.seo.title ?? site.name,
    description: site.seo.description ?? site.tagline,
    url: site.canonical_url,
  });
}
export default async function Home() {
  const [
    { data: site },
    { data: products },
    { data: categories },
    { data: brands },
    { data: branches },
  ] = await Promise.all([
    catalog<PublicSite>('site'),
    catalog<PublicProduct[]>('products?page_size=8'),
    catalog<Array<{ code: string; name: string }>>('categories'),
    catalog<PublicBrand[]>('brands'),
    catalog<PublicBranch[]>('branches'),
  ]);
  return (
    <PublicFrame>
      <section className="hero">
        <div className="hero-text">
          <h1>{site.hero.title ?? site.name}</h1>
          {site.hero.body && <p>{site.hero.body}</p>}
          {products.length > 0 && (
            <Form className="hero-search" action="/produk" prefetch={false}>
              <input
                name="q"
                maxLength={100}
                aria-label="Cari barang di toko"
                placeholder="Semen, cat, pipa, paku…"
              />
              <SearchSubmit />
            </Form>
          )}
          <Link href="/produk" className="hero-link">
            Lihat katalog produk
          </Link>
        </div>
        <HeroHouses products={products} />
      </section>
      <section aria-labelledby="produk-title">
        <div className="section-intro">
          <h2 id="produk-title">Barang di toko kami</h2>
          {products.length > 0 && <Link href="/produk">Lihat semua produk</Link>}
        </div>
        {products.length ? (
          <div className="product-grid">
            {products.map((product) => (
              <ProductCard key={product.slug} product={product} heading="h3" />
            ))}
          </div>
        ) : (
          <p className="empty-state">
            Daftar barang sedang disiapkan. Sementara ini, tanyakan barang yang Anda cari langsung
            ke toko.
          </p>
        )}
      </section>
      <GoodsIndex categories={categories} brands={brands} />
      <section className="visit" aria-labelledby="tanya-title">
        <div>
          <h2 id="tanya-title">Tanya harga dan stok</h2>
          <p>Sebutkan barang dan jumlahnya. Toko menjawab harga dan ketersediaannya.</p>
          {site.contact.inquiry_url ? (
            <Inquiry url={site.contact.inquiry_url} />
          ) : (
            <Link href="/kontak" className="button">
              Hubungi toko
            </Link>
          )}
        </div>
        {branches.length > 0 && (
          <ul>
            {branches.map((branch) => (
              <li key={branch.code}>
                <h3>{branch.name}</h3>
                <p>{branchAddress(branch)}</p>
                <p>{statusLabel[branch.opening_status]}</p>
              </li>
            ))}
            <li>
              <Link href="/lokasi">Lihat lokasi dan jam buka</Link>
            </li>
          </ul>
        )}
      </section>
    </PublicFrame>
  );
}
