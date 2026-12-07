import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
const load = async () => {
  vi.resetModules();
  return (await import('../next.config')).default;
};

describe('Public catalog review configuration is opt-in and project-local', () => {
  it('leaves the normal configuration unchanged without a review marker', async () => {
    vi.stubEnv('TBPSR_PUBLIC_CATALOG_REVIEW_RUN', undefined);
    const { headers, ...rest } = await load();
    expect(rest).toEqual({ poweredByHeader: false, experimental: { cpus: 1 } });
    // SEC-HDR: the security headers are always present.
    expect(typeof headers).toBe('function');
  });
  it('selects only the run-local cache for the exact synthetic loopback API', async () => {
    vi.stubEnv('TBPSR_PUBLIC_CATALOG_REVIEW_RUN', 'catalog-20261029120000');
    vi.stubEnv('INTERNAL_API_BASE', 'http://127.0.0.1:4312');
    expect((await load()).distDir).toBe('.local/catalog-review/catalog-20261029120000/next-cache');
  });
  it.each([
    ['../escape', 'http://127.0.0.1:4312'],
    ['', 'http://127.0.0.1:4312'],
    ['catalog-20261029120000', 'https://real.invalid'],
    ['catalog-20261029120000', 'http://127.0.0.1:4312/'],
  ])('rejects an invalid run/API pair without falling back: %s', async (run, api) => {
    vi.stubEnv('TBPSR_PUBLIC_CATALOG_REVIEW_RUN', run);
    vi.stubEnv('INTERNAL_API_BASE', api);
    await expect(load()).rejects.toThrow('INVALID_PUBLIC_CATALOG_REVIEW_CONFIGURATION');
  });
});
