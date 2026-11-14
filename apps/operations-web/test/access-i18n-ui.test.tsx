// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Page from '../app/admin/access/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-access-token',
  logout: vi.fn(),
  profile: {
    user: { id: '7d000000-0000-4000-8000-000000000001' },
    session: {
      id: '7d000000-0000-4000-8000-000000000002',
      context: { company_id: '7d000000-0000-4000-8000-000000000003' },
    },
    roles: [] as Array<{ id: string }>,
    permissions: [
      'admin.user.read',
      'admin.role.read',
      'admin.permission.read',
      'admin.user_role.read',
      'admin.user_scope.read',
      'audit.read',
      'admin.user.create',
      'admin.role.create',
      'admin.user_role.assign',
      'admin.user_role.revoke',
      'admin.user_scope.assign',
      'admin.user_scope.revoke',
      'admin.role_permission.manage',
      'admin.user.deactivate',
    ],
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const allPermissions = [...session.profile.permissions];
let client: QueryClient;
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
const requestId = '7d000000-0000-4000-8000-000000000099';
const userId = '7d000000-0000-4000-8000-000000000010';
const roleId = '7d000000-0000-4000-8000-000000000011';
const permissionId = '7d000000-0000-4000-8000-000000000012';
const scopeId = '7d000000-0000-4000-8000-000000000013';
const userRow = {
  id: userId,
  username: 'Nama pengguna',
  email: 'synthetic@example.invalid',
  account_status: 'ACTIVE',
  active: true,
  version_no: 9,
};
const roleRow = {
  id: roleId,
  code: 'EDITOR_USER',
  name: 'Nama peran pengguna',
  active: true,
  system_role: false,
  version_no: 8,
};
const catalog = [
  {
    id: permissionId,
    code: 'catalog.read',
    module: 'catalog',
    description: 'Deskripsi izin dari server',
    sensitive: true,
  },
];
function response(data: unknown) {
  return new Response(JSON.stringify({ data, meta: { request_id: requestId } }), {
    headers: { 'content-type': 'application/json' },
  });
}
function failure(code: string, status: number) {
  return new Response(
    JSON.stringify({
      error: { code, message: 'private synthetic detail' },
      meta: { request_id: requestId },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mockRoutes(role = roleRow) {
  return vi.mocked(fetch).mockImplementation(async (input, init) => {
    const path = String(input).split('?')[0]!;
    if (init?.method && init.method !== 'GET') return response({ id: userId });
    if (path.endsWith('/users')) return response([userRow]);
    if (path.endsWith('/roles') && !path.includes(`/users/${userId}/`)) return response([role]);
    if (path.endsWith('/permissions')) return response(catalog);
    if (path.endsWith(`/users/${userId}/roles`))
      return response([
        {
          role_id: roleId,
          code: role.code,
          name: role.name,
          active_now: true,
          effective_from: '2026-10-01T00:00:00Z',
          effective_to: null,
        },
      ]);
    if (path.endsWith(`/users/${userId}/scopes`))
      return response([
        {
          scope_key: scopeId,
          scope_type: 'COMPANY',
          scope_id: session.profile.session.context.company_id,
          effect: 'DENY',
          source: 'USER',
          active_now: true,
        },
      ]);
    if (path.endsWith(`/users/${userId}`)) return response(userRow);
    if (path.endsWith(`/roles/${roleId}`))
      return response({
        ...role,
        permissions: [{ permission_id: permissionId, code: 'catalog.read', effect: 'ALLOW' }],
      });
    if (path.endsWith('/audit-logs'))
      return response([
        {
          id: '7d000000-0000-4000-8000-000000000014',
          occurred_at: '2026-10-01T00:00:00Z',
          action: 'user.role.assigned',
          actor_type: 'USER',
          actor_user_id: session.profile.user.id,
          request_id: requestId,
        },
      ]);
    throw new Error('Unexpected synthetic route');
  });
}
beforeEach(() => {
  localStorage.clear();
  session.profile.permissions = [...allPermissions];
  session.profile.roles = [];
  session.logout.mockReset();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  binding = bindAuthenticatedApiSession(session);
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(
        JSON.stringify({ data: [], meta: { request_id: '7d000000-0000-4000-8000-000000000099' } }),
        { headers: { 'content-type': 'application/json' } },
      ),
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  binding.dispose();
  vi.restoreAllMocks();
});
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <Page />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
async function language(locale: 'id-ID' | 'en-US') {
  await userEvent
    .setup()
    .selectOptions(screen.getByRole('combobox', { name: /^(Bahasa|Language)$/ }), locale);
}
async function selectUser() {
  const row = (await screen.findByText(userRow.username, { selector: 'td' })).closest('tr')!;
  await userEvent
    .setup()
    .click(within(row).getByRole('button', { name: /^(Lihat akses|View access)$/ }));
  await screen.findByRole('heading', {
    name: /^(Pratinjau akses efektif|Effective access preview)$/,
  });
}
async function selectRole() {
  const select = screen.getByLabelText(/^(Pohon izin peran|Role permission tree)$/);
  await within(select).findByRole('option', { name: /^EDITOR_USER.*Nama peran pengguna$/s });
  await userEvent.setup().selectOptions(select, roleId);
  await screen.findByRole('checkbox', { name: 'ALLOW' });
}
function mutations() {
  return vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
}
describe('PRD-ADM-008 / AC-ADM-01 bilingual access presentation', () => {
  it('repro: presents administrative setup and table regions in the default Indonesian locale', async () => {
    mount();
    expect(screen.getByRole('region', { name: 'Penyiapan administrasi' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Tabel pengguna' })).toBeVisible();
    expect(screen.getByLabelText('Pohon izin peran')).toBeVisible();
  });

  it('retains selected user/role, permission draft, dates, scope and setup inputs across ID/EN without a request', async () => {
    const routes = mockRoutes();
    const user = userEvent.setup();
    mount();
    await selectUser();
    await selectRole();
    await user.click(screen.getByRole('checkbox', { name: 'DENY' }));
    await user.type(screen.getByLabelText('Username'), 'Draft pengguna');
    await user.type(screen.getByLabelText('Email opsional'), 'draft@example.invalid');
    await user.type(screen.getByLabelText('Kode peran'), 'draft_code');
    await user.type(screen.getByLabelText('Nama peran'), 'Draft peran');
    await user.selectOptions(
      screen.getByLabelText('Peran', { selector: '#assignment-role' }),
      roleId,
    );
    fireEvent.change(screen.getByLabelText('Berlaku mulai'), {
      target: { value: '2026-11-03T09:15' },
    });
    fireEvent.change(screen.getByLabelText('Berlaku sampai (opsional)'), {
      target: { value: '2026-11-04T10:30' },
    });
    await user.selectOptions(screen.getByLabelText('Jenis scope'), 'WAREHOUSE');
    await user.clear(screen.getByLabelText('ID scope'));
    await user.type(screen.getByLabelText('ID scope'), scopeId);
    await user.selectOptions(screen.getByLabelText('Efek'), 'DENY');
    const count = routes.mock.calls.length;
    await language('en-US');
    expect(screen.getByLabelText('Username')).toHaveValue('Draft pengguna');
    expect(screen.getByLabelText('Optional email')).toHaveValue('draft@example.invalid');
    expect(screen.getByLabelText('Role code')).toHaveValue('DRAFT_CODE');
    expect(screen.getByLabelText('Role name')).toHaveValue('Draft peran');
    expect(screen.getByLabelText('Role permission tree')).toHaveValue(roleId);
    expect(screen.getByRole('checkbox', { name: 'DENY' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'ALLOW' })).not.toBeChecked();
    expect(screen.getByLabelText('Role', { selector: '#assignment-role' })).toHaveValue(roleId);
    expect(screen.getByLabelText('Effective from')).toHaveValue('2026-11-03T09:15');
    expect(screen.getByLabelText('Effective to (optional)')).toHaveValue('2026-11-04T10:30');
    expect(screen.getByLabelText('Scope type')).toHaveValue('WAREHOUSE');
    expect(screen.getByLabelText('Scope ID')).toHaveValue(scopeId);
    expect(screen.getByLabelText('Effect')).toHaveValue('DENY');
    expect(
      screen.getByText(
        `Saving replaces the complete ${roleRow.code} permission set and revokes affected sessions. Affected users must sign in again.`,
      ),
    ).toBeVisible();
    expect(screen.getByText('Deskripsi izin dari server')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Audit history table' })).toHaveTextContent(
      'user.role.assigned',
    );
    expect(screen.getByRole('region', { name: 'Users table' })).toHaveTextContent('ACTIVE');
    expect(routes).toHaveBeenCalledTimes(count);
    expect(mutations()).toHaveLength(0);
    await language('id-ID');
    expect(screen.getByLabelText('Pohon izin peran')).toHaveValue(roleId);
    expect(screen.getByRole('checkbox', { name: 'DENY' })).toBeChecked();
    expect(screen.getByLabelText('Berlaku mulai')).toHaveValue('2026-11-03T09:15');
    expect(routes).toHaveBeenCalledTimes(count);
  });

  it('saves the same complete permission set and expected version, with success feedback following the current locale', async () => {
    mockRoutes();
    mount();
    await selectRole();
    await userEvent.setup().click(screen.getByRole('checkbox', { name: 'DENY' }));
    await language('en-US');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Save complete permission set' }));
    await screen.findByText('The change was saved and recorded in the audit trail.');
    const call = mutations()[0]!;
    expect(String(call[0])).toBe(`/api/v1/roles/${roleId}/permissions`);
    expect(call[1]?.method).toBe('PUT');
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      permissions: [{ permission_id: permissionId, effect: 'DENY' }],
      expected_version: 8,
    });
    expect(new Headers(call[1]?.headers).get('If-Match')).toBe('"v8"');
    expect(session.logout).not.toHaveBeenCalled();
    await language('id-ID');
    expect(screen.getByText('Perubahan tersimpan dan dicatat dalam audit.')).toBeVisible();
    expect(mutations()).toHaveLength(1);
  });

  it('preserves date values and canonical scheduling payload after changing language', async () => {
    mockRoutes();
    mount();
    await selectUser();
    await userEvent
      .setup()
      .selectOptions(screen.getByLabelText('Peran', { selector: '#assignment-role' }), roleId);
    const from = '2026-11-03T09:15',
      to = '2026-11-04T10:30';
    fireEvent.change(screen.getByLabelText('Berlaku mulai'), { target: { value: from } });
    fireEvent.change(screen.getByLabelText('Berlaku sampai (opsional)'), { target: { value: to } });
    await language('en-US');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Assign scheduled role' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    const call = mutations()[0]!;
    expect(String(call[0])).toBe(`/api/v1/users/${userId}/roles`);
    expect(call[1]?.method).toBe('POST');
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      role_id: roleId,
      effective_from: new Date(from).toISOString(),
      effective_to: new Date(to).toISOString(),
    });
    expect(session.logout).not.toHaveBeenCalled();
  });

  it('keeps explicit DENY scope values canonical while translating the action and warning', async () => {
    mockRoutes();
    mount();
    await selectUser();
    await userEvent.setup().selectOptions(screen.getByLabelText('Jenis scope'), 'WAREHOUSE');
    fireEvent.change(screen.getByLabelText('ID scope'), { target: { value: scopeId } });
    await userEvent.setup().selectOptions(screen.getByLabelText('Efek'), 'DENY');
    await language('en-US');
    expect(
      screen.getByText(
        "Assigning or revoking access immediately revokes the affected user's sessions. The user must sign in again.",
      ),
    ).toBeVisible();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Assign scope and revoke affected sessions' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    const call = mutations()[0]!;
    expect(String(call[0])).toBe(`/api/v1/users/${userId}/scopes`);
    expect(JSON.parse(String(call[1]?.body))).toEqual({
      scope_type: 'WAREHOUSE',
      scope_id: scopeId,
      effect: 'DENY',
    });
  });

  it.each([
    ['Revoke role', `/api/v1/users/${userId}/roles/${roleId}`],
    ['Revoke scope', `/api/v1/users/${userId}/scopes/${scopeId}`],
  ])('keeps %s bound to the original target', async (label, path) => {
    mockRoutes();
    mount();
    await selectUser();
    await language('en-US');
    await userEvent.setup().click(await screen.findByRole('button', { name: label }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    const call = mutations()[0]!;
    expect(String(call[0])).toBe(path);
    expect(call[1]?.method).toBe('DELETE');
    expect(session.logout).not.toHaveBeenCalled();
  });

  it('preserves deactivation warning, target, version and self-protection predicates', async () => {
    mockRoutes();
    mount();
    await selectUser();
    await language('en-US');
    expect(
      screen.getByText(
        'This makes the account unusable and revokes every affected session, refresh token, and CSRF-bound browser state. The last usable SYSTEM_ADMIN is protected by the server.',
      ),
    ).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Deactivate selected user' }));
    await waitFor(() => expect(mutations()).toHaveLength(1));
    const call = mutations()[0]!;
    expect(String(call[0])).toBe(`/api/v1/users/${userId}/deactivate`);
    expect(JSON.parse(String(call[1]?.body))).toEqual({ expected_version: 9 });
    expect(new Headers(call[1]?.headers).get('If-Match')).toBe('"v9"');
  });

  it('retains the current-role reauthentication branch when permission saving is translated', async () => {
    session.profile.roles = [{ id: roleId }];
    mockRoutes();
    mount();
    await selectRole();
    await language('en-US');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Save complete permission set' }));
    await waitFor(() => expect(session.logout).toHaveBeenCalledOnce());
    expect(mutations()).toHaveLength(1);
    expect(
      screen.queryByText('The change was saved and recorded in the audit trail.'),
    ).not.toBeInTheDocument();
  });

  it('keeps SYSTEM_ADMIN protected in both languages without enabling the editor', async () => {
    mockRoutes({ ...roleRow, code: 'SYSTEM_ADMIN', system_role: true });
    mount();
    await screen.findByRole('option', { name: /^SYSTEM_ADMIN.*Nama peran pengguna$/s });
    await userEvent.setup().selectOptions(screen.getByLabelText('Pohon izin peran'), roleId);
    await screen.findByText(
      'SYSTEM_ADMIN adalah peran terlindungi yang setara dengan pemilik. Kewenangannya tidak dapat diganti melalui editor umum ini.',
    );
    expect(
      screen.queryByRole('button', { name: 'Simpan seluruh set izin' }),
    ).not.toBeInTheDocument();
    await language('en-US');
    expect(
      screen.getByText(
        'SYSTEM_ADMIN is the protected owner-equivalent role. Its authority cannot be replaced through this generic editor.',
      ),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Save complete permission set' }),
    ).not.toBeInTheDocument();
    expect(mutations()).toHaveLength(0);
  });

  it.each([
    ['FORBIDDEN', 403, 'This access change is not permitted for this user, role, or scope.'],
    ['STATE_CONFLICT', 409, 'Access data or its version changed. Reload and review.'],
    ['VALIDATION_FAILED', 422, 'Review the access administration fields.'],
    ['RESOURCE_NOT_FOUND', 404, 'The user or role is unavailable in this scope.'],
    ['INTERNAL_ERROR', 500, 'The change failed.'],
  ])(
    'translates safe %s failure while retaining trace, input and explicit retry intent',
    async (code, status, text) => {
      const routes = mockRoutes();
      const base = routes.getMockImplementation()!;
      routes.mockImplementation(async (input, init) =>
        init?.method === 'POST' ? failure(code, status) : base(input, init),
      );
      mount();
      await userEvent.setup().type(screen.getByLabelText('Username'), 'Draft user');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Buat undangan' }));
      await screen.findByText(new RegExp(requestId));
      const count = routes.mock.calls.length;
      await language('en-US');
      expect(
        screen.getByText(`${text} [${code}] HTTP ${status} request_id=${requestId}`),
      ).toBeVisible();
      expect(screen.queryByText(/private synthetic detail/)).not.toBeInTheDocument();
      expect(screen.getByLabelText('Username')).toHaveValue('Draft user');
      expect(routes).toHaveBeenCalledTimes(count);
      expect(mutations()).toHaveLength(1);
    },
  );

  it('retains the original payload and idempotency key after an uncertain result and locale change', async () => {
    const routes = mockRoutes();
    const base = routes.getMockImplementation()!;
    let posts = 0;
    routes.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && ++posts === 1) throw new TypeError('private synthetic detail');
      return base(input, init);
    });
    mount();
    await userEvent.setup().type(screen.getByLabelText('Username'), 'Draft user');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Buat undangan' }));
    await screen.findByText('Perubahan gagal.');
    await language('en-US');
    expect(screen.getByText('The change failed.')).toBeVisible();
    expect(posts).toBe(1);
    expect(screen.getByLabelText('Username')).toHaveValue('Draft user');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Create invitation' }));
    await screen.findByText('The change was saved and recorded in the audit trail.');
    const calls = mutations();
    expect(calls).toHaveLength(2);
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({ username: 'Draft user', email: null });
    expect(calls[0]![1]?.body).toBe(calls[1]![1]?.body);
    const key = new Headers(calls[0]![1]?.headers).get('Idempotency-Key');
    expect(key).toBeTruthy();
    expect(new Headers(calls[1]![1]?.headers).get('Idempotency-Key')).toBe(key);
  });

  it('does not enable permission editing when its permission is absent in either locale', async () => {
    session.profile.permissions = allPermissions.filter(
      (p) => p !== 'admin.role_permission.manage',
    );
    mockRoutes();
    mount();
    await screen.findByRole('option', { name: /^EDITOR_USER.*Nama peran pengguna$/s });
    await userEvent.setup().selectOptions(screen.getByLabelText('Pohon izin peran'), roleId);
    await language('en-US');
    expect(
      screen.queryByRole('button', { name: 'Save complete permission set' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'ALLOW' })).not.toBeInTheDocument();
    expect(mutations()).toHaveLength(0);
  });
});
