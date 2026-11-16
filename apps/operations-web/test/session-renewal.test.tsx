// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Protected } from '../app/components/protected';
import { apiRequest, refreshAccessToken } from '../app/lib/api';
import { Providers, useSession, type SessionProfile } from '../app/providers';
import SelectContextPage from '../app/select-context/page';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), usePathname: () => '/' }));

const profile: SessionProfile = {
  user: { id: 'user', username: 'admin-local', account_status: 'ACTIVE', mfa_enabled: false },
  permissions: ['admin.user.read'],
  roles: [],
  effective_scopes: [],
  session: {
    id: 'session',
    version_no: 1,
    mfa_level: 'NONE',
    context: { company_id: 'company', branch_id: null, warehouse_id: null, counter_id: null },
  },
};

function success(data: unknown): Response {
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

describe('UAT-AUTH-01 / TECH-AC-AUTH-004/007 browser session recovery', () => {
  let session: ReturnType<typeof useSession>;
  let queryClient: QueryClient;
  let rotate: () => Promise<Response>;
  let renewalCount: number;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  function Probe() {
    session = useSession();
    queryClient = useQueryClient();
    return <span data-testid="session-status">{session.status}</span>;
  }

  beforeEach(() => {
    replace.mockReset();
    renewalCount = 0;
    localStorage.clear();
    sessionStorage.clear();
    vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Host-tbpsr_csrf=csrf-value');
    rotate = () => Promise.resolve(success({ access_token: 'renewed-token' }));
    fetchMock = vi.fn<typeof fetch>().mockImplementation((path, init) => {
      if (path === '/api/v1/auth/refresh') {
        renewalCount++;
        return renewalCount === 1
          ? Promise.resolve(success({ access_token: 'initial-token' }))
          : rotate();
      }
      const token = new Headers(init?.headers).get('Authorization');
      if (path === '/api/v1/me') {
        return Promise.resolve(
          success({
            ...profile,
            session: { ...profile.session, version_no: token === 'Bearer initial-token' ? 1 : 2 },
          }),
        );
      }
      if (path === '/api/v1/auth/logout')
        return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(
        token === 'Bearer initial-token' ? failure() : success([{ id: 'operator' }]),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    cleanup();
    await act(() => Promise.resolve());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mount() {
    render(
      <Providers>
        <Probe />
        <Protected>
          <span>Protected content</span>
        </Protected>
      </Providers>,
    );
    await waitFor(() => expect(session.status).toBe('authenticated'));
  }

  it('A: renews the central memory token and reloads authoritative session version', async () => {
    await mount();
    await act(async () => {
      await apiRequest('/api/v1/users', { accessToken: session.accessToken! });
    });
    expect(session.accessToken).toBe('renewed-token');
    expect(session.profile?.session.version_no).toBe(2);
    expect(session.status).toBe('authenticated');
    expect(renewalCount).toBe(2); // Bootstrap plus one expiration recovery.
    await apiRequest('/api/v1/users', { accessToken: 'initial-token' });
    expect(new Headers(fetchMock.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
      'Bearer renewed-token',
    );
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('B: React StrictMode bootstrap does not rotate the refresh cookie twice', async () => {
    render(
      <StrictMode>
        <Providers>
          <Probe />
        </Providers>
      </StrictMode>,
    );
    await waitFor(() => expect(session.status).toBe('authenticated'));
    expect(renewalCount).toBe(1);
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/me')).toHaveLength(1);
  });

  it('clears a session revoked before the refreshed profile loads without another rotation', async () => {
    await mount();
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) =>
      path === '/api/v1/me' &&
      new Headers(init?.headers).get('Authorization') === 'Bearer renewed-token'
        ? Promise.resolve(failure('AUTH_SESSION_REVOKED'))
        : baseFetch(path, init),
    );
    await act(async () => {
      await expect(
        apiRequest('/api/v1/users', { accessToken: session.accessToken! }),
      ).rejects.toMatchObject({ code: 'AUTH_SESSION_REVOKED' });
    });
    expect(session.status).toBe('anonymous');
    expect(session.accessToken).toBeNull();
    expect(session.profile).toBeNull();
    expect(renewalCount).toBe(2);
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/users')).toHaveLength(1);
  });

  it('preserves ordinary logout cookie/CSRF transport and anonymous cleanup', async () => {
    await mount();
    queryClient.setQueryData(['private'], { user_id: 'private' });
    await act(() => session.logout());
    expect(session.status).toBe('anonymous');
    expect(session.accessToken).toBeNull();
    expect(session.profile).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(renewalCount).toBe(1);
    const [, init] = fetchMock.mock.calls.find(([path]) => path === '/api/v1/auth/logout')!;
    expect(init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(new Headers(init?.headers).get('X-CSRF-Token')).toBe('csrf-value');
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBeTruthy();
  });

  it.each([
    'AUTH_REFRESH_INVALID',
    'AUTH_REFRESH_REUSED',
    'AUTH_SESSION_REVOKED',
    'AUTH_CSRF_FAILED',
  ])(
    'C: %s clears token, profile, queries and mutations and redirects protected pages',
    async (code) => {
      await mount();
      queryClient.setQueryData(['users', 'session'], [{ id: 'private-user' }]);
      queryClient.getMutationCache().build(queryClient, { mutationKey: ['private-command'] });
      rotate = () => Promise.resolve(failure(code, code === 'AUTH_CSRF_FAILED' ? 403 : 401));
      await act(async () => {
        await expect(
          apiRequest('/api/v1/users', { accessToken: session.accessToken! }),
        ).rejects.toMatchObject({ code });
      });
      expect(session.accessToken).toBeNull();
      expect(session.profile).toBeNull();
      expect(session.status).toBe('anonymous');
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
      expect(screen.queryByText('Protected content')).not.toBeInTheDocument();
      expect(renewalCount).toBe(2);
    },
  );

  it('C: React Query does not start another recovery when the once-retried request expires', async () => {
    function UsersQuery() {
      const { accessToken, status } = useSession();
      const users = useQuery({
        queryKey: ['users'],
        enabled: status === 'authenticated',
        queryFn: () => apiRequest('/api/v1/users', { accessToken: accessToken! }),
      });
      return <span>{users.isError ? 'Users failed' : 'Users pending'}</span>;
    }
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) =>
      path === '/api/v1/users' ? Promise.resolve(failure()) : baseFetch(path, init),
    );
    render(
      <Providers>
        <Probe />
        <UsersQuery />
      </Providers>,
    );
    expect(await screen.findByText('Users failed')).toBeInTheDocument();
    expect(renewalCount).toBe(2);
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/users')).toHaveLength(2);
  });

  it('F / AUTH-06: accepts the context replacement token and uses it for future requests', async () => {
    await mount();
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) =>
      path === '/api/v1/me/context'
        ? Promise.resolve(success({ access_token: 'context-token' }))
        : baseFetch(path, init),
    );
    await act(async () => {
      await session.selectContext({
        company_id: 'company',
        branch_id: 'branch',
        warehouse_id: null,
        counter_id: null,
      });
    });
    expect(session.accessToken).toBe('context-token');
    await apiRequest('/api/v1/users', { accessToken: session.accessToken! });
    expect(new Headers(fetchMock.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
      'Bearer context-token',
    );
    expect(renewalCount).toBe(1);
    const calls = fetchMock.mock.calls.length;
    await expect(
      apiRequest('/api/v1/users', { accessToken: 'initial-token' }),
    ).rejects.toMatchObject({
      code: 'AUTH_SESSION_CHANGED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it('AUDIT-P1: logout and login create a new command identity even for the same user/company/body', async () => {
    await mount();
    const keys: string[] = [];
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) => {
      if (path === '/api/v1/users' && init?.method === 'POST') {
        keys.push(new Headers(init.headers).get('Idempotency-Key')!);
        return Promise.reject(new Error('unknown command result'));
      }
      return baseFetch(path, init);
    });
    const send = () =>
      apiRequest('/api/v1/users', {
        method: 'POST',
        accessToken: session.accessToken!,
        companyId: 'company',
        idempotent: true,
        body: { username: 'same-logical-body' },
      });
    await expect(send()).rejects.toThrow('unknown command result');
    await act(() => session.logout());
    await act(() => session.setAccessToken('login-b-token'));
    await expect(send()).rejects.toThrow('unknown command result');
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it.each(['same', 'different'])(
    'AUDIT-P1: command identity follows the %s operational context, not token/context generations',
    async (scope) => {
      await mount();
      const choice = { ...profile.session.context, branch_id: scope === 'same' ? null : 'branch' };
      const keys: string[] = [];
      const baseFetch = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((path, init) => {
        if (path === '/api/v1/users' && init?.method === 'POST') {
          keys.push(new Headers(init.headers).get('Idempotency-Key')!);
          return Promise.reject(new Error('unknown command result'));
        }
        if (path === '/api/v1/me/context')
          return Promise.resolve(success({ access_token: 'context-token' }));
        if (
          path === '/api/v1/me' &&
          new Headers(init?.headers).get('Authorization') === 'Bearer context-token'
        ) {
          return Promise.resolve(
            success({
              ...profile,
              session: { ...profile.session, version_no: 2, context: choice },
            }),
          );
        }
        return baseFetch(path, init);
      });
      const send = () =>
        apiRequest('/api/v1/users', {
          method: 'POST',
          accessToken: session.accessToken!,
          companyId: 'company',
          idempotent: true,
          body: { username: 'same-body' },
        });
      await expect(send()).rejects.toThrow('unknown command result');
      await act(() => session.selectContext(choice));
      await expect(send()).rejects.toThrow('unknown command result');
      expect(keys).toHaveLength(2);
      if (scope === 'same') expect(keys[1]).toBe(keys[0]);
      else expect(keys[1]).not.toBe(keys[0]);
    },
  );

  it('AUDIT-P2-CONTEXT: the page retries expiration once with matching refreshed OCC versions', async () => {
    const user = userEvent.setup();
    const choice = {
      company_id: 'company',
      branch_id: 'branch',
      warehouse_id: null,
      counter_id: null,
    };
    const commands: Array<{ version: number; headers: Headers; body: Record<string, unknown> }> =
      [];
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) => {
      if (path === '/api/v1/me/contexts')
        return Promise.resolve(
          success({
            companies: [{ id: 'company', code: 'C', name: 'Company' }],
            branches: [{ id: 'branch', code: 'B', name: 'Branch' }],
            warehouses: [],
            counters: [],
            combinations: [choice],
          }),
        );
      if (path === '/api/v1/me/context') {
        expect(typeof init?.body).toBe('string');
        const body = JSON.parse(init?.body as string) as Record<string, unknown>;
        const headers = new Headers(init?.headers);
        const version = Number(body.expected_version);
        commands.push({ version, headers, body });
        if (headers.get('Authorization') === 'Bearer initial-token')
          return Promise.resolve(failure());
        if (version !== 2 || headers.get('If-Match') !== '"v2"')
          return Promise.resolve(failure('VERSION_CONFLICT', 409));
        return Promise.resolve(success({ access_token: 'context-token' }));
      }
      if (
        path === '/api/v1/me' &&
        new Headers(init?.headers).get('Authorization') === 'Bearer context-token'
      ) {
        return Promise.resolve(
          success({ ...profile, session: { ...profile.session, version_no: 3, context: choice } }),
        );
      }
      return baseFetch(path, init);
    });
    render(
      <Providers>
        <Probe />
        <SelectContextPage />
      </Providers>,
    );
    await screen.findByText('Branch');
    await user.click(screen.getByRole('button', { name: 'Lanjutkan' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(commands).toHaveLength(2);
    expect(commands[0]?.version).toBe(1);
    expect(commands[0]?.headers.get('If-Match')).toBe('"v1"');
    expect(commands[1]?.version).toBe(2);
    expect(commands[1]?.headers.get('If-Match')).toBe('"v2"');
    expect(commands[1]?.headers.get('Idempotency-Key')).toBe(
      commands[0]?.headers.get('Idempotency-Key'),
    );
    expect(commands[1]?.body).toEqual({ ...choice, expected_version: 2 });
    expect(session.accessToken).toBe('context-token');
    expect(session.profile?.session.version_no).toBe(3);
    expect(renewalCount).toBe(2);
  });

  it.each(['VERSION_CONFLICT', 'AUTH_ACCESS_TOKEN_EXPIRED'])(
    'AUDIT-P2-CONTEXT: a retried command returning %s is surfaced without a third attempt',
    async (code) => {
      await mount();
      let commands = 0;
      const baseFetch = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((path, init) => {
        if (path !== '/api/v1/me/context') return baseFetch(path, init);
        commands++;
        return Promise.resolve(
          commands === 1 ? failure() : failure(code, code === 'VERSION_CONFLICT' ? 409 : 401),
        );
      });
      await act(async () => {
        await expect(
          session.selectContext({
            company_id: 'company',
            branch_id: 'branch',
            warehouse_id: null,
            counter_id: null,
          }),
        ).rejects.toMatchObject({ code });
      });
      expect(commands).toBe(2);
      expect(renewalCount).toBe(2);
    },
  );

  it('AUDIT-P2-PROFILE: old /me completing after refreshed /me cannot overwrite the profile', async () => {
    await mount();
    const stale = deferred<Response>();
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) =>
      path === '/api/v1/me' &&
      new Headers(init?.headers).get('Authorization') === 'Bearer initial-token'
        ? stale.promise
        : baseFetch(path, init),
    );
    let oldProfile!: Promise<void>;
    act(() => {
      oldProfile = session.refreshProfile();
    });
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/me')).toHaveLength(2),
    );
    await act(async () => {
      await apiRequest('/api/v1/users', { accessToken: session.accessToken! });
    });
    expect(session.profile?.session.version_no).toBe(2);
    await act(async () => {
      stale.resolve(success({ ...profile, user: { ...profile.user, username: 'stale-user' } }));
      await oldProfile;
    });
    expect(session.accessToken).toBe('renewed-token');
    expect(session.profile?.session.version_no).toBe(2);
    expect(session.profile?.user.username).toBe('admin-local');
    expect(session.status).toBe('authenticated');
  });

  it.each(['context', 'login', 'logout'])(
    'AUDIT-P2-PROFILE: a %s generation transition discards an older /me result',
    async (transition) => {
      await mount();
      const stale = deferred<Response>();
      const baseFetch = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((path, init) => {
        if (
          path === '/api/v1/me' &&
          new Headers(init?.headers).get('Authorization') === 'Bearer initial-token'
        )
          return stale.promise;
        if (path === '/api/v1/me/context')
          return Promise.resolve(success({ access_token: 'context-token' }));
        return baseFetch(path, init);
      });
      let oldProfile!: Promise<void>;
      act(() => {
        oldProfile = session.refreshProfile();
      });
      const ignored = expect(oldProfile).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
      await waitFor(() =>
        expect(fetchMock.mock.calls.filter(([path]) => path === '/api/v1/me')).toHaveLength(2),
      );
      await act(async () => {
        if (transition === 'context')
          await session.selectContext({
            company_id: 'company',
            branch_id: 'branch',
            warehouse_id: null,
            counter_id: null,
          });
        else if (transition === 'login') await session.setAccessToken('login-b-token');
        else await session.logout();
      });
      const expected = {
        token: session.accessToken,
        profile: session.profile,
        status: session.status,
      };
      await act(async () => {
        stale.resolve(success({ ...profile, user: { ...profile.user, username: 'stale-user' } }));
        await ignored;
      });
      expect({
        token: session.accessToken,
        profile: session.profile,
        status: session.status,
      }).toEqual(expected);
    },
  );

  it('AUDIT-P2-CONTEXT: an overlapping profile read cannot release refresh with an obsolete OCC version', async () => {
    await mount();
    const first = deferred<Response>();
    const overlapping = deferred<Response>();
    let freshReads = 0;
    const baseFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((path, init) => {
      const headers = new Headers(init?.headers);
      if (path === '/api/v1/me' && headers.get('Authorization') === 'Bearer renewed-token') {
        freshReads++;
        return freshReads === 1 ? first.promise : overlapping.promise;
      }
      if (path === '/api/v1/me/context') {
        if (headers.get('Authorization') === 'Bearer initial-token')
          return Promise.resolve(failure());
        expect(typeof init?.body).toBe('string');
        const body = JSON.parse(init?.body as string) as { expected_version: number };
        return Promise.resolve(
          body.expected_version === 2 && headers.get('If-Match') === '"v2"'
            ? success({ access_token: 'context-token' })
            : failure('VERSION_CONFLICT', 409),
        );
      }
      return baseFetch(path, init);
    });
    let selection!: Promise<void>;
    act(() => {
      selection = session.selectContext({
        company_id: 'company',
        branch_id: 'branch',
        warehouse_id: null,
        counter_id: null,
      });
    });
    const selected = expect(selection).resolves.toBeUndefined();
    await waitFor(() => expect(freshReads).toBe(1));
    let read!: Promise<void>;
    act(() => {
      read = session.refreshProfile();
    });
    const ignored = expect(read).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    await waitFor(() => expect(freshReads).toBe(2));
    await act(async () => {
      first.resolve(success({ ...profile, session: { ...profile.session, version_no: 2 } }));
      await selected;
    });
    expect(session.accessToken).toBe('context-token');
    await act(async () => {
      overlapping.resolve(success(profile));
      await ignored;
    });
    expect(session.accessToken).toBe('context-token');
  });

  it.each(['success', 'failure'])(
    'AUDIT-P2-LOGOUT: logout A %s cannot clear login B or its React Query data',
    async (outcome) => {
      await mount();
      const logoutResponse = deferred<Response>();
      const secondProfile = {
        ...profile,
        user: { ...profile.user, id: 'user-b', username: 'operator-b' },
        session: { ...profile.session, id: 'session-b' },
      };
      const baseFetch = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((path, init) => {
        if (path === '/api/v1/auth/logout') return logoutResponse.promise;
        if (
          path === '/api/v1/me' &&
          new Headers(init?.headers).get('Authorization') === 'Bearer login-b-token'
        )
          return Promise.resolve(success(secondProfile));
        return baseFetch(path, init);
      });
      let logout!: Promise<void>;
      act(() => {
        logout = session.logout();
      });
      const completed =
        outcome === 'failure'
          ? expect(logout).rejects.toMatchObject({ code: 'INTERNAL_ERROR' })
          : logout;
      await waitFor(() =>
        expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/auth/logout')).toBe(true),
      );
      await act(() => session.setAccessToken('login-b-token'));
      queryClient.setQueryData(['session-b-private'], { id: 'b-private' });
      expect(session.profile?.session.id).toBe('session-b');
      await act(async () => {
        logoutResponse.resolve(
          outcome === 'failure'
            ? failure('INTERNAL_ERROR', 500)
            : new Response(null, { status: 204 }),
        );
        await completed;
      });
      expect(session.accessToken).toBe('login-b-token');
      expect(session.profile).toEqual(secondProfile);
      expect(session.status).toBe('authenticated');
      expect(queryClient.getQueryData(['session-b-private'])).toEqual({ id: 'b-private' });
      const logoutCall = fetchMock.mock.calls.find(([path]) => path === '/api/v1/auth/logout');
      expect(new Headers(logoutCall?.[1]?.headers).get('Authorization')).toBe(
        'Bearer initial-token',
      );
    },
  );

  it.each(['login', 'mfa/verify'])(
    'AUDIT-P2-LOGOUT: auth/%s cookie issuance waits for the older logout response',
    async (flow) => {
      await mount();
      const logoutResponse = deferred<Response>();
      const baseFetch = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((path, init) => {
        if (path === '/api/v1/auth/logout') return logoutResponse.promise;
        if (path === `/api/v1/auth/${flow}`)
          return Promise.resolve(success({ access_token: 'login-b-token' }));
        return baseFetch(path, init);
      });
      let logout!: Promise<void>;
      act(() => {
        logout = session.logout();
      });
      await waitFor(() =>
        expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/auth/logout')).toBe(true),
      );
      const login = apiRequest<{ access_token: string }>(`/api/v1/auth/${flow}`, {
        method: 'POST',
        idempotent: true,
        body: {},
      }).then((response) => session.setAccessToken(response.data.access_token));
      await act(() => Promise.resolve());
      expect(fetchMock.mock.calls.some(([path]) => path === `/api/v1/auth/${flow}`)).toBe(false);
      await act(async () => {
        logoutResponse.resolve(new Response(null, { status: 204 }));
        await Promise.all([logout, login]);
      });
      expect(session.accessToken).toBe('login-b-token');
      expect(session.status).toBe('authenticated');
    },
  );

  it.each(['login', 'mfa/verify'])(
    'auth/%s cookie issuance also waits for an older refresh rotation',
    async (flow) => {
      await mount();
      const rotation = deferred<Response>();
      rotate = () => rotation.promise;
      const baseFetch = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation((path, init) =>
        path === `/api/v1/auth/${flow}`
          ? Promise.resolve(success({ access_token: 'login-b-token' }))
          : baseFetch(path, init),
      );
      const refresh = refreshAccessToken();
      await waitFor(() => expect(renewalCount).toBe(2));
      const login = apiRequest<{ access_token: string }>(`/api/v1/auth/${flow}`, {
        method: 'POST',
        idempotent: true,
        body: {},
      }).then((response) => session.setAccessToken(response.data.access_token));
      await act(() => Promise.resolve());
      expect(fetchMock.mock.calls.some(([path]) => path === `/api/v1/auth/${flow}`)).toBe(false);
      await act(async () => {
        rotation.resolve(success({ access_token: 'renewed-token' }));
        await Promise.all([refresh, login]);
      });
      expect(session.accessToken).toBe('login-b-token');
      expect(session.status).toBe('authenticated');
    },
  );

  it('a failed old refresh cannot make a newer login anonymous', async () => {
    await mount();
    const rotation = deferred<Response>();
    rotate = () => rotation.promise;
    const request = apiRequest('/api/v1/users', { accessToken: session.accessToken! });
    const failed = expect(request).rejects.toMatchObject({ code: 'AUTH_REFRESH_INVALID' });
    await waitFor(() => expect(renewalCount).toBe(2));
    await act(() => session.setAccessToken('login-b-token'));
    queryClient.setQueryData(['session-b-private'], { id: 'b-private' });
    await act(async () => {
      rotation.resolve(failure('AUTH_REFRESH_INVALID'));
      await failed;
    });
    expect(session.accessToken).toBe('login-b-token');
    expect(session.status).toBe('authenticated');
    expect(queryClient.getQueryData(['session-b-private'])).toEqual({ id: 'b-private' });
  });

  it('TECH-AC-AUTH-004: logout waits for rotation cookies and discards a late refresh result', async () => {
    await mount();
    const rotation = deferred<Response>();
    rotate = () => rotation.promise;
    const pending = apiRequest('/api/v1/users', { accessToken: session.accessToken! });
    const rejected = expect(pending).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' });
    await waitFor(() => expect(renewalCount).toBe(2));
    let logout!: Promise<void>;
    act(() => {
      logout = session.logout();
    });
    expect(session.status).toBe('anonymous');
    expect(fetchMock.mock.calls.some(([path]) => path === '/api/v1/auth/logout')).toBe(false);
    await act(async () => {
      rotation.resolve(success({ access_token: 'obsolete-token' }));
      await Promise.all([logout, rejected]);
    });
    expect(session.accessToken).toBeNull();
    expect(session.profile).toBeNull();
    expect(session.status).toBe('anonymous');
    const logoutCall = fetchMock.mock.calls.find(([path]) => path === '/api/v1/auth/logout');
    expect(logoutCall?.[1]).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(new Headers(logoutCall?.[1]?.headers).get('X-CSRF-Token')).toBe('csrf-value');
    expect(renewalCount).toBe(2);
  });
});
