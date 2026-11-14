import { beforeEach, describe, expect, it, vi } from 'vitest';
import { catalog } from '../app/catalog-api';
import { GET as sitemap } from '../app/sitemap.xml/route';
import { GET as robots } from '../app/robots.txt/route';

vi.mock('../app/catalog-api', () => ({ catalog: vi.fn() }));
const source = vi.mocked(catalog);
const canonical = 'https://review-public.localhost/';
beforeEach(() => vi.resetAllMocks());
describe('PUB-AC-016/013 route sitemap/robots tanpa cache', () => {
  it('XML dibangun dari canonical API dan situs diperiksa ulang setelah pagination', async () => {
    source.mockResolvedValueOnce({ data: { canonical_url: canonical }, meta: {} });
    source.mockResolvedValueOnce({
      data: [{ slug: 'bata', canonical_url: canonical + 'produk/bata' }],
      meta: {},
    });
    source.mockResolvedValueOnce({ data: { canonical_url: canonical }, meta: {} });
    const response = await sitemap();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await response.text()).toContain('<loc>' + canonical + 'produk/bata</loc>');
    expect(source.mock.calls.map(([path]) => path)).toEqual([
      'site',
      'products?page_size=100',
      'site',
    ]);
  });
  it.each(['situs ditarik', 'API tidak tersedia'])(
    '%s tidak memberi sitemap parsial atau stale',
    async () => {
      source.mockResolvedValueOnce({ data: { canonical_url: canonical }, meta: {} });
      source.mockResolvedValueOnce({ data: [], meta: {} });
      source.mockRejectedValueOnce(new Error('Internal data rahasia tidak boleh keluar'));
      const response = await sitemap();
      expect(response.status).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe('');
    },
  );
  it('canonical berubah di akhir pagination tidak mencampur perusahaan', async () => {
    source.mockResolvedValueOnce({ data: { canonical_url: canonical }, meta: {} });
    source.mockResolvedValueOnce({ data: [], meta: {} });
    source.mockResolvedValueOnce({ data: { canonical_url: 'https://other.localhost/' }, meta: {} });
    expect((await sitemap()).status).toBe(404);
  });
  it('robots lokal tetap Disallow dengan sitemap dari canonical yang sah', async () => {
    source.mockResolvedValueOnce({ data: { canonical_url: canonical }, meta: {} });
    const response = await robots();
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe(
      'User-agent: *\nDisallow: /\nSitemap: ' + canonical + 'sitemap.xml\n',
    );
  });
  it('host tidak diketahui atau API gagal tidak membocorkan sitemap/canonical melalui robots', async () => {
    source.mockRejectedValueOnce(new Error('secret=PRIVATE_CANARY'));
    const response = await robots();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toBe('User-agent: *\nDisallow: /\n');
  });
});
