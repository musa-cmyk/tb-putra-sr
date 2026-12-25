// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { CustomerWorkspace } from '../app/master/customers/customer-workspace';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const state = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'customer-fixture-token',
  logout: vi.fn(),
  profile: {
    user: { username: 'customer-fixture' },
    permissions: [
      'master.customer.read',
      'master.customer.create',
      'master.customer.update',
      'master.customer_type.read',
      'master.customer_type.create',
      'master.customer_type.update',
    ],
    session: {
      id: '91000000-0000-4000-8000-000000000001',
      version_no: 1,
      context: {
        company_id: '91000000-0000-4000-8000-000000000002',
        branch_id: null,
        warehouse_id: null,
        counter_id: null,
      },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => state }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/master/customers',
}));
const id = '91000000-0000-4000-8000-000000000003',
  typeId = '91000000-0000-4000-8000-000000000004';
const permissions = [...state.profile.permissions];
let dispose: () => void,
  rows: Array<Record<string, unknown>>,
  types: Array<Record<string, unknown>>,
  contacts: Array<Record<string, unknown>>,
  addresses: Array<Record<string, unknown>>,
  commands: Array<{
    path: string;
    body: Record<string, unknown>;
    key: string | null;
    version: string | null;
  }>,
  failure: string | null,
  client: QueryClient;
function json(data: unknown, status = 200) {
  return new Response(
    JSON.stringify(
      status >= 400
        ? data
        : {
            data,
            meta: { request_id: id, server_time: '2026-10-09T00:00:00Z', next_cursor: null },
          },
    ),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  state.profile.permissions = [...permissions];
  failure = null;
  commands = [];
  contacts = [];
  addresses = [];
  rows = [
    {
      id,
      company_id: state.profile.session.context.company_id,
      customer_no: 'TEST-CUS',
      customer_type_id: typeId,
      name: 'Test Customer',
      alias: null,
      phone: null,
      email: null,
      tax_number: 'MASKED',
      identity_number: 'MASKED',
      active: true,
      version_no: 1,
      default_payment_term_days: 0,
    },
  ];
  types = [
    {
      id: typeId,
      code: 'TEST',
      name: 'Test Type',
      active: true,
      version_no: 1,
      credit_allowed: false,
      default_payment_term_days: 0,
    },
  ];
  ({ dispose } = bindAuthenticatedApiSession(state));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      await Promise.resolve();
      const path =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<
            string,
            unknown
          >,
          headers = new Headers(init.headers);
        commands.push({
          path,
          body,
          key: headers.get('Idempotency-Key'),
          version: headers.get('If-Match'),
        });
        if (failure)
          return json(
            {
              error: {
                code: failure,
                message: 'safe rejection',
                field_errors:
                  failure === 'STATE_CONFLICT'
                    ? [
                        {
                          field: 'name',
                          code: 'CUSTOMER_DUPLICATE_REVIEW_REQUIRED',
                          message: 'review',
                        },
                      ]
                    : [],
              },
            },
            409,
          );
        if (path.includes('customer-contacts') || path.includes('customer-addresses')) {
          const isContact = path.includes('customer-contacts'),
            existing = isContact ? contacts : addresses;
          const row = {
            ...(init.method === 'PATCH' ? existing[0] : {}),
            ...body,
            id: '91000000-0000-4000-8000-000000000006',
            customer_id: id,
            active: true,
            version_no: init.method === 'PATCH' ? 2 : 1,
          };
          if (isContact) contacts = init.method === 'PATCH' ? [row] : [...contacts, row];
          else addresses = init.method === 'PATCH' ? [row] : [...addresses, row];
          return json(row, init.method === 'POST' ? 201 : 200);
        }
        if (path.includes('customer-types')) {
          types = [
            ...types,
            { id: '91000000-0000-4000-8000-000000000005', ...body, active: true, version_no: 1 },
          ];
          return json(types.at(-1), 201);
        }
        rows = [
          { ...rows[0], ...body, identity_number: 'MASKED', tax_number: 'MASKED', version_no: 2 },
        ];
        return json(rows[0], init.method === 'POST' ? 201 : 200);
      }
      if (path.includes('/customer-types')) return json(types);
      if (path.includes('/contacts?')) return json(contacts);
      if (path.includes('/addresses?')) return json(addresses);
      if (path === `/api/v1/customers/${id}`) return json(rows[0]);
      if (path.includes('/customers?')) return json(rows);
      return json({});
    }),
  );
});
afterEach(() => {
  cleanup();
  dispose();
  client.clear();
  vi.unstubAllGlobals();
});
const show = (customerId?: string) =>
  render(<CustomerWorkspace {...(customerId ? { id: customerId } : {})} />, { wrapper: Wrapper });
