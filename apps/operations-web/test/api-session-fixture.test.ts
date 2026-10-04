// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, contextIdentityFor } from '../app/lib/api';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const profile = {
  permissions: ['inventory.adjustment.post'],
  session: {
    version_no: 1,
    context: { company_id: 'company', branch_id: null, warehouse_id: null, counter_id: null },
  },
};

function success(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: { request_id: 'request' } }), { status: 200 });
}

describe('UAT-AUTH-01 authenticated UI session fixture', () => {
  let fixture: ReturnType<typeof bindAuthenticatedApiSession> | undefined;

  afterEach(() => {
    fixture?.dispose();
    fixture = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('binds stable authority and leaves authenticated commands fail-closed after disposal', async () => {
    const state = { accessToken: 'ui-token', profile };
    fixture = bindAuthenticatedApiSession(state);
    const initial = fixture.recovery.snapshot();
    expect(fixture.recovery.snapshot()).toBe(initial);
    expect(initial).toEqual({
      accessToken: state.accessToken,
      authBoundary: initial.authBoundary,
      contextIdentity: contextIdentityFor(profile.session.context),
      contextRevision: 0,
      revision: 1,
    });
    expect(initial.authBoundary).toBeTruthy();
    expect(fixture.recovery.recognizesToken('another-session')).toBe(false);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(success({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const command = () =>
      apiRequest('/api/v1/stock-adjustments/draft/post', {
        accessToken: state.accessToken,
        method: 'POST',
        idempotent: true,
        body: { expected_version: 1 },
      });
    await expect(command()).resolves.toMatchObject({ data: { ok: true } });
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Idempotency-Key')).toBeTruthy();
    fixture.dispose();
    fixture.dispose();
    await expect(command()).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fixture = bindAuthenticatedApiSession(state);
    expect(fixture.recovery.snapshot().authBoundary).not.toBe(initial.authBoundary);
  });

  it('renews through the real transport and preserves command identity, CSRF, and OCC on retry', async () => {
    const state = { accessToken: 'expired-token', profile };
    fixture = bindAuthenticatedApiSession(state);
    const initial = fixture.recovery.snapshot();
    const refreshedProfile = { ...profile, session: { ...profile.session, version_no: 2 } };
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Host-tbpsr_csrf=csrf-value');
    const requests: RequestInit[] = [];
    const responses = [
      new Response(JSON.stringify({ error: { code: 'AUTH_ACCESS_TOKEN_EXPIRED' } }), {
        status: 401,
      }),
      success({ access_token: 'renewed-token' }),
      success(refreshedProfile),
      success({ posted: true }),
    ];
    const fetchMock = vi.fn<typeof fetch>().mockImplementation((_path, init) => {
      // The transport updates headers in place; retain what each fetch actually received.
      requests.push({ ...init, headers: new Headers(init?.headers) });
      return Promise.resolve(responses.shift()!);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiRequest('/api/v1/stock-adjustments/draft/post', {
        method: 'POST',
        accessToken: state.accessToken,
        companyId: 'company',
        idempotent: true,
        csrf: true,
        expectedVersion: 7,
        body: { expected_version: 7 },
      }),
    ).resolves.toMatchObject({ data: { posted: true } });
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/v1/stock-adjustments/draft/post',
      '/api/v1/auth/refresh',
      '/api/v1/me',
      '/api/v1/stock-adjustments/draft/post',
    ]);
    const first = requests[0];
    const retry = requests[3];
    const headers = new Headers(retry?.headers);
    expect(new Headers(first?.headers).get('Authorization')).toBe('Bearer expired-token');
    expect(headers.get('Authorization')).toBe('Bearer renewed-token');
    expect(headers.get('Idempotency-Key')).toBeTruthy();
    expect(headers.get('Idempotency-Key')).toBe(new Headers(first?.headers).get('Idempotency-Key'));
    expect(headers.get('X-CSRF-Token')).toBe('csrf-value');
    expect(headers.get('If-Match')).toBe('"v7"');
    expect(headers.get('X-Company-Id')).toBe('company');
    expect(retry?.body).toBe(first?.body);
    expect(retry?.credentials).toBe('include');
    const refreshHeaders = new Headers(requests[1]?.headers);
    expect(refreshHeaders.get('Idempotency-Key')).toBeTruthy();
    expect(refreshHeaders.get('X-CSRF-Token')).toBe('csrf-value');
    expect(requests[1]?.credentials).toBe('include');
    expect(new Headers(requests[2]?.headers).get('Authorization')).toBe('Bearer renewed-token');
    expect(fixture.recovery.snapshot()).toEqual({
      ...initial,
      accessToken: 'renewed-token',
      revision: 2,
    });
    expect(fixture.recovery.recognizesToken('expired-token')).toBe(true);
    expect(fixture.recovery.recognizesToken('renewed-token')).toBe(true);
    expect(state).toEqual({ accessToken: 'renewed-token', profile: refreshedProfile });
  });

  it('clears the mock and API authority together, invalidating all accepted tokens', async () => {
    const state: { accessToken: string | null; profile: typeof profile | null } = {
      accessToken: 'ui-token',
      profile,
    };
    fixture = bindAuthenticatedApiSession(state);
    const initial = fixture.recovery.snapshot();
    fixture.recovery.clear();
    expect(state).toEqual({ accessToken: null, profile: null });
    expect(fixture.recovery.snapshot()).toMatchObject({
      accessToken: null,
      contextIdentity: 'unselected',
      contextRevision: 0,
      revision: initial.revision + 1,
    });
    expect(fixture.recovery.snapshot().authBoundary).not.toBe(initial.authBoundary);
    expect(fixture.recovery.recognizesToken('ui-token')).toBe(false);
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      apiRequest('/api/v1/stock-adjustments', {
        accessToken: 'ui-token',
        method: 'POST',
        idempotent: true,
      }),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(fetchMock).not.toHaveBeenCalled();
    fixture.dispose();
    expect(state).toEqual({ accessToken: 'ui-token', profile });
  });
});
