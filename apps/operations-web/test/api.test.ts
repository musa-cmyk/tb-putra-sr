import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiRequest,
  bindApiSession,
  clearPendingCommands,
  refreshAccessToken,
  type ApiSessionSnapshot,
} from '../app/lib/api';

describe('operations API idempotency transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reuses the same command key after an ambiguous failure and releases it after success', async () => {
    const seen: string[] = [];
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementationOnce((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.reject(new Error('connection reset'));
      })
      .mockImplementationOnce((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: { id: 'first' },
              meta: { request_id: crypto.randomUUID(), server_time: new Date().toISOString() },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      })
      .mockImplementationOnce((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: { id: 'second' },
              meta: { request_id: crypto.randomUUID(), server_time: new Date().toISOString() },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      });
    vi.stubGlobal('fetch', fetchMock);

    const command = () =>
      apiRequest<{ id: string }>('/api/v1/users', {
        method: 'POST',
        idempotent: true,
        body: { username: 'operator' },
      });
    await expect(command()).rejects.toThrow('connection reset');
    await expect(command()).resolves.toMatchObject({ data: { id: 'first' } });
    await expect(command()).resolves.toMatchObject({ data: { id: 'second' } });

    expect(seen[0]).toBeTruthy();
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).not.toBe(seen[1]);
  });

  it('does not carry an ambiguous command key across authenticated sessions', async () => {
    let state: ApiSessionSnapshot = {
      accessToken: 'session-a',
      authBoundary: crypto.randomUUID(),
      contextIdentity: 'context-a',
      contextRevision: 0,
      revision: 1,
    };
    const unbind = bindApiSession({
      snapshot: () => state,
      recognizesToken: (token) => token === state.accessToken,
      acceptRefreshedToken: () => Promise.resolve(),
      clear: () => undefined,
    });
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((_input, init) => {
        seen.push(new Headers(init?.headers).get('Idempotency-Key') ?? '');
        return Promise.reject(new Error('connection reset'));
      }),
    );
    const send = (accessToken: string) =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken,
        companyId: '10000000-0000-4000-8000-000000000001',
        idempotent: true,
        body: { username: 'operator' },
      });

    try {
      await expect(send('session-a')).rejects.toThrow('connection reset');
      clearPendingCommands(state.authBoundary);
      state = {
        ...state,
        accessToken: 'session-b',
        authBoundary: crypto.randomUUID(),
        revision: 2,
      };
      await expect(send('session-b')).rejects.toThrow('connection reset');
      expect(seen[0]).toBeTruthy();
      expect(seen[1]).not.toBe(seen[0]);
    } finally {
      clearPendingCommands(state.authBoundary);
      unbind();
    }
  });
});

function success(data: unknown = { ok: true }): Response {
  return new Response(
    JSON.stringify({ data, meta: { request_id: 'request', server_time: '2026-10-04' } }),
    { status: 200 },
  );
}

