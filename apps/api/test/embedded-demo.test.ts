import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { handleEmbeddedRequest, prepareEmbeddedEnvironment } from '../src/embedded.js';

// DEMO-ONLINE-2: the Vercel demo runs the API in-process. The environment is shaped like
// infra/demo/render-start.sh and every request is injected from the loopback address, so the
// routed host is trusted exactly as in the laptop demo.
const pem = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString()
  .replaceAll('\n', '\\n');
const base = () => ({
  DATABASE_URL: 'postgresql://u:p@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres',
  JWT_PRIVATE_KEY_PEM: pem,
  TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 1).toString('base64'),
  ENCRYPTION_KEY_BASE64: Buffer.alloc(32, 2).toString('base64'),
  PASSWORD_PEPPER: 'x'.repeat(32),
  VERCEL_PROJECT_PRODUCTION_URL: 'TBPSR-Demo.vercel.app',
});

describe('embedded demo API', () => {
  it('shapes the staging demo environment for the Vercel hostname', () => {
    const env: Record<string, string | undefined> = base();
    expect(prepareEmbeddedEnvironment(env)).toBe('tbpsr-demo.vercel.app');
    expect(env).toMatchObject({
      APP_ENV: 'staging',
      API_ALLOWED_ORIGINS: 'https://tbpsr-demo.vercel.app',
      JWT_ISSUER: 'https://tbpsr-demo.vercel.app',
      TRUSTED_PROXY_CIDRS: '127.0.0.1/32,::1/128',
      TRUSTED_HOST_HEADER: 'x-tbpsr-routed-host',
      DB_POOL_MAX: '3',
    });
    expect(env.DATABASE_URL).toMatch(/\?sslmode=require&uselibpqcompat=true$/);
    expect(env.JWT_PUBLIC_KEY_PEM).toContain('PUBLIC KEY');
    expect(env.TOKEN_HMAC_KEY_ID && env.ENCRYPTION_KEY_ID && env.PASSWORD_PEPPER_ID).toBeTruthy();
  });

  it('moves the Supabase session pooler to the transaction pooler and nothing else', () => {
    const shaped = (url: string) => {
      const env: Record<string, string | undefined> = { ...base(), DATABASE_URL: url };
      prepareEmbeddedEnvironment(env);
      return new URL(env.DATABASE_URL!);
    };
    const pooled = shaped('postgresql://u.ref:5432@region.pooler.supabase.com:5432/postgres');
    expect(pooled.port).toBe('6543');
    expect(pooled.password).toBe('5432');
    expect(pooled.pathname).toBe('/postgres');
    expect(pooled.searchParams.get('sslmode')).toBe('require');
    for (const url of [
      'postgresql://u:x@db.ref.supabase.com:5432/postgres',
      'postgresql://u:x@127.0.0.1:5432/postgres',
    ])
      expect(shaped(url).port).toBe('5432');
    expect(shaped('postgresql://u:x@r.pooler.supabase.com:6543/postgres').port).toBe('6543');
  });

  it('refuses anything but staging and a missing secret or hostname', () => {
    expect(() => prepareEmbeddedEnvironment({ ...base(), APP_ENV: 'production' })).toThrow(
      /staging/,
    );
    expect(() => prepareEmbeddedEnvironment({ ...base(), PASSWORD_PEPPER: undefined })).toThrow(
      /PASSWORD_PEPPER/,
    );
    expect(() =>
      prepareEmbeddedEnvironment({ ...base(), VERCEL_PROJECT_PRODUCTION_URL: undefined }),
    ).toThrow(/DEMO_HOSTNAME/);
  });

  it('injects from loopback and returns status, body and every cookie', async () => {
    const inject = vi.fn().mockResolvedValue({
      statusCode: 201,
      headers: {
        'content-type': 'application/json',
        'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
        'content-length': '11',
        connection: 'keep-alive',
      },
      rawPayload: Buffer.from('{"ok":true}'),
    });
    const response = await handleEmbeddedRequest(
      new Request('https://demo.example/api/v1/auth/login?x=1', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tbpsr-routed-host': 'demo.example' },
        body: '{"u":1}',
      }),
      { inject },
    );
    const options = inject.mock.calls[0]![0] as Record<string, unknown>;
    expect(options).toMatchObject({
      method: 'POST',
      url: '/api/v1/auth/login?x=1',
      remoteAddress: '127.0.0.1',
    });
    expect((options.headers as Record<string, string>)['x-tbpsr-routed-host']).toBe('demo.example');
    expect(String(options.payload)).toBe('{"u":1}');
    expect(response.status).toBe(201);
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(response.headers.get('connection')).toBeNull();
    expect(await response.json()).toEqual({ ok: true });
  });
});
