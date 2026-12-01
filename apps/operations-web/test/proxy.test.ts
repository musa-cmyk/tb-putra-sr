import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import type { OperationsWebConfig } from '@tbpsr/config';
import {
  GoogleCloudRunIdentityTokenProvider,
  type CloudRunIdentityTokenProvider,
} from '../app/lib/cloud-run-identity';
import { createOperationsProxy } from '../proxy';
import { embeddedProxyKey } from '../app/lib/embedded-key';

const directConfig = {
  internalApiBase: 'http://127.0.0.1:4000',
  apiAuthentication: { mode: 'DIRECT' },
} as const satisfies OperationsWebConfig;

const cloudRunConfig = {
  internalApiBase: 'https://private-api.run.app',
  apiAuthentication: {
    mode: 'CLOUD_RUN',
    audience: 'https://configured-api-audience.run.app',
  },
} as const satisfies OperationsWebConfig;

function upstreamHeader(response: Response, name: string): string | null {
  return response.headers.get(`x-middleware-request-${name.toLowerCase()}`);
}

function request(headers: HeadersInit = {}): NextRequest {
  return new NextRequest('https://operations.staging.example/api/v1/users?status=ACTIVE', {
    method: 'POST',
    headers: {
      host: 'Operations.Staging.Example:443',
      authorization: 'Bearer application-access-token',
      cookie: '__Host-tbpsr_refresh=refresh-cookie; __Host-tbpsr_csrf=csrf-cookie',
      'x-csrf-token': 'csrf-cookie',
      'x-company-id': '10000000-0000-4000-8000-000000000001',
      'idempotency-key': 'command-key',
      'if-match': '"v7"',
      'x-tbpsr-routed-host': 'attacker.invalid',
      'x-serverless-authorization': 'Bearer browser-controlled-token',
      'metadata-flavor': 'Google',
      'x-goog-user-project': 'browser-controlled-project',
      ...headers,
    },
  });
}

describe('operations-web private API proxy', () => {
  it('preserves local direct proxy behavior while removing browser serverless auth', async () => {
    const identityTokenProvider = {
      getToken: vi.fn<CloudRunIdentityTokenProvider['getToken']>(),
    };
    const response = await createOperationsProxy({
      loadConfig: () => directConfig,
      identityTokenProvider,
    })(request());

    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-rewrite')).toBe(
      'http://127.0.0.1:4000/api/v1/users?status=ACTIVE',
    );
    expect(upstreamHeader(response, 'authorization')).toBe('Bearer application-access-token');
    expect(upstreamHeader(response, 'cookie')).toBe(
      '__Host-tbpsr_refresh=refresh-cookie; __Host-tbpsr_csrf=csrf-cookie',
    );
    expect(upstreamHeader(response, 'x-csrf-token')).toBe('csrf-cookie');
    expect(upstreamHeader(response, 'x-company-id')).toBe('10000000-0000-4000-8000-000000000001');
    expect(upstreamHeader(response, 'idempotency-key')).toBe('command-key');
    expect(upstreamHeader(response, 'if-match')).toBe('"v7"');
    expect(upstreamHeader(response, 'x-tbpsr-routed-host')).toBe('operations.staging.example');
    expect(upstreamHeader(response, 'x-serverless-authorization')).toBeNull();
    expect(upstreamHeader(response, 'metadata-flavor')).toBeNull();
    expect(upstreamHeader(response, 'x-goog-user-project')).toBeNull();
    expect(identityTokenProvider.getToken).not.toHaveBeenCalled();
  });

  it('keeps application auth and adds only the server-generated Cloud Run identity token', async () => {
    const identityTokenProvider = {
      getToken: vi
        .fn<CloudRunIdentityTokenProvider['getToken']>()
        .mockResolvedValue('google.id.token'),
    };
    const response = await createOperationsProxy({
      loadConfig: () => cloudRunConfig,
      identityTokenProvider,
    })(request());

    expect(identityTokenProvider.getToken).toHaveBeenCalledExactlyOnceWith(
      'https://configured-api-audience.run.app',
    );
    expect(upstreamHeader(response, 'authorization')).toBe('Bearer application-access-token');
    expect(upstreamHeader(response, 'x-serverless-authorization')).toBe('Bearer google.id.token');
    expect(response.headers.get('x-serverless-authorization')).toBeNull();
    expect(upstreamHeader(response, 'cookie')).toBe(
      '__Host-tbpsr_refresh=refresh-cookie; __Host-tbpsr_csrf=csrf-cookie',
    );
    expect(upstreamHeader(response, 'x-csrf-token')).toBe('csrf-cookie');
    expect(upstreamHeader(response, 'x-company-id')).toBe('10000000-0000-4000-8000-000000000001');
    expect(upstreamHeader(response, 'idempotency-key')).toBe('command-key');
    expect(upstreamHeader(response, 'if-match')).toBe('"v7"');
    expect(upstreamHeader(response, 'x-tbpsr-routed-host')).toBe('operations.staging.example');
  });

  it('requests the ID token for the configured audience through Google ADC', async () => {
    const fetchIdToken = vi.fn().mockResolvedValue('google.id.token');
    const getIdTokenClient = vi.fn().mockResolvedValue({
      idTokenProvider: { fetchIdToken },
    });
    const provider = new GoogleCloudRunIdentityTokenProvider({ getIdTokenClient });

    await expect(provider.getToken('https://configured-api-audience.run.app')).resolves.toBe(
      'google.id.token',
    );
    expect(getIdTokenClient).toHaveBeenCalledExactlyOnceWith(
      'https://configured-api-audience.run.app',
    );
    expect(fetchIdToken).toHaveBeenCalledExactlyOnceWith('https://configured-api-audience.run.app');
  });

  it('fails closed with a sanitized response when token acquisition fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const response = await createOperationsProxy({
      loadConfig: () => cloudRunConfig,
      identityTokenProvider: {
        getToken: vi.fn().mockRejectedValue(new Error('credential internals secret-token')),
      },
    })(request());

    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toBe('API dependency is unavailable');
    expect(body).not.toContain('credential');
    expect(body).not.toContain('secret-token');
    expect(response.headers.get('x-middleware-rewrite')).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('fails closed on invalid runtime configuration without exposing details', async () => {
    const response = await createOperationsProxy({
      loadConfig: () => {
        throw new Error('INTERNAL_API_BASE contained a private value');
      },
    })(request());

    expect(response.status).toBe(503);
    await expect(response.text()).resolves.toBe('API dependency is unavailable');
  });
});

