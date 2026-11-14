const pages = ['', 'produk', 'tentang', 'lokasi', 'kontak'];
export interface SitemapPage {
  data: Array<{ slug: string; canonical_url: string }>;
  meta: { next_cursor?: string | null };
}
export type SitemapLoader = (query: string) => Promise<SitemapPage>;
const escapeXml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
function siteUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.href !== value
  )
    throw new Error('Canonical situs tidak sah');
  return url;
}
export async function sitemapDocument(canonical: string, load: SitemapLoader) {
  const site = siteUrl(canonical);
  const urls = new Set(pages.map((path) => new URL(path, site).href));
  const cursors = new Set<string>();
  let cursor: string | undefined;
  // Batas protokol sitemap; bukan konfigurasi usaha atau batas transaksi.
  for (let page = 0; page < 500; page++) {
    const query = new URLSearchParams({ page_size: '100' });
    if (cursor) query.set('cursor', cursor);
    const response = await load('products?' + query.toString());
    for (const product of response.data) {
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(product.slug)) throw new Error('Slug sitemap tidak sah');
      const expected = new URL('produk/' + product.slug, site).href;
      if (expected !== product.canonical_url)
        throw new Error('Canonical produk tidak sesuai perusahaan');
      urls.add(expected);
      if (urls.size > 50000) throw new Error('Sitemap perlu dibagi sebelum batas protokol');
    }
    const next = response.meta.next_cursor;
    if (!next)
      return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
        [...urls].map((url) => '<url><loc>' + escapeXml(url) + '</loc></url>').join('\n') +
        '\n</urlset>\n'
      );
    if (cursors.has(next) || next.length > 1600)
      throw new Error('Pagination sitemap tidak selesai');
    cursors.add(next);
    cursor = next;
  }
  throw new Error('Pagination sitemap melampaui batas protokol');
}

export function robotsDocument(canonical?: string) {
  // Seluruh review lokal tetap melarang crawl; bukan aktivasi publikasi internet.
  return (
    'User-agent: *\nDisallow: /\n' +
    (canonical ? 'Sitemap: ' + new URL('sitemap.xml', siteUrl(canonical)).href + '\n' : '')
  );
}
