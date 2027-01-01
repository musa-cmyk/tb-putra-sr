import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';

export interface PublicSite {
  name: string;
  tagline: string | null;
  about: string | null;
  canonical_url: string;
  seo: { title: string | null; description: string | null };
  hero: { title: string | null; body: string | null };
  navigation: Array<{ label: string; href: string }>;
  contact: {
    phone: string | null;
    email: string | null;
    whatsapp: string | null;
    inquiry_url: string | null;
  };
  opening_status: 'OPEN' | 'CLOSED' | 'CONTACT_STORE';
}
export interface PublicProduct {
  slug: string;
  name: string;
  description: string | null;
  category: { code: string; name: string };
  brand: { code: string; name: string | null } | null;
  /** IMG-01: versioned photo URL on this host; null = logo placeholder. */
  image_url: string | null;
  variants: Array<{ label: string; unit: string }>;
  price: { mode: 'HIDDEN' | 'CONTACT_FOR_PRICE' };
  availability: 'CONTACT_STORE';
  canonical_url: string;
  inquiry_url: string | null;
  seo: { title: string | null; description: string | null };
}
/** PUB-BRAND-01: a brand with shown products, and the categories it is shown in. */
export interface PublicBrand {
  code: string;
  name: string;
  categories: Array<{ code: string; name: string }>;
}
export interface PublicBranch {
  code: string;
  name: string;
  address: Record<string, string | null>;
  phone: string | null;
  whatsapp: string | null;
  map_url: string | null;
  /** PUB-MAP-01: exact place read from map_url; null = the link names no exact place. */
  map_point: { latitude: number; longitude: number } | null;
  opening_status: 'OPEN' | 'CLOSED' | 'CONTACT_STORE';
  business_hours: {
    timezone: string;
    weekly: Record<string, Array<{ open: string; close: string }>>;
  } | null;
}
async function load<T>(path: string) {
  // Establish request-time rendering before evaluating missing runtime configuration.
  const rawHost = (await headers()).get('host');
  const base = process.env.INTERNAL_API_BASE;
  if (!base || !/^https?:\/\//.test(base)) notFound();
  if (!rawHost || /[\s/@#?]/.test(rawHost)) notFound();
  let host: string;
  try {
    host = new URL(`http://${rawHost}`).hostname;
  } catch {
    notFound();
  }
  let response: Response;
  try {
    response = await fetch(`${base}/api/v1/public/${path}`, {
      cache: 'no-store',
      headers: { 'x-tbpsr-routed-host': host },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new Error('PUBLIC_CATALOG_UNAVAILABLE');
  }
  if (!response.ok) {
    // Keep client/not-found/denied responses non-enumerating. Transient failures are not 404s.
    if (response.status >= 400 && response.status < 500 && response.status !== 429) notFound();
    throw new Error('PUBLIC_CATALOG_UNAVAILABLE');
  }
  try {
    return (await response.json()) as { data: T; meta: { next_cursor?: string | null } };
  } catch {
    // Do not forward response bodies, parser errors, upstream URLs or credentials.
    throw new Error('PUBLIC_CATALOG_UNAVAILABLE');
  }
}
/** One API call per path and page view: metadata, frame and page share it. Nothing is kept between
 * visits, and route handlers (sitemap, robots) still read the API every time. */
export const catalog = cache(load);
export const statusLabel = {
  OPEN: 'Buka sekarang',
  CLOSED: 'Sedang tutup',
  CONTACT_STORE: 'Jam buka: tanyakan ke toko',
};
