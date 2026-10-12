import Link from 'next/link';
import { catalog, type PublicProduct, type PublicSite } from '../catalog-api';
import { PublicFrame, ProductCard } from '../catalog-components';
export async function generateMetadata() {
  const { data: site } = await catalog<PublicSite>('site');
  return {
    title: `Produk | ${site.name}`,
    description: `Katalog produk ${site.name}. Hubungi toko untuk informasi produk dan ketersediaan.`,
    alternates: { canonical: new URL('produk', site.canonical_url).href },
  };
}
export default async function Products({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams,
    query = new URLSearchParams();
  for (const key of ['q', 'category', 'branch', 'sort', 'cursor'])
    if (typeof params[key] === 'string' && params[key].trim()) query.set(key, params[key]);
  const [{ data: products, meta }, { data: categories }] = await Promise.all([
    catalog<PublicProduct[]>(`products?${query}`),
    catalog<Array<{ code: string; name: string }>>('categories'),
  ]);
  const next = new URLSearchParams(query);
  if (meta.next_cursor) next.set('cursor', meta.next_cursor);
  return (
    <PublicFrame>
      <p className="eyebrow">Katalog toko</p>
      <h1>Produk</h1>
      <p>Temukan produk dan tanyakan kebutuhan Anda kepada toko.</p>
      <form className="search-form" action="/produk" method="get">
        <label>
          Cari produk
          <input
            name="q"
            maxLength={100}
            defaultValue={query.get('q') ?? ''}
            placeholder="Nama produk"
          />
        </label>
        <label>
          Kategori
          <select name="category" defaultValue={query.get('category') ?? ''}>
            <option value="">Semua kategori</option>
            {categories.map((category) => (
              <option value={category.code} key={category.code}>
                {category.name}
              </option>
            ))}
          </select>
        </label>
        <button className="button" type="submit">
          Cari
        </button>
      </form>
      {products.length ? (
        <div className="product-grid">
          {products.map((product) => (
            <ProductCard key={product.slug} product={product} />
          ))}
        </div>
      ) : (
        <p role="status" className="empty-state">
          Tidak ada produk yang cocok. Coba kata pencarian atau kategori lain.
        </p>
      )}
      {meta.next_cursor && (
        <p className="pagination">
          <Link href={`/produk?${next}`}>Produk berikutnya →</Link>
        </p>
      )}
    </PublicFrame>
  );
}
