import { generateKeyPairSync } from 'node:crypto';
import type { ApiConfig } from '@tbpsr/config';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../src/common/contracts.js';
import { HttpExceptionFilter } from '../../src/common/http-exception.filter.js';
import { AuthRateLimiter } from '../../src/modules/authentication/auth-rate-limiter.service.js';
import {
  AuthTransportService,
  CSRF_COOKIE,
  PERSIST_COOKIE,
  REFRESH_COOKIE,
} from '../../src/modules/authentication/auth-transport.service.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = {
  nodeEnv: 'test',
  appEnv: 'test',
  databaseUrl: 'postgresql://test:test@localhost/test',
  databasePoolMax: 10,
  apiPort: 4000,
  allowedOrigins: ['https://ops.test'],
  trustedProxyCidrs: ['127.0.0.1/32'],
  trustedHostHeader: 'x-tbpsr-routed-host',
  jwt: {
    issuer: 'https://api.test',
    audience: 'test',
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    accessTtlSeconds: 600,
  },
  tokenHmac: { keyId: 'test', key: Buffer.alloc(32, 1) },
  encryption: { keyId: 'test', key: Buffer.alloc(32, 2) },
  password: { pepperId: 'test', pepper: 'test-pepper-long-enough-for-tests' },
  hostnameCache: { positiveTtlSeconds: 300, negativeTtlSeconds: 60 },
  passwordReset: { codeTtlSeconds: 900, maxAttempts: 5 },
  auth: {
    sessionIdleSeconds: 43_200,
    sessionAbsoluteSeconds: 604_800,
    challengeTtlSeconds: 300,
    retryRecoverySeconds: 30,
    maxActiveSessions: 5,
    clockSkewSeconds: 60,
    mfaMaxAttempts: 5,
    recentAuthSeconds: 900,
    rateLimits: {
      loginUserFailures: 5,
      loginSourceAttempts: 30,
      loginWindowSeconds: 900,
      refreshAttempts: 10,
      refreshWindowSeconds: 60,
      mfaAttempts: 10,
      mfaWindowSeconds: 900,
      sensitiveAttempts: 5,
      sensitiveWindowSeconds: 3_600,
    },
  },
} as const satisfies ApiConfig;

