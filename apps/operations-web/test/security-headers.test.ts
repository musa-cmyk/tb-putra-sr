import { describe, expect, it } from 'vitest';
import config from '../next.config';
import { securityHeaders } from '../security-headers';

// SEC-HDR: every page carries the browser security headers.
describe('SEC-HDR header keamanan', () => {
  it('berlaku untuk semua halaman', async () => {
    const resolved = await config();
    const routes = await resolved.headers!();
    expect(routes).toEqual([
      { source: '/:path*', headers: securityHeaders.map((h) => ({ ...h })) },
    ]);
    const byKey = new Map(
      routes[0]!.headers.map((h: { key: string; value: string }) => [h.key, h.value]),
    );
    expect(byKey.get('X-Frame-Options')).toBe('DENY');
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(byKey.get('Strict-Transport-Security')).toMatch(/^max-age=\d+$/u);
    expect(resolved.poweredByHeader).toBe(false);
  });
});
