import Link from '../public-link';
import Form from 'next/form';
import { Fragment } from 'react';
import SearchSubmit from '../search-submit';
import { catalog, type PublicBrand, type PublicProduct, type PublicSite } from '../catalog-api';
import { PublicFrame, ProductCard } from '../catalog-components';
import { pageMetadata } from '../page-metadata';
export async function generateMetadata() {
  const { data: site } = await catalog<PublicSite>('site');
  return pageMetadata(site, {
    title: `Produk | ${site.name}`,
    description: `Katalog produk ${site.name}. Hubungi toko untuk informasi produk dan ketersediaan.`,
    url: new URL('produk', site.canonical_url).href,
  });
}
export default async function Products({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams,
    query = new URLSearchParams();
  for (const key of ['q', 'category', 'brand', 'branch', 'sort', 'cursor'])
    if (typeof params[key] === 'string' && params[key].trim()) query.set(key, params[key]);
  const [{ data: products, meta }, { data: categories }, { data: brands }] = await Promise.all([
    catalog<PublicProduct[]>(`products?${query}`),
    catalog<Array<{ code: string; name: string }>>('categories'),
    catalog<PublicBrand[]>('brands'),
  ]);
  const next = new URLSearchParams(query);
  if (meta.next_cursor) next.set('cursor', meta.next_cursor);
  const filtered = query.has('q') || query.has('category') || query.has('brand');
  const emptyMessage = query.has('cursor')
    ? 'Tidak ada produk pada halaman ini. Gunakan pencarian untuk kembali ke halaman pertama.'
    : filtered
      ? 'Tidak ada produk yang cocok. Coba kata pencarian, kategori, atau merek lain.'
      : 'Belum ada produk yang ditampilkan. Silakan hubungi toko.';
  // Nothing is shown yet: a search form would only lead to more empty pages.
  const searchable = products.length > 0 || categories.length > 0 || query.size > 0;
  return (
    <PublicFrame>
      <h1>Produk</h1>
      <p className="lead">Harga dan stok ditanyakan langsung ke toko.</p>
      {searchable && (
        <Form className="search-form" action="/produk" prefetch={false} replace={false}>
          <Fragment key={query.toString()}>
            <label className="search-text">
              Cari produk
              <input
                name="q"
                maxLength={100}
                defaultValue={query.get('q') ?? ''}
                placeholder="Nama produk atau merek"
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
            {brands.length > 0 && (
              <label>
                Merek
                <select name="brand" defaultValue={query.get('brand') ?? ''}>
                  <option value="">Semua merek</option>
                  {brands.map((brand) => (
                    <option value={brand.code} key={brand.code}>
                      {brand.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Urutkan
              <select name="sort" defaultValue={query.get('sort') ?? 'public_sort_order'}>
                <option value="public_sort_order">Urutan bawaan toko</option>
                <option value="name">Nama A–Z</option>
                <option value="-name">Nama Z–A</option>
              </select>
            </label>
            {query.has('branch') && (
              <input type="hidden" name="branch" value={query.get('branch')!} />
            )}
            <SearchSubmit />
          </Fragment>
        </Form>
      )}
      {filtered && (
        <p>
          <Link href="/produk">Hapus pencarian dan saringan</Link>
        </p>
      )}
      {products.length ? (
        <div className="product-grid">
          {products.map((product) => (
            <ProductCard key={product.slug} product={product} />
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <p role="status" aria-label="Hasil katalog">
            {emptyMessage}
          </p>
          <Link href="/kontak" className="button">
            Hubungi toko
          </Link>
        </div>
      )}
      {meta.next_cursor && (
        <p className="pagination">
          <Link href={`/produk?${next}`} className="button secondary">
            Produk berikutnya
          </Link>
        </p>
      )}
    </PublicFrame>
  );
}
