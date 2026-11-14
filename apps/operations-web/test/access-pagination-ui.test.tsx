// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccessAdministrationPage from '../app/admin/access/page';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-admin-token',
  logout: vi.fn(),
  profile: {
    user: { id: '75000000-0000-4000-8000-000000000099' },
    session: {
      id: '75000000-0000-4000-8000-000000000098',
      context: { company_id: '75000000-0000-4000-8000-000000000097' },
    },
    permissions: [
      'admin.user.read',
      'admin.user.deactivate',
      'admin.role.read',
      'admin.permission.read',
      'admin.role_permission.manage',
      'admin.user_role.read',
      'admin.user_scope.read',
      'admin.user_role.assign',
    ],
    roles: [] as Array<{ id: string }>,
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
const userId = (n: number) => `75000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const roleId = (n: number) => `76000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const permissionId = '77000000-0000-4000-8000-000000000001';
function userRow(n: number) {
  return {
    id: userId(n),
    username: `USER-${n}`,
    email: null,
    account_status: 'ACTIVE',
    active: true,
    version_no: 3,
  };
}
function roleRow(n: number) {
  return {
    id: roleId(n),
    code: `ROLE-${n}`,
    name: `Role ${n}`,
    active: true,
    system_role: false,
    version_no: 4,
  };
}
function envelope(data: unknown, cursor: string | null = null) {
  return Promise.resolve(
    new Response(
      JSON.stringify({
        data,
        meta: {
          next_cursor: cursor,
          request_id: 'synthetic',
          server_time: '2026-11-01T00:00:00.000Z',
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    ),
  );
}
function failure() {
  return Promise.resolve(
    new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'PRIVATE_DIAGNOSTIC' } }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }),
  );
}
type Fetcher = (request: Request) => Promise<Response>;
let read: Fetcher;
let requests: Request[];
let client: QueryClient;
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
function defaultRead(request: Request) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.endsWith('/users'))
    return envelope(
      url.searchParams.has('cursor')
        ? [userRow(51)]
        : Array.from({ length: 50 }, (_, i) => userRow(i + 1)),
      url.searchParams.has('cursor') ? null : userId(50),
    );
  if (path.endsWith('/roles') && !path.includes('/users/'))
    return envelope(
      url.searchParams.has('cursor')
        ? [roleRow(51)]
        : Array.from({ length: 50 }, (_, i) => roleRow(i + 1)),
      url.searchParams.has('cursor') ? null : roleId(50),
    );
  if (path.endsWith('/permissions'))
    return envelope([
      {
        id: permissionId,
        code: 'catalog.read',
        module: 'catalog',
        description: 'Synthetic permission',
        sensitive: false,
      },
    ]);
  if (/\/users\/[^/]+\/(roles|scopes)$/.test(path)) return envelope([]);
  const user = /\/users\/([^/]+)$/.exec(path);
  if (user) return envelope({ ...userRow(Number(user[1]!.slice(-12))), version_no: 9 });
  const role = /\/roles\/([^/]+)$/.exec(path);
  if (role)
    return envelope({ ...roleRow(Number(role[1]!.slice(-12))), version_no: 8, permissions: [] });
  return failure();
}
function LocaleControl() {
  const { setLocale } = useLocale();
  return <button onClick={() => setLocale('en-US')}>English test control</button>;
}
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <LocaleProvider>
      <QueryClientProvider client={client}>
        <LocaleControl />
        {children}
      </QueryClientProvider>
    </LocaleProvider>
  );
}
function listRequests(kind: 'users' | 'roles') {
  return requests.filter(
    (request) => new URL(request.url).pathname === `/api/v1/${kind}` && request.method === 'GET',
  );
}
function usersTable() {
  return screen.getByRole('region', { name: 'Tabel pengguna' });
}
async function chooseUser(n: number) {
  const row = await screen.findByText(`USER-${n}`, { selector: 'td' });
  await userEvent.click(within(row.closest('tr')!).getByRole('button', { name: 'Lihat akses' }));
}

