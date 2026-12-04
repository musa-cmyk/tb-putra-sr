// IMG-01 (Owner 2026-11-26): the approved public photo of a published product, fetched from the
// catalog API for this host. Only JPEG/PNG/WebP is passed on; anything else is a plain 404.
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const notFound = () =>
  new Response('Not found', {
    status: 404,
    headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
  });

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  const base = process.env.INTERNAL_API_BASE;
  const rawHost = request.headers.get('host');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug) || slug.length > 220) return notFound();
  if (!base || !/^https?:\/\//u.test(base) || !rawHost || /[\s/@#?]/u.test(rawHost))
    return notFound();
  let host: string;
  try {
    host = new URL(`http://${rawHost}`).hostname;
  } catch {
    return notFound();
  }
  const version = new URL(request.url).searchParams.get('v');
  const query = version && /^[0-9a-f]{1,64}$/u.test(version) ? `?v=${version}` : '';
  const etag = request.headers.get('if-none-match');
  let upstream: Response;
  try {
    upstream = await fetch(`${base}/api/v1/public/products/${slug}/image${query}`, {
      cache: 'no-store',
      headers: { 'x-tbpsr-routed-host': host, ...(etag ? { 'if-none-match': etag } : {}) },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return new Response('Unavailable', { status: 503, headers: { 'cache-control': 'no-store' } });
  }
  if (upstream.status === 304)
    return new Response(null, {
      status: 304,
      headers: { etag: upstream.headers.get('etag') ?? '', 'cache-control': 'public, max-age=300' },
    });
  const type = upstream.headers.get('content-type') ?? '';
  if (!upstream.ok || !IMAGE_TYPES.has(type)) return notFound();
  return new Response(await upstream.arrayBuffer(), {
    status: 200,
    headers: {
      'content-type': type,
      'cache-control': 'public, max-age=300',
      etag: upstream.headers.get('etag') ?? '',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
    },
  });
}
