import { catalog, type PublicSite } from '../catalog-api';
import { sitemapDocument, type SitemapPage } from '../publication-seo';
export const dynamic = 'force-dynamic';
export async function GET() {
  const headers = {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
  };
  try {
    const { data: site } = await catalog<PublicSite>('site');
    const xml = await sitemapDocument(site.canonical_url, (path) =>
      catalog<SitemapPage['data']>(path),
    );
    // Situs ditarik/host revoked di tengah pagination tidak mengembalikan sitemap lama.
    const { data: current } = await catalog<PublicSite>('site');
    if (current.canonical_url !== site.canonical_url) throw new Error('Canonical situs berubah');
    return new Response(xml, { headers });
  } catch {
    return new Response(null, { status: 404, headers });
  }
}