beforeEach(() => {
  localStorage.clear();
  requests = [];
  read = defaultRead;
  session.profile.session.context.company_id = '75000000-0000-4000-8000-000000000097';
  session.profile.session.id = '75000000-0000-4000-8000-000000000098';
  session.profile.permissions = [
    'admin.user.read',
    'admin.user.deactivate',
    'admin.role.read',
    'admin.permission.read',
    'admin.role_permission.manage',
    'admin.user_role.read',
    'admin.user_scope.read',
    'admin.user_role.assign',
  ];
  session.logout.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  binding = bindAuthenticatedApiSession(session);
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const request =
      input instanceof Request
        ? input
        : new Request(new URL(String(input), 'http://localhost'), init);
    requests.push(request);
    return request.method === 'GET' ? read(request) : envelope({ id: userId(1) });
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  binding.dispose();
  vi.restoreAllMocks();
});

describe('AC-ADM-01-01 / PRD-ADM-007 / AC-GEN-019 access pagination', () => {
  it('reaches user 51 using the API cursor and returns to the first 50 users', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByText('USER-50', { selector: 'td' });
    expect(within(usersTable()).getAllByRole('row')).toHaveLength(51);
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya Pengguna' }));
    await screen.findByText('USER-51', { selector: 'td' });
    const next = new URL(listRequests('users').at(-1)!.url);
    expect(next.searchParams.get('cursor')).toBe(userId(50));
    expect(next.searchParams.get('limit')).toBe('50');
    expect(screen.getByRole('button', { name: 'Halaman berikutnya Pengguna' })).toBeDisabled();
    expect(listRequests('roles')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Halaman sebelumnya Pengguna' }));
    await screen.findByText('USER-50', { selector: 'td' });
    expect(screen.getByRole('button', { name: 'Halaman sebelumnya Pengguna' })).toBeDisabled();
  });

  it('reaches role 51 and retains the selected role and its permission draft across pages', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /ROLE-1.*Role 1$/s });
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(1));
    await user.click(await screen.findByRole('checkbox', { name: 'ALLOW' }));
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya Peran' }));
    await screen.findByRole('option', { name: /ROLE-51.*Role 51$/s });
    expect(screen.getByLabelText('Pohon izin peran')).toHaveValue(roleId(1));
    expect(screen.getByRole('checkbox', { name: 'ALLOW' })).toBeChecked();
    expect(new URL(listRequests('roles').at(-1)!.url).searchParams.get('cursor')).toBe(roleId(50));
    expect(listRequests('users')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Halaman sebelumnya Peran' }));
    await screen.findByRole('option', { name: /ROLE-50.*Role 50$/s });
    expect(screen.getByRole('checkbox', { name: 'ALLOW' })).toBeChecked();
  });

  it('retains the selected user across pages and uses the canonical detail version for the same target', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(1);
    await screen.findByRole('button', { name: 'Nonaktifkan pengguna terpilih' });
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya Pengguna' }));
    await screen.findByText('USER-51', { selector: 'td' });
    await user.click(screen.getByRole('button', { name: 'Nonaktifkan pengguna terpilih' }));
    await waitFor(() => expect(requests.some((request) => request.method === 'POST')).toBe(true));
    const command = requests.find((request) => request.method === 'POST')!;
    expect(new URL(command.url).pathname).toBe(`/api/v1/users/${userId(1)}/deactivate`);
    await expect(command.clone().json()).resolves.toEqual({ expected_version: 9 });
    expect(command.headers.get('If-Match')).toBe('"v9"');
  });

  it.each(['users', 'roles'] as const)(
    'retries the same failed cursor and allows previous without mixing the other list: %s',
    async (kind) => {
      const user = userEvent.setup();
      let fail = true;
      read = (request) => {
        const url = new URL(request.url);
        if (url.pathname === `/api/v1/${kind}` && url.searchParams.has('cursor') && fail)
          return failure();
        return defaultRead(request);
      };
      render(<AccessAdministrationPage />, { wrapper: Wrapper });
      await screen.findByText('USER-50', { selector: 'td' });
      const label = kind === 'users' ? 'Pengguna' : 'Peran';
      await user.click(screen.getByRole('button', { name: `Halaman berikutnya ${label}` }));
      const retry = await screen.findByRole('button', {
        name: kind === 'users' ? 'Coba lagi' : 'Coba lagi Peran',
      });
      expect(screen.queryByText('PRIVATE_DIAGNOSTIC')).not.toBeInTheDocument();
      if (kind === 'users') expect(within(usersTable()).getAllByRole('row')).toHaveLength(1);
      else
        expect(
          within(screen.getByLabelText('Pohon izin peran')).getAllByRole('option'),
        ).toHaveLength(1);
      expect(screen.getByRole('button', { name: `Halaman sebelumnya ${label}` })).toBeEnabled();
      expect(screen.getByRole('button', { name: `Halaman berikutnya ${label}` })).toBeDisabled();
      const failed = listRequests(kind).at(-1)!.url;
      fail = false;
      await user.click(retry);
      if (kind === 'users') await screen.findByText('USER-51', { selector: 'td' });
      else await screen.findByRole('option', { name: /ROLE-51.*Role 51$/s });
      expect(listRequests(kind).at(-1)!.url).toBe(failed);
      await user.click(screen.getByRole('button', { name: `Halaman sebelumnya ${label}` }));
      if (kind === 'users') await screen.findByText('USER-50', { selector: 'td' });
      else await screen.findByRole('option', { name: /ROLE-50.*Role 50$/s });
    },
  );

  it('keeps the scheduled role ID and dates while its role is outside the current page', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(1);
    await user.selectOptions(
      await screen.findByLabelText('Peran', { selector: '#assignment-role' }),
      roleId(1),
    );
    await user.type(screen.getByLabelText('Berlaku mulai'), '2026-11-02T08:00');
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya Peran' }));
    await within(screen.getByLabelText('Pohon izin peran')).findByRole('option', {
      name: /ROLE-51.*Role 51$/s,
    });
    expect(screen.getByLabelText('Peran', { selector: '#assignment-role' })).toHaveValue(roleId(1));
    expect(screen.getByLabelText('Berlaku mulai')).toHaveValue('2026-11-02T08:00');
    await user.click(screen.getByRole('button', { name: 'Tetapkan peran terjadwal' }));
    await waitFor(() => expect(requests.some((request) => request.method === 'POST')).toBe(true));
    const command = requests.find((request) => request.method === 'POST')!;
    expect(new URL(command.url).pathname).toBe(`/api/v1/users/${userId(1)}/roles`);
    await expect(command.clone().json()).resolves.toMatchObject({
      role_id: roleId(1),
      effective_to: null,
    });
  });

  it('binds a page-two role permission save to its own detail version and complete set', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /ROLE-1.*Role 1$/s });
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya Peran' }));
    await screen.findByRole('option', { name: /ROLE-51.*Role 51$/s });
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(51));
    await user.click(await screen.findByRole('checkbox', { name: 'ALLOW' }));
    await user.click(screen.getByRole('button', { name: 'Simpan seluruh set izin' }));
    await waitFor(() => expect(requests.some((request) => request.method === 'PUT')).toBe(true));
    const command = requests.find((request) => request.method === 'PUT')!;
    expect(new URL(command.url).pathname).toBe(`/api/v1/roles/${roleId(51)}/permissions`);
    await expect(command.clone().json()).resolves.toEqual({
      permissions: [{ permission_id: permissionId, effect: 'ALLOW' }],
      expected_version: 8,
    });
    expect(command.headers.get('If-Match')).toBe('"v8"');
    expect(session.logout).not.toHaveBeenCalled();
  });

  it('does not replace the selected user with a late detail/access response for another user', async () => {
    let resolveDetail!: (response: Response) => void;
    let resolveRoles!: (response: Response) => void;
    read = (request) => {
      const path = new URL(request.url).pathname;
      if (path === `/api/v1/users/${userId(1)}`)
        return new Promise<Response>((resolve) => {
          resolveDetail = resolve;
        });
      if (path === `/api/v1/users/${userId(1)}/roles`)
        return new Promise<Response>((resolve) => {
          resolveRoles = resolve;
        });
      return defaultRead(request);
    };
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(1);
    await waitFor(() => expect(resolveDetail).toBeDefined());
    await chooseUser(2);
    const heading = await screen.findByRole('heading', { name: 'Pratinjau akses efektif' });
    expect(within(heading.closest('section')!).getByText('USER-2')).toBeVisible();
    await act(async () => {
      resolveDetail(await envelope({ ...userRow(1), version_no: 99 }));
      resolveRoles(
        await envelope([{ role_id: roleId(1), name: 'OLD ACCESS RESULT', active_now: true }]),
      );
    });
    expect(screen.queryByText('OLD ACCESS RESULT')).not.toBeInTheDocument();
    expect(within(heading.closest('section')!).getByText('USER-2')).toBeVisible();
  });

  it('does not replace the selected role permission tree with a late response for another role', async () => {
    let resolve!: (response: Response) => void;
    read = (request) =>
      new URL(request.url).pathname === `/api/v1/roles/${roleId(1)}`
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : defaultRead(request);
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /ROLE-1.*Role 1$/s });
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(1));
    await waitFor(() => expect(resolve).toBeDefined());
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(2));
    await screen.findByRole('checkbox', { name: 'ALLOW' });
    await act(async () =>
      resolve(
        await envelope({
          ...roleRow(1),
          permissions: [{ permission_id: permissionId, code: 'catalog.read', effect: 'DENY' }],
        }),
      ),
    );
    expect(screen.getByLabelText('Pohon izin peran')).toHaveValue(roleId(2));
    expect(screen.getByRole('checkbox', { name: 'DENY' })).not.toBeChecked();
    expect(screen.getByText(/Menyimpan mengganti seluruh set izin ROLE-2/)).toBeVisible();
  });

  it('withholds cached user rows and detail actions after their own reads fail', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(1);
    await screen.findByRole('button', { name: 'Nonaktifkan pengguna terpilih' });
    read = (request) =>
      new URL(request.url).pathname.startsWith('/api/v1/users') ? failure() : defaultRead(request);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['users'] });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Nonaktifkan pengguna terpilih' }),
      ).not.toBeInTheDocument(),
    );
    expect(within(usersTable()).getAllByRole('row')).toHaveLength(1);
    expect(screen.queryByText('PRIVATE_DIAGNOSTIC')).not.toBeInTheDocument();
  });

  it('withholds cached role editing after detail failure and retries that same role', async () => {
    const user = userEvent.setup();
    let fail = false;
    read = (request) =>
      fail && new URL(request.url).pathname === `/api/v1/roles/${roleId(1)}`
        ? failure()
        : defaultRead(request);
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /ROLE-1.*Role 1$/s });
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(1));
    await screen.findByRole('button', { name: 'Simpan seluruh set izin' });
    fail = true;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['role-detail'] });
    });
    await screen.findByRole('button', { name: 'Coba lagi' });
    expect(
      screen.queryByRole('button', { name: 'Simpan seluruh set izin' }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Pohon izin peran')).toHaveValue(roleId(1));
    expect(screen.queryByText('PRIVATE_DIAGNOSTIC')).not.toBeInTheDocument();
    const failed = requests.at(-1)!.url;
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
    await screen.findByRole('button', { name: 'Simpan seluruh set izin' });
    expect(requests.at(-1)!.url).toBe(failed);
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('resets pages/selections on company and session change and ignores a late old-page result', async () => {
    const user = userEvent.setup();
    let resolve!: (response: Response) => void;
    read = (request) => {
      const url = new URL(request.url);
      return url.pathname === '/api/v1/users' && url.searchParams.has('cursor')
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : defaultRead(request);
    };
    const view = render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(1);
    await screen.findByRole('button', { name: 'Nonaktifkan pengguna terpilih' });
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya Pengguna' }));
    await waitFor(() => expect(resolve).toBeDefined());
    binding.dispose();
    session.profile.session.context.company_id = '75000000-0000-4000-8000-000000000096';
    session.profile.session.id = '75000000-0000-4000-8000-000000000095';
    binding = bindAuthenticatedApiSession(session);
    const start = requests.length;
    view.rerender(<AccessAdministrationPage />);
    await screen.findByText('USER-50', { selector: 'td' });
    expect(
      screen.queryByRole('button', { name: 'Nonaktifkan pengguna terpilih' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Halaman sebelumnya Pengguna' })).toBeDisabled();
    expect(
      requests
        .slice(start)
        .every(
          (request) =>
            request.headers.get('X-Company-Id') === session.profile.session.context.company_id &&
            !new URL(request.url).searchParams.has('cursor'),
        ),
    ).toBe(true);
    await act(async () => resolve(await envelope([{ ...userRow(51), username: 'OLD LATE USER' }])));
    expect(screen.queryByText('OLD LATE USER')).not.toBeInTheDocument();
  });

  it('does not query or show admin data after the root read permission is revoked', async () => {
    const view = render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByText('USER-50', { selector: 'td' });
    const count = requests.length;
    session.profile.permissions = [];
    view.rerender(<AccessAdministrationPage />);
    expect(screen.getByText('Anda tidak memiliki izin untuk membuka halaman ini.')).toBeVisible();
    expect(screen.queryByText('USER-50')).not.toBeInTheDocument();
    expect(requests).toHaveLength(count);
  });

  it('keeps SYSTEM_ADMIN permission replacement protected', async () => {
    read = (request) =>
      new URL(request.url).pathname === `/api/v1/roles/${roleId(1)}`
        ? envelope({ ...roleRow(1), code: 'SYSTEM_ADMIN', system_role: true, permissions: [] })
        : defaultRead(request);
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /ROLE-1.*Role 1$/s });
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(1));
    await screen.findByText(/SYSTEM_ADMIN adalah peran terlindungi yang setara dengan pemilik/);
    expect(
      screen.queryByRole('button', { name: 'Simpan seluruh set izin' }),
    ).not.toBeInTheDocument();
    expect(requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('does not repeat next while pending and does not invent unsupported search/filter query fields', async () => {
    let resolve!: (response: Response) => void;
    read = (request) => {
      const url = new URL(request.url);
      return url.pathname === '/api/v1/users' && url.searchParams.has('cursor')
        ? new Promise<Response>((done) => {
            resolve = done;
          })
        : defaultRead(request);
    };
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByText('USER-50', { selector: 'td' });
    await user.dblClick(screen.getByRole('button', { name: 'Halaman berikutnya Pengguna' }));
    expect(listRequests('users')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Halaman berikutnya Pengguna' })).toBeDisabled();
    expect(
      listRequests('users').every((request) =>
        [...new URL(request.url).searchParams.keys()].every((key) =>
          ['limit', 'cursor'].includes(key),
        ),
      ),
    ).toBe(true);
    await act(async () => resolve(await envelope([userRow(51)])));
  });

  it('localizes paging without resetting the selected role or permission draft', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /ROLE-1.*Role 1$/s });
    await user.selectOptions(screen.getByLabelText('Pohon izin peran'), roleId(1));
    await user.click(await screen.findByRole('checkbox', { name: 'DENY' }));
    await user.click(screen.getByRole('button', { name: 'English test control' }));
    expect(screen.getByRole('button', { name: 'Next page Users' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next page Roles' })).toBeEnabled();
    expect(screen.getByLabelText('Role permission tree')).toHaveValue(roleId(1));
    expect(screen.getByRole('checkbox', { name: 'DENY' })).toBeChecked();
  });
});
