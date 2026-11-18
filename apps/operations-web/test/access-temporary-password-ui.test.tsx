// @vitest-environment jsdom
// DEMO-B1 (Owner decision 2026-11-18): administrator sets a temporary password.
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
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
      'admin.user.update',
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
    account_status: n === 2 ? 'INVITED' : 'ACTIVE',
    password_change_required: n === 3,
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
    'admin.user.update',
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

describe('DEMO-B1 temporary password panel', () => {
  it('sends the temporary password with the user version and clears the field', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(2);
    const panel = await screen.findByRole('group', { name: 'Kata sandi sementara' });
    const save = within(panel).getByRole('button', { name: 'Atur kata sandi sementara' });
    const field = within(panel).getByLabelText('Kata sandi sementara');
    await user.type(field, 'pendek');
    expect(save).toBeDisabled();
    await user.type(field, '-tapi-cukup');
    await user.click(save);
    await waitFor(() =>
      expect(
        requests.some((request) => request.url.endsWith(`/users/${userId(2)}/temporary-password`)),
      ).toBe(true),
    );
    const sent = requests.find((request) =>
      request.url.endsWith(`/users/${userId(2)}/temporary-password`),
    )!;
    expect(sent.method).toBe('POST');
    expect(sent.headers.get('if-match')).toBe('"v9"');
    expect(sent.headers.get('idempotency-key')).toBeTruthy();
    expect(await sent.clone().json()).toEqual({
      temporary_password: 'pendek-tapi-cukup',
      expected_version: 9,
    });
    await waitFor(() => expect(field).toHaveValue(''));
  });

  it('shows the pending state and hides the form for the current user or without permission', async () => {
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(3);
    expect(await screen.findByText('Menunggu karyawan membuat kata sandi sendiri.')).toBeVisible();
    cleanup();
    session.profile.user.id = userId(4);
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(4);
    const panel = await screen.findByRole('group', { name: 'Kata sandi sementara' });
    expect(within(panel).getByText(/tidak bisa diatur dari sini/)).toBeVisible();
    expect(within(panel).queryByRole('button')).not.toBeInTheDocument();
    cleanup();
    session.profile.user.id = '75000000-0000-4000-8000-000000000099';
    session.profile.permissions = session.profile.permissions.filter(
      (permission) => permission !== 'admin.user.update',
    );
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(2);
    await screen.findByText('USER-2', { selector: 'td' });
    expect(screen.queryByRole('group', { name: 'Kata sandi sementara' })).not.toBeInTheDocument();
  });

  it('saves the recovery email with the user version (PWD-02)', async () => {
    const user = userEvent.setup();
    render(<AccessAdministrationPage />, { wrapper: Wrapper });
    await chooseUser(2);
    const panel = await screen.findByRole('group', { name: 'Email untuk lupa kata sandi' });
    const save = within(panel).getByRole('button', { name: 'Simpan email' });
    expect(save).toBeDisabled();
    await user.type(within(panel).getByLabelText('Email'), 'kasir@toko.test');
    await user.click(save);
    await waitFor(() =>
      expect(
        requests.some(
          (request) => request.method === 'PATCH' && request.url.endsWith(`/users/${userId(2)}`),
        ),
      ).toBe(true),
    );
    const sent = requests.find((request) => request.method === 'PATCH')!;
    expect(sent.headers.get('if-match')).toBe('"v9"');
    expect(await sent.clone().json()).toEqual({ email: 'kasir@toko.test', expected_version: 9 });
  });
});
