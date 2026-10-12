import assert from 'node:assert/strict';
import { test } from 'vitest';
import { sitemapDocument, robotsDocument } from '../app/publication-seo';

const canonical = 'https://review-public.localhost/';
const product = (slug: string) => ({ slug, canonical_url: canonical + 'produk/' + slug });
test('PUB-AC-016: semua halaman dan produk, dua halaman cursor bertanda tangan, tanpa duplikat', async () => {
  const paths: string[] = [];
  const xml = await sitemapDocument(canonical, (path) => {
    paths.push(path);
    return Promise.resolve(
      paths.length === 1
        ? { data: [product('bata-demo')], meta: { next_cursor: 'abc.def' } }
        : { data: [product('bata-demo'), product('semen-demo')], meta: { next_cursor: null } },
    );
  });
  assert.equal((xml.match(/<loc>/g) || []).length, 7);
  assert.equal((xml.match(/produk\/bata-demo/g) || []).length, 1);
  assert.deepEqual(paths, ['products?page_size=100', 'products?page_size=100&cursor=abc.def']);
  assert.ok(!/lastmod|priority|amount|minimum_price|company_id/.test(xml));
});
test('PUB-AC-016: URL produk perusahaan lain ditolak', async () => {
  await assert.rejects(
    sitemapDocument(canonical, () =>
      Promise.resolve({
        data: [{ slug: 'bata', canonical_url: 'https://other.localhost/produk/bata' }],
        meta: {},
      }),
    ),
    /Canonical produk/,
  );
});
test('PUB-AC-016: slug berisi URL/markup tidak menjadi XML', async () => {
  for (const slug of ['../../x', '<script>', 'bata?x=1', 'bata&semen'])
    await assert.rejects(
      sitemapDocument(canonical, () => Promise.resolve({ data: [product(slug)], meta: {} })),
      /Slug sitemap/,
    );
});
test('PUB-AC-016: canonical situs credential/path/http/query/fragment ditolak', async () => {
  for (const value of [
    'http://review-public.localhost/',
    'https://user:pass@review-public.localhost/',
    'https://review-public.localhost/x',
    'https://review-public.localhost/?x=1',
    'https://review-public.localhost/#x',
    ' https://review-public.localhost/',
  ])
    await assert.rejects(
      sitemapDocument(value, () => Promise.resolve({ data: [], meta: {} })),
      /Canonical situs/,
    );
});
test('PUB-AC-016: cursor berulang/terlalu panjang dan API gagal tidak memberikan XML parsial', async () => {
  await assert.rejects(
    sitemapDocument(canonical, () => Promise.resolve({ data: [], meta: { next_cursor: 'a.b' } })),
    /Pagination/,
  );
  await assert.rejects(
    sitemapDocument(canonical, () =>
      Promise.resolve({ data: [], meta: { next_cursor: 'x'.repeat(1601) } }),
    ),
    /Pagination/,
  );
  await assert.rejects(
    sitemapDocument(canonical, () => Promise.reject(new Error('API tidak tersedia'))),
    /API tidak tersedia/,
  );
});
test('PUB-AC-016: robots demo melarang crawl; sitemap hanya dari canonical sah', () => {
  assert.equal(robotsDocument(), 'User-agent: *\nDisallow: /\n');
  assert.equal(
    robotsDocument(canonical),
    'User-agent: *\nDisallow: /\nSitemap: ' + canonical + 'sitemap.xml\n',
  );
  assert.throws(() => robotsDocument('https://someone@example.test/'), /Canonical situs/);
});
