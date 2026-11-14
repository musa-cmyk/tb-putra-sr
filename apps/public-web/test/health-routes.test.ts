import { afterEach, describe, expect, it, vi } from 'vitest';
import PublicBoundaryPage from '../app/page';
import { GET as live } from '../app/health/live/route';
import { GET as ready } from '../app/health/ready/route';

const forbiddenDetails =
  /company|tenant|product|sku|database|postgres|credential|secret|token|internal|filesystem|stack/i;
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ host: 'unknown.localhost' })),
}));
afterEach(() => vi.unstubAllEnvs());

describe('STG-4C public-web health boundary', () => {
  it.each([
    ['/health/live', live],
    ['/health/ready', ready],
  ])('%s returns only minimal process health', async (_path, handler) => {
    const response = handler();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    const body = await response.text();
    expect(body).toBe('{"status":"ok"}');
    expect(body).not.toMatch(forbiddenDetails);
  });

  it('keeps the public root fail-closed without configured canonical API', async () => {
    vi.stubEnv('INTERNAL_API_BASE', undefined);
    await expect(PublicBoundaryPage()).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });
});