// DEMO-ONLINE-2: Vercel demo, API embedded in this deployment.
describe('operations-web proxy, embedded API (staging demo)', () => {
  it('passes the request on with the routed host and proxy key, never the browser copies', async () => {
    const env = { TOKEN_HMAC_KEY_BASE64: Buffer.alloc(32, 7).toString('base64') };
    const previous = process.env.TOKEN_HMAC_KEY_BASE64;
    process.env.TOKEN_HMAC_KEY_BASE64 = env.TOKEN_HMAC_KEY_BASE64;
    try {
      const response = await createOperationsProxy({
        loadConfig: () =>
          ({ internalApiBase: undefined, apiAuthentication: { mode: 'EMBEDDED' } }) as const,
      })(request({ 'x-tbpsr-embedded-key': 'forged-by-browser' }));
      expect(response.status).toBe(200);
      expect(response.headers.get('x-middleware-rewrite')).toBeNull();
      expect(upstreamHeader(response, 'x-tbpsr-routed-host')).toBe('operations.staging.example');
      expect(upstreamHeader(response, 'x-tbpsr-embedded-key')).toBe(embeddedProxyKey(env));
      expect(upstreamHeader(response, 'x-serverless-authorization')).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.TOKEN_HMAC_KEY_BASE64;
      else process.env.TOKEN_HMAC_KEY_BASE64 = previous;
    }
  });

  it('answers 503 when the deployment has no token key to derive the proxy key', async () => {
    const previous = process.env.TOKEN_HMAC_KEY_BASE64;
    delete process.env.TOKEN_HMAC_KEY_BASE64;
    try {
      const response = await createOperationsProxy({
        loadConfig: () =>
          ({ internalApiBase: undefined, apiAuthentication: { mode: 'EMBEDDED' } }) as const,
      })(request());
      expect(response.status).toBe(503);
    } finally {
      if (previous !== undefined) process.env.TOKEN_HMAC_KEY_BASE64 = previous;
    }
  });
});