function failure(code = 'AUTH_ACCESS_TOKEN_EXPIRED', status = 401): Response {
  return new Response(JSON.stringify({ error: { code, message: code } }), { status });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('UAT-AUTH-01 / AUTH-02 automatic renewal transport', () => {
  let state: ApiSessionSnapshot;
  let unbind: () => void;
  const clear = vi.fn();
  const accept = vi.fn();

  beforeEach(() => {
    state = {
      accessToken: 'expired-token',
      authBoundary: crypto.randomUUID(),
      contextIdentity: 'context-a',
      contextRevision: 0,
      revision: 1,
    };
    vi.stubGlobal('document', { cookie: '__Host-tbpsr_csrf=csrf%2Dvalue' });
    clear.mockReset().mockImplementation(() => {
      clearPendingCommands(state.authBoundary);
      state = {
        ...state,
        accessToken: null,
        authBoundary: crypto.randomUUID(),
        revision: state.revision + 1,
      };
    });
    accept.mockReset().mockImplementation((token: string) => {
      state = { ...state, accessToken: token, revision: state.revision + 1 };
      return Promise.resolve();
    });
    unbind = bindApiSession({
      snapshot: () => state,
      recognizesToken: (token) => token === 'expired-token' || token === state.accessToken,
      acceptRefreshedToken: accept,
      clear,
    });
  });

  afterEach(() => {
    clearPendingCommands(state.authBoundary);
    unbind();
    vi.unstubAllGlobals();
  });

  it('A: renews with cookie/CSRF transport and retries the identical command once', async () => {
    const requests: Array<{ path: unknown; init: RequestInit; headers: Headers }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((path, init) => {
        requests.push({ path, init: { ...init }, headers: new Headers(init?.headers) });
        return Promise.resolve(
          requests.length === 1
            ? failure()
            : requests.length === 2
              ? success({ access_token: 'renewed-token' })
              : success(),
        );
      }),
    );

    await expect(
      apiRequest('/api/v1/users/operator', {
        method: 'PATCH',
        accessToken: 'expired-token',
        companyId: 'company',
        expectedVersion: 7,
        idempotent: true,
        body: { name: 'Operator', expected_version: 7 },
        csrf: true,
      }),
    ).resolves.toMatchObject({ data: { ok: true } });

    const [original, refresh, retry] = requests;
    expect(requests).toHaveLength(3);
    expect(refresh?.path).toBe('/api/v1/auth/refresh');
    expect(refresh?.init).toMatchObject({ method: 'POST', credentials: 'include', body: '{}' });
    expect(refresh?.headers.get('X-CSRF-Token')).toBe('csrf-value');
    expect(refresh?.headers.get('Authorization')).toBeNull();
    expect(refresh?.headers.get('Idempotency-Key')).toBeTruthy();
    expect(retry?.path).toBe(original?.path);
    expect(retry?.init.method).toBe(original?.init.method);
    expect(retry?.init.body).toBe(original?.init.body);
    expect(retry?.init.credentials).toBe('include');
    expect(original?.headers.get('Authorization')).toBe('Bearer expired-token');
    expect(retry?.headers.get('Authorization')).toBe('Bearer renewed-token');
    for (const header of [
      'X-Company-Id',
      'Idempotency-Key',
      'If-Match',
      'Content-Type',
      'Accept',
      'X-CSRF-Token',
    ]) {
      expect(retry?.headers.get(header)).toBe(original?.headers.get(header));
    }
    expect(accept).toHaveBeenCalledExactlyOnceWith('renewed-token');
    expect(clear).not.toHaveBeenCalled();
  });

  it('B: concurrent expired requests and bootstrap share exactly one rotation', async () => {
    const rotation = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((path, init) => {
      if (path === '/api/v1/auth/refresh') return rotation.promise;
      return Promise.resolve(
        new Headers(init?.headers).get('Authorization') === 'Bearer expired-token'
          ? failure()
          : success(),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const requests = ['/api/v1/users', '/api/v1/roles', '/api/v1/permissions'].map((path) =>
      apiRequest(path, { accessToken: 'expired-token' }),
    );
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/refresh', expect.anything()),
    );
    const bootstrap = refreshAccessToken();
    rotation.resolve(success({ access_token: 'renewed-token' }));
    await Promise.all([...requests, bootstrap]);
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/auth/refresh')).toHaveLength(
      1,
    );
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(accept).toHaveBeenCalledTimes(1);
  });

  it('B: a delayed expired response after rotation reuses the new token', async () => {
    const late = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((path, init) => {
      if (path === '/api/v1/auth/refresh')
        return Promise.resolve(success({ access_token: 'renewed-token' }));
      if (new Headers(init?.headers).get('Authorization') === 'Bearer renewed-token')
        return Promise.resolve(success());
      return path === '/api/v1/roles' ? late.promise : Promise.resolve(failure());
    });
    vi.stubGlobal('fetch', fetchMock);
    const delayed = apiRequest('/api/v1/roles', { accessToken: 'expired-token' });
    await apiRequest('/api/v1/users', { accessToken: 'expired-token' });
    late.resolve(failure());
    await delayed;
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/auth/refresh')).toHaveLength(
      1,
    );
  });

  it.each([
    'AUTH_REFRESH_INVALID',
    'AUTH_REFRESH_REUSED',
    'AUTH_SESSION_REVOKED',
    'AUTH_CSRF_FAILED',
  ])('C: %s clears authentication once, including delayed expired requests', async (code) => {
    const late = deferred<Response>();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation((path) =>
        path === '/api/v1/auth/refresh'
          ? Promise.resolve(failure(code, code === 'AUTH_CSRF_FAILED' ? 403 : 401))
          : path === '/api/v1/roles'
            ? late.promise
            : Promise.resolve(failure()),
      );
    vi.stubGlobal('fetch', fetchMock);
    const delayed = apiRequest('/api/v1/roles', { accessToken: 'expired-token' });
    const delayedResult = expect(delayed).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    await expect(
      apiRequest('/api/v1/users', { accessToken: 'expired-token' }),
    ).rejects.toMatchObject({ code });
    late.resolve(failure());
    await delayedResult;
    expect(state.accessToken).toBeNull();
    expect(clear).toHaveBeenCalledTimes(1);
    await expect(
      apiRequest('/api/v1/permissions', { accessToken: 'expired-token' }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('C / TECH-AC-AUTH-006: missing CSRF fails closed without sending refresh', async () => {
    vi.stubGlobal('document', { cookie: '' });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(failure());
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiRequest('/api/v1/users', { accessToken: 'expired-token' }),
    ).rejects.toMatchObject({ code: 'AUTH_CSRF_FAILED' });
    expect(clear).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['AUTH_SESSION_REVOKED', 401],
    ['AUTHENTICATION_REQUIRED', 401],
    ['FORBIDDEN', 403],
    ['VERSION_CONFLICT', 409],
    ['AUTH_ACCESS_TOKEN_EXPIRED', 403],
    ['INTERNAL_ERROR', 500],
  ])('D: does not refresh non-expiration failures %s / %i', async (code, status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(failure(code, status));
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiRequest('/api/v1/users', { accessToken: 'expired-token' }),
    ).rejects.toMatchObject({ code });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(accept).not.toHaveBeenCalled();
  });

  it.each(['login', 'mfa/verify', 'refresh', 'refresh?attempt=1', 'logout'])(
    'E: auth/%s cannot invoke automatic renewal',
    async (flow) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(failure());
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        apiRequest(`/api/v1/auth/${flow}`, { method: 'POST', accessToken: 'expired-token' }),
      ).rejects.toMatchObject({ code: 'AUTH_ACCESS_TOKEN_EXPIRED' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('retries once even if the replacement token is rejected as expired', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(success({ access_token: 'renewed-token' }))
      .mockResolvedValueOnce(failure());
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiRequest('/api/v1/users', { accessToken: 'expired-token' }),
    ).rejects.toMatchObject({ code: 'AUTH_ACCESS_TOKEN_EXPIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps authority on a transient refresh outage without retrying the command', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(failure())
      .mockRejectedValueOnce(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(apiRequest('/api/v1/users', { accessToken: 'expired-token' })).rejects.toThrow(
      'offline',
    );
    expect(state.accessToken).toBe('expired-token');
    expect(clear).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reuses an ambiguous rotation key on transport retry, then releases it after success', async () => {
    const keys: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((path, init) => {
      if (path !== '/api/v1/auth/refresh') {
        return Promise.resolve(
          new Headers(init?.headers).get('Authorization') === 'Bearer expired-token'
            ? failure()
            : success(),
        );
      }
      keys.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return keys.length === 1
        ? Promise.reject(new Error('response lost'))
        : Promise.resolve(success({ access_token: 'renewed-token' }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const send = () => apiRequest('/api/v1/users', { accessToken: 'expired-token' });
    await expect(send()).rejects.toThrow('response lost');
    await send();
    await refreshAccessToken();
    expect(keys).toHaveLength(3);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('retains the original command key for manual retry if its post-renewal response is lost', async () => {
    const keys: string[] = [];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((path, init) => {
      if (path === '/api/v1/auth/refresh') {
        return Promise.resolve(success({ access_token: 'renewed-token' }));
      }
      keys.push(new Headers(init?.headers).get('Idempotency-Key')!);
      return keys.length === 1
        ? Promise.resolve(failure())
        : keys.length === 2
          ? Promise.reject(new Error('command response lost'))
          : Promise.resolve(success());
    });
    vi.stubGlobal('fetch', fetchMock);
    const send = () =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken: state.accessToken!,
        idempotent: true,
        body: { username: 'operator-after-renewal' },
      });
    await expect(send()).rejects.toThrow('command response lost');
    await send();
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it('AUDIT-P1: an unrelated refresh preserves a lost command key and backend executes once', async () => {
    const keys: string[] = [];
    const executed = new Set<string>();
    let executions = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((path, init) => {
        if (path === '/api/v1/auth/refresh') {
          return Promise.resolve(success({ access_token: 'renewed-token' }));
        }
        if (path === '/api/v1/roles') {
          return Promise.resolve(
            new Headers(init?.headers).get('Authorization') === 'Bearer expired-token'
              ? failure()
              : success(),
          );
        }
        const key = new Headers(init?.headers).get('Idempotency-Key')!;
        keys.push(key);
        if (!executed.has(key)) {
          executed.add(key);
          executions++;
        }
        return keys.length === 1
          ? Promise.reject(new Error('response lost after commit'))
          : Promise.resolve(success());
      }),
    );
    const send = () =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken: state.accessToken!,
        companyId: 'company',
        idempotent: true,
        body: { username: 'audit-command' },
      });
    await expect(send()).rejects.toThrow('response lost after commit');
    await apiRequest('/api/v1/roles', { accessToken: state.accessToken! });
    expect(state.accessToken).toBe('renewed-token');
    await send();
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(executions).toBe(1);
  });

  it('AUDIT-P1: unresolved commands retain identity beyond 128 other pending commands', async () => {
    const keys: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((_path, init) => {
        keys.push(new Headers(init?.headers).get('Idempotency-Key')!);
        return Promise.reject(new Error('unknown result'));
      }),
    );
    const send = (index: number) =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken: state.accessToken!,
        idempotent: true,
        body: { username: `audit-${index}` },
      });
    await expect(send(0)).rejects.toThrow('unknown result');
    for (let index = 1; index <= 129; index++) {
      await expect(send(index)).rejects.toThrow('unknown result');
    }
    await expect(send(0)).rejects.toThrow('unknown result');
    expect(keys.at(-1)).toBe(keys[0]);
  });

  it('AUDIT-P1: late success of an older command cannot release a newer pending command key', async () => {
    const late = deferred<Response>();
    const keys: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation((_path, init) => {
        keys.push(new Headers(init?.headers).get('Idempotency-Key')!);
        return keys.length === 1
          ? late.promise
          : keys.length === 3
            ? Promise.reject(new Error('new command response lost'))
            : Promise.resolve(success());
      }),
    );
    const send = () =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken: state.accessToken!,
        idempotent: true,
        body: { username: 'same-command-shape' },
      });
    const old = send();
    await vi.waitFor(() => expect(keys).toHaveLength(1));
    await send(); // Confirm the first command; a later user action may now get a new key.
    await expect(send()).rejects.toThrow('new command response lost');
    late.resolve(success());
    await old;
    await send();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
    expect(keys[3]).toBe(keys[2]);
  });

  it('F / AUTH-06: a context replacement wins over an in-flight refresh', async () => {
    const rotation = deferred<Response>();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation((path) =>
        path === '/api/v1/auth/refresh' ? rotation.promise : Promise.resolve(failure()),
      );
    vi.stubGlobal('fetch', fetchMock);
    const request = apiRequest('/api/v1/users', { accessToken: 'expired-token' });
    const result = expect(request).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    state = {
      ...state,
      accessToken: 'context-token',
      contextIdentity: 'context-b',
      contextRevision: state.contextRevision + 1,
      revision: state.revision + 1,
    };
    rotation.resolve(success({ access_token: 'obsolete-refresh-token' }));
    await result;
    expect(state.accessToken).toBe('context-token');
    expect(accept).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
