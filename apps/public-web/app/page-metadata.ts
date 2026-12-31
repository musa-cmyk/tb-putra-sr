import type { Metadata } from 'next';
import type { PublicSite } from './catalog-api';

/** Title, canonical address and the preview that WhatsApp and social media show for a shared link. */
export function pageMetadata(
  site: PublicSite,
  page: { title: string; description?: string | null; url: string; image?: string | null },
): Metadata {
  const description = page.description ? { description: page.description } : {};
  return {
    title: page.title,
    ...description,
    alternates: { canonical: page.url },
    openGraph: {
      type: 'website',
      locale: 'id_ID',
      siteName: site.name,
      title: page.title,
      ...description,
      url: page.url,
      images: [page.image ?? new URL('brand/bagikan.png', site.canonical_url).href],
    },
  };
}
