import { describe, expect, it } from 'vitest';
import PublicBoundaryPage from '../app/page';
import { GET as live } from '../app/health/live/route';
import { GET as ready } from '../app/health/ready/route';

const forbiddenDetails =
  /company|tenant|product|sku|database|postgres|credential|secret|token|internal|filesystem|stack/i;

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

  it('keeps the public root fail-closed', () => {
    expect(() => PublicBoundaryPage()).toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });
});
