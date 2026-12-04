import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../app/produk/[slug]/foto/route';

// IMG-01 (Owner 2026-11-26): the public photo is passed on only as JPEG/PNG/WebP from the
// catalog API for this host; anything else is a plain 404.
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const call = (slug: string, url = `http://toko.test/produk/${slug}/foto?v=abc123`) =>
  GET(new Request(url, { headers: { host: 'toko.test' } }), {
    params: Promise.resolve({ slug }),
  });

beforeEach(() => {
  vi.stubEnv('INTERNAL_API_BASE', 'http://api.internal');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('IMG-01 route foto produk publik', () => {
  it('meneruskan foto dari API untuk host ini dengan cache aman', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(png, {
        status: 200,
        headers: { 'content-type': 'image/png', etag: '"abc"' },
      }),
    );
    const response = await call('bata-demo');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('http://api.internal/api/v1/public/products/bata-demo/image?v=abc123');
    expect((init!.headers as Record<string, string>)['x-tbpsr-routed-host']).toBe('toko.test');
  });

  it('slug aneh, jenis berkas bukan gambar, atau API menolak = 404 tanpa isi', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    expect((await call('../rahasia')).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(
      new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
    );
    expect((await call('bata-demo')).status).toBe(404);
    fetch.mockResolvedValueOnce(new Response('{}', { status: 404 }));
    const missing = await call('bata-demo');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
  });
});
