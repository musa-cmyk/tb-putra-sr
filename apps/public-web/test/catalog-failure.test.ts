import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { catalog } from '../app/catalog-api';

const { requestHeaders, missing } = vi.hoisted(() => ({
  requestHeaders: vi.fn(),
  missing: vi.fn((): never => {
    throw new Error('PUBLIC_NOT_FOUND');
  }),
}));
vi.mock('next/headers', () => ({ headers: requestHeaders }));
vi.mock('next/navigation', () => ({ notFound: missing }));
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('INTERNAL_API_BASE', 'http://api.test');
  requestHeaders.mockResolvedValue(new Headers({ host: 'published.localhost:3001' }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('PUB-API-001..005 / PUB-AC-004/012 safe public loading failures', () => {
  it('tetap memakai GET tanpa cache dan hostname terikat pada respons yang berhasil', async () => {
    const body = { data: { name: 'Toko latihan' }, meta: {} };
    fetchMock.mockResolvedValueOnce(Response.json(body));
    await expect(catalog('site')).resolves.toEqual(body);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [input, init] = fetchMock.mock.calls[0]!;
    expect(input).toBe('http://api.test/api/v1/public/site');
    expect(init?.cache).toBe('no-store');
    expect(init?.headers).toEqual({ 'x-tbpsr-routed-host': 'published.localhost' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(missing).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404])('HTTP %i tetap tersembunyi sebagai not-found', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response('PRIVATE_RESPONSE_CANARY', { status }));
    await expect(catalog('products/private')).rejects.toThrow('PUBLIC_NOT_FOUND');
    expect(missing).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([429, 500, 503])('HTTP %i menjadi gangguan aman tanpa retry otomatis', async (status) => {
    fetchMock.mockResolvedValueOnce(new Response('PRIVATE_RESPONSE_CANARY', { status }));
    const error = await catalog('site').catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('PUBLIC_CATALOG_UNAVAILABLE');
    expect((error as Error).cause).toBeUndefined();
    expect(missing).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    new Error('https://upstream.test/?credential=PRIVATE_CANARY'),
    new DOMException('PRIVATE_TIMEOUT_CANARY', 'TimeoutError'),
  ])('gangguan jaringan/timeout tidak membocorkan pesan atau cause', async (failure) => {
    fetchMock.mockRejectedValueOnce(failure);
    const error = await catalog('site').catch((error: unknown) => error);
    expect((error as Error).message).toBe('PUBLIC_CATALOG_UNAVAILABLE');
    expect((error as Error).cause).toBeUndefined();
    expect(missing).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('JSON yang tidak terbaca menjadi gangguan aman tanpa mengungkap payload', async () => {
    fetchMock.mockResolvedValueOnce(new Response('PRIVATE_INVALID_JSON_CANARY'));
    await expect(catalog('site')).rejects.toThrow(/^PUBLIC_CATALOG_UNAVAILABLE$/);
    expect(missing).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(['', 'other.localhost/path'])('host tidak sah %s gagal sebelum fetch', async (host) => {
    requestHeaders.mockResolvedValueOnce(new Headers({ host }));
    await expect(catalog('site')).rejects.toThrow('PUBLIC_NOT_FOUND');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('konfigurasi belum tersedia tetap gagal sebelum fetch', async () => {
    vi.stubEnv('INTERNAL_API_BASE', undefined);
    await expect(catalog('site')).rejects.toThrow('PUBLIC_NOT_FOUND');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
