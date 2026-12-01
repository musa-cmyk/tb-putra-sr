import { afterEach, describe, expect, it, vi } from 'vitest';
import { embeddedProxyKey } from '../app/lib/embedded-key';

// DEMO-ONLINE-2: the embedded API routes exist only in EMBEDDED mode and only for requests that
// passed through the proxy; the proxy key never reaches the API.
const handled: Request[] = [];
vi.mock('@tbpsr/api/embedded', () => ({
  handleEmbeddedRequest: vi.fn((request: Request) => {
    handled.push(request);
    return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
  }),
}));

const key = Buffer.alloc(32, 9).toString('base64');
const embedded = {
  OPERATIONS_API_AUTH_MODE: 'EMBEDDED',
  APP_ENV: 'staging',
  TOKEN_HMAC_KEY_BASE64: key,
};

function withEnv(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}
const call = async (headers: Record<string, string>, method = 'GET') => {
  const { embeddedApiRoute } = await import('../app/lib/embedded-route');
  return embeddedApiRoute(
    new Request('https://demo.example/api/v1/me?x=1', {
      method,
      headers,
      ...(method === 'POST' ? { body: '{"a":1}' } : {}),
    }),
  );
};

describe('embedded API route (Vercel staging demo)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    handled.length = 0;
  });

  it('forwards a proxied request without the proxy key', async () => {
    withEnv(embedded);
    const proxyKey = embeddedProxyKey({ TOKEN_HMAC_KEY_BASE64: key });
    const response = await call(
      {
        'x-tbpsr-embedded-key': proxyKey,
        'x-tbpsr-routed-host': 'demo.example',
        'content-type': 'application/json',
      },
      'POST',
    );
    expect(response.status).toBe(200);
    expect(handled).toHaveLength(1);
    expect(handled[0]!.headers.get('x-tbpsr-embedded-key')).toBeNull();
    expect(handled[0]!.headers.get('x-tbpsr-routed-host')).toBe('demo.example');
    expect(new URL(handled[0]!.url).search).toBe('?x=1');
    expect(await handled[0]!.text()).toBe('{"a":1}');
  });

  it('is 404 for a request that did not pass through the proxy', async () => {
    withEnv(embedded);
    for (const headers of [{}, { 'x-tbpsr-embedded-key': 'guess' }])
      expect((await call(headers)).status).toBe(404);
    expect(handled).toHaveLength(0);
  });

  it('is 404 outside EMBEDDED mode and outside staging', async () => {
    const proxyKey = embeddedProxyKey({ TOKEN_HMAC_KEY_BASE64: key });
    withEnv({ ...embedded, OPERATIONS_API_AUTH_MODE: 'DIRECT', INTERNAL_API_BASE: 'http://x' });
    expect((await call({ 'x-tbpsr-embedded-key': proxyKey })).status).toBe(404);
    withEnv({ ...embedded, APP_ENV: 'production' });
    expect((await call({ 'x-tbpsr-embedded-key': proxyKey })).status).toBe(404);
    expect(handled).toHaveLength(0);
  });
});