describe('F0-A secure refresh transport', () => {
  const transport = new AuthTransportService(config);

  it('requires allowed origin, same-origin metadata, and double-submit CSRF', () => {
    const valid = {
      headers: {
        origin: 'https://ops.test',
        'sec-fetch-site': 'same-origin',
        'x-csrf-token': 'same-token',
      },
      cookies: { [CSRF_COOKIE]: 'same-token' },
    } as unknown as FastifyRequest;
    expect(() => transport.assertTrustedBrowserRequest(valid, true)).not.toThrow();
    const invalid = {
      headers: {
        origin: 'https://evil.test',
        'sec-fetch-site': 'cross-site',
        'x-csrf-token': 'same-token',
      },
      cookies: { [CSRF_COOKIE]: 'same-token' },
    } as unknown as FastifyRequest;
    expect(() => transport.assertTrustedBrowserRequest(invalid, true)).toThrowError(
      expect.objectContaining({ code: 'AUTH_CSRF_FAILED' }),
    );
  });

  it('sets host-only Secure Strict cookies and keeps refresh HttpOnly', () => {
    const setCookie = vi.fn();
    const reply = { setCookie } as unknown as FastifyReply;
    transport.setSessionCookies(
      reply,
      'refresh-secret',
      'csrf-secret',
      new Date(Date.now() + 60_000).toISOString(),
    );
    expect(setCookie).toHaveBeenCalledWith(
      REFRESH_COOKIE,
      'refresh-secret',
      expect.objectContaining({ secure: true, httpOnly: true, sameSite: 'strict', path: '/' }),
    );
    expect(setCookie).toHaveBeenCalledWith(
      CSRF_COOKIE,
      'csrf-secret',
      expect.objectContaining({ secure: true, httpOnly: false, sameSite: 'strict', path: '/' }),
    );
    for (const call of setCookie.mock.calls) expect(call[2]).not.toHaveProperty('domain');
  });

  it('LOGIN-02 keeps cookies browser-only when the person does not ask to be remembered', () => {
    const setCookie = vi.fn();
    const reply = { setCookie } as unknown as FastifyReply;
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    transport.setSessionCookies(reply, 'refresh-secret', 'csrf-secret', expiresAt, false);
    expect(setCookie).toHaveBeenCalledTimes(3);
    for (const call of setCookie.mock.calls) {
      expect(call[2]).not.toHaveProperty('expires');
      expect(call[2]).not.toHaveProperty('maxAge');
      expect(call[2]).toMatchObject({ secure: true, sameSite: 'strict', path: '/' });
    }
    expect(setCookie).toHaveBeenCalledWith(
      PERSIST_COOKIE,
      '0',
      expect.objectContaining({ httpOnly: true }),
    );
    setCookie.mockClear();
    transport.setSessionCookies(reply, 'refresh-secret', 'csrf-secret', expiresAt);
    for (const call of setCookie.mock.calls) expect(call[2]).toHaveProperty('expires');
    expect(setCookie).toHaveBeenCalledWith(PERSIST_COOKIE, '1', expect.anything());
    const request = (cookies: Record<string, string>) => ({ cookies }) as unknown as FastifyRequest;
    expect(transport.persistentFrom(request({ [PERSIST_COOKIE]: '0' }))).toBe(false);
    expect(transport.persistentFrom(request({ [PERSIST_COOKIE]: '1' }))).toBe(true);
    expect(transport.persistentFrom(request({}))).toBe(true);
  });

  it('rate-limits keyed login failures without blocking an independent source', () => {
    const limiter = new AuthRateLimiter(config);
    for (let index = 0; index < 5; index += 1) limiter.recordLoginFailure('owner', 'source-a');
    expect(() => limiter.checkLogin('owner', 'source-a')).toThrowError(
      expect.objectContaining({ status: 429, code: 'AUTH_RATE_LIMITED' }),
    );
    expect(() => limiter.checkLogin('owner', 'source-b')).not.toThrow();
  });

  it('adds Retry-After to stable authentication rate-limit errors', () => {
    const header = vi.fn();
    const send = vi.fn<(payload: unknown) => void>();
    const status = vi.fn(() => ({ send }));
    const reply = { header, status } as unknown as FastifyReply;
    const request = { id: '10000000-0000-4000-8000-000000000099' } as FastifyRequest;
    const host = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => reply }),
    } as never;
    new HttpExceptionFilter().catch(
      new AppError(
        429,
        'AUTH_RATE_LIMITED',
        'Authentication rate limit exceeded',
        true,
        [],
        undefined,
        60,
      ),
      host,
    );
    expect(header).toHaveBeenCalledWith('Retry-After', '60');
    expect(status).toHaveBeenCalledWith(429);
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toMatchObject({ error: { code: 'AUTH_RATE_LIMITED' } });
  });

  it('maps PostgreSQL exclusion violations to a redacted canonical state conflict', () => {
    const header = vi.fn();
    const send = vi.fn<(payload: unknown) => void>();
    const status = vi.fn(() => ({ send }));
    const reply = { header, status } as unknown as FastifyReply;
    const request = { id: '10000000-0000-4000-8000-000000000098' } as FastifyRequest;
    const host = {
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => reply }),
    } as never;

    new HttpExceptionFilter().catch(
      {
        code: '23P01',
        constraint: 'sku_units_no_overlapping_effective_ranges',
        detail: 'raw PostgreSQL row detail',
      },
      host,
    );

    expect(status).toHaveBeenCalledWith(409);
    const payload = send.mock.calls[0]?.[0] as {
      error: { code: string; message: string; field_errors: unknown[]; retryable: boolean };
      meta: { request_id: string; server_time: string };
    };
    expect(payload).toMatchObject({
      error: {
        code: 'STATE_CONFLICT',
        message: 'An effective range overlaps an existing record',
        field_errors: [],
        retryable: false,
      },
      meta: {
        request_id: '10000000-0000-4000-8000-000000000098',
      },
    });
    expect(Number.isNaN(Date.parse(payload.meta.server_time))).toBe(false);
    expect(JSON.stringify(payload)).not.toContain('raw PostgreSQL');
    expect(JSON.stringify(payload)).not.toContain('sku_units_no_overlapping_effective_ranges');
  });

  it('refuses an in-memory authentication limiter in production', () => {
    expect(() => new AuthRateLimiter({ ...config, appEnv: 'production' })).toThrow(
      'Production distributed authentication rate-limit store remains CONFIG/TBD',
    );
  });
});
