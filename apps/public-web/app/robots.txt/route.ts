import { catalog, type PublicSite } from '../catalog-api';
import { robotsDocument } from '../publication-seo';
export const dynamic = 'force-dynamic';
export async function GET() {
  let canonical: string | undefined;
  try {
    canonical = (await catalog<PublicSite>('site')).data.canonical_url;
  } catch {
    /* Tetap tertutup saat API/situs tidak tersedia. */
  }
  let text: string;
  try {
    text = robotsDocument(canonical);
  } catch {
    text = robotsDocument();
  }
  return new Response(text, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}