function childPermissions() {
  for (const kind of ['contact', 'address'])
    for (const action of ['read', 'create', 'update'])
      state.profile.permissions.push(`master.customer_${kind}.${action}`);
}
it('Batch 1A.2 reviewer has no child read/mutation and no child network request', async () => {
  show(id);
  await screen.findByRole('heading', { name: 'Profil pelanggan' });
  expect(screen.queryByRole('button', { name: 'Tambah kontak' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Tambah alamat' })).not.toBeInTheDocument();
  expect(
    vi.mocked(fetch).mock.calls.some(([input]) => {
      const path =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return path.includes('/contacts?') || path.includes('/addresses?');
    }),
  ).toBe(false);
});
it('Batch 1A.2 contact create/edit uses child permission, current ETag and idempotency', async () => {
  childPermissions();
  show(id);
  const panel = await screen.findByRole('region', { name: 'Kontak' });
  fireEvent.click(await within(panel).findByRole('button', { name: 'Tambah kontak' }));
  fireEvent.change(within(panel).getByLabelText('Nama'), { target: { value: 'Contact test' } });
  fireEvent.change(within(panel).getByLabelText('Jabatan'), { target: { value: 'Purchasing' } });
  fireEvent.click(within(panel).getByLabelText('Kontak utama'));
  fireEvent.click(within(panel).getByRole('button', { name: 'Simpan' }));
  await within(panel).findByRole('heading', { name: 'Contact test' });
  expect(commands[0]).toMatchObject({
    path: '/api/v1/customer-contacts',
    body: { customer_id: id, is_primary: true },
  });
  expect(commands[0]?.key).toBeTruthy();
  fireEvent.click(within(panel).getByRole('button', { name: 'Ubah kontak' }));
  fireEvent.change(within(panel).getByLabelText('Jabatan'), { target: { value: 'Sales' } });
  fireEvent.click(within(panel).getByRole('button', { name: 'Simpan' }));
  await within(panel).findByText('Sales');
  expect(commands[1]?.version).toBe('"v1"');
  expect(commands[1]?.body).not.toHaveProperty('customer_id');
});
it('Batch 1A.2 address form supports BILLING/DELIVERY and exact optional coordinates', async () => {
  childPermissions();
  show(id);
  const panel = await screen.findByRole('region', { name: 'Alamat' });
  fireEvent.click(await within(panel).findByRole('button', { name: 'Tambah alamat' }));
  fireEvent.change(within(panel).getByLabelText('Jenis alamat'), { target: { value: 'DELIVERY' } });
  fireEvent.change(within(panel).getByLabelText('Label alamat'), {
    target: { value: 'Delivery test' },
  });
  fireEvent.change(within(panel).getByLabelText('Alamat lengkap'), {
    target: { value: 'Synthetic street' },
  });
  fireEvent.change(within(panel).getByLabelText('Lintang'), { target: { value: '-6.1234567' } });
  fireEvent.click(within(panel).getByLabelText('Alamat default'));
  fireEvent.click(within(panel).getByRole('button', { name: 'Simpan' }));
  await within(panel).findByRole('heading', { name: 'Delivery test' });
  expect(commands[0]?.body).toMatchObject({
    customer_id: id,
    address_type: 'DELIVERY',
    latitude: '-6.1234567',
    is_default: true,
  });
});
it.each(['VERSION_CONFLICT', 'STATE_CONFLICT'])(
  'Batch 1A.2 %s never overwrites or retries automatically',
  async (code) => {
    childPermissions();
    contacts = [
      {
        id,
        customer_id: id,
        name: 'Existing child',
        active: true,
        version_no: 1,
        is_primary: false,
      },
    ];
    show(id);
    const panel = await screen.findByRole('region', { name: 'Kontak' });
    fireEvent.click(await within(panel).findByRole('button', { name: 'Ubah kontak' }));
    failure = code;
    fireEvent.change(within(panel).getByLabelText('Nama'), { target: { value: 'Changed' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Simpan' }));
    const reload = await within(panel).findByRole('button', { name: 'Muat ulang' });
    expect(within(panel).getByRole('button', { name: 'Simpan' })).toBeDisabled();
    expect(commands).toHaveLength(1);
    fireEvent.click(reload);
    await waitFor(() =>
      expect(within(panel).queryByRole('button', { name: 'Simpan' })).not.toBeInTheDocument(),
    );
    expect(commands).toHaveLength(1);
  },
);
async function createForm() {
  show();
  await screen.findByText('TEST-CUS — Test Customer');
  fireEvent.click(screen.getByRole('button', { name: 'Buat pelanggan' }));
  await waitFor(() =>
    expect(screen.getByLabelText('Tipe pelanggan')).toHaveTextContent('Test Type'),
  );
  fireEvent.change(screen.getByLabelText('Nomor pelanggan'), { target: { value: 'TEST-NEW' } });
  fireEvent.change(screen.getByLabelText('Nama', { exact: true, selector: '#customer_name' }), {
    target: { value: 'New Customer' },
  });
  fireEvent.change(screen.getByLabelText('Tipe pelanggan'), { target: { value: typeId } });
}
it('lists customers and shows Finance dependency without fake balances', async () => {
  show();
  await screen.findByText('TEST-CUS — Test Customer');
  expect(screen.getByText(/Piutang ada di menu Umur piutang/)).toBeVisible();
  expect(screen.queryByText(/Rp/)).not.toBeInTheDocument();
});
it('create uses session-bound canonical command and never sends credit fields', async () => {
  await createForm();
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({
    path: '/api/v1/customers',
    body: { customer_no: 'TEST-NEW', customer_type_id: typeId },
  });
  expect(commands[0]!.key).toBeTruthy();
  expect(commands[0]!.body).not.toHaveProperty('credit_limit');
});
it('type configuration is a real command; no-type customer form fails closed', async () => {
  types = [];
  show();
  await screen.findByText('TEST-CUS — Test Customer');
  fireEvent.click(screen.getByRole('button', { name: 'Buat pelanggan' }));
  await screen.findByText(/Belum ada tipe aktif/);
  expect(screen.getByRole('button', { name: 'Simpan' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Kode tipe'), { target: { value: 'NEW' } });
  fireEvent.change(screen.getByLabelText('Nama', { exact: true, selector: '#type_name' }), {
    target: { value: 'New type' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Buat tipe' }));
  await waitFor(() => expect(commands[0]?.path).toBe('/api/v1/customer-types'));
});
it('masked detail edits use OCC and preserve absent identity', async () => {
  show(id);
  await screen.findByRole('button', { name: 'Ubah profil' });
  expect(screen.getAllByText('Tersamarkan')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Ubah profil' }));
  await screen.findByRole('button', { name: 'Simpan' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Simpan' })).toBeEnabled());
  expect(screen.getByLabelText('Tipe pelanggan')).toHaveValue(typeId);
  fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'Alias updated' } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]!.version).toBe('"v1"');
  expect(commands[0]!.body).not.toHaveProperty('identity_number');
});
it('candidate review warning blocks progression without merge or override', async () => {
  failure = 'STATE_CONFLICT';
  await createForm();
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await screen.findByText(/Ada kandidat duplikat/);
  expect(screen.getByLabelText('Nomor pelanggan')).toHaveValue('TEST-NEW');
  expect(commands).toHaveLength(1);
});
it('version conflict offers reload instead of overwriting', async () => {
  failure = 'VERSION_CONFLICT';
  show(id);
  await screen.findByRole('button', { name: 'Ubah profil' });
  fireEvent.click(screen.getByRole('button', { name: 'Ubah profil' }));
  await screen.findByRole('button', { name: 'Simpan' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Simpan' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await screen.findByText(/Versi data berubah/);
  expect(commands).toHaveLength(1);
  fireEvent.click(screen.getAllByRole('button', { name: 'Muat ulang' })[0]!);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Simpan' })).not.toBeInTheDocument(),
  );
  expect(commands).toHaveLength(1);
});
it('expired session and validation are visible without a false save', async () => {
  failure = 'AUTH_SESSION_CHANGED';
  await createForm();
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await screen.findByText('Sesi tidak berlaku. Silakan masuk kembali.');
  expect(screen.getByLabelText('Nomor pelanggan')).toHaveValue('TEST-NEW');
  failure = 'VALIDATION_FAILED';
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await screen.findByText('Periksa isian yang ditandai.');
});
it('safe retry retains idempotency identity while sensitive input stays out of query variables', async () => {
  failure = 'STATE_CONFLICT';
  await createForm();
  fireEvent.change(screen.getByLabelText('Identitas sensitif', { selector: 'input' }), {
    target: { value: 'synthetic-private-identity' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await screen.findByText(/Ada kandidat duplikat/);
  expect(screen.getByLabelText('Identitas sensitif', { selector: 'input' })).toHaveValue('');
  expect(
    JSON.stringify(
      client
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    ),
  ).not.toContain('synthetic-private-identity');
  fireEvent.click(screen.getAllByRole('button', { name: 'Muat ulang' })[0]!);
  await waitFor(() => expect(commands).toHaveLength(2));
  expect(commands[1]?.key).toBe(commands[0]?.key);
  expect(commands[1]?.body).toEqual(commands[0]?.body);
});
it('missing permission exposes no customer data or command', async () => {
  state.profile.permissions = [];
  show();
  await screen.findByText('Anda tidak memiliki izin untuk membuka halaman ini.');
  expect(screen.queryByText('TEST-CUS — Test Customer')).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});
it('context switch cannot retain old company rows or pending forms', async () => {
  const view = show();
  await screen.findByText('TEST-CUS — Test Customer');
  rows = [];
  state.profile.session.context.company_id = '91000000-0000-4000-8000-000000000009';
  dispose();
  ({ dispose } = bindAuthenticatedApiSession(state));
  view.rerender(<CustomerWorkspace />);
  expect(screen.queryByText('TEST-CUS — Test Customer')).not.toBeInTheDocument();
  await screen.findByText('Belum ada pelanggan yang sesuai.');
  state.profile.session.context.company_id = '91000000-0000-4000-8000-000000000002';
});
