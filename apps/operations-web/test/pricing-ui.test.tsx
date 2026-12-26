// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { shownPrice, tomorrowMorning, typedPrice } from '../app/master/pricing/price-input';
import { PricingWorkspace } from '../app/master/pricing/pricing-workspace';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const state = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-pricing-ui-session',
  logout: vi.fn(),
  profile: {
    permissions: ['master.price_list.read', 'master.price_list.create', 'master.price_list.update'],
    session: {
      id: '96000000-0000-4000-8000-000000000001',
      version_no: 1,
      context: {
        company_id: '96000000-0000-4000-8000-000000000002',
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
  usePathname: () => '/master/pricing',
}));
const row = {
  id: '96000000-0000-4000-8000-000000000003',
  code: 'TEST',
  name: 'Synthetic price list',
  priority: 100,
  customer_type_id: null,
  branch_id: null,
  active: true,
  version_no: 1,
  effective_from: '2026-10-12T00:00:00.000Z',
  effective_to: null,
};
let dispose: () => void,
  client: QueryClient,
  error: string | null,
  commands: { method: string; body: unknown; key: string | null; version: string | null }[],
  rows: unknown[],
  customers: unknown[],
  items: unknown[];
beforeEach(() => {
  state.profile.permissions = [
    'master.price_list.read',
    'master.price_list.create',
    'master.price_list.update',
  ];
  dispose = bindAuthenticatedApiSession(state).dispose;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  error = null;
  commands = [];
  rows = [row];
  customers = [{ id: '96000000-0000-4000-8000-000000000005', name: 'Synthetic contract customer' }];
  items = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      await Promise.resolve();
      const path =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
        headers = new Headers(init?.headers);
      if (init?.method && init.method !== 'GET') {
        commands.push({
          method: init.method,
          body: JSON.parse(typeof init.body === 'string' ? init.body : '{}') as unknown,
          key: headers.get('idempotency-key'),
          version: headers.get('if-match'),
        });
        if (error)
          return new Response(
            JSON.stringify({
              error: {
                code: error,
                message: 'Synthetic conflict',
                field_errors: [],
                retryable: false,
              },
            }),
            { status: 409 },
          );
      }
      return new Response(
        JSON.stringify({
          data: path.endsWith('/requests')
            ? { id: row.id, status: 'PENDING' }
            : path.includes('/me/contexts')
              ? { branches: [] }
              : path.includes('/items')
                ? items
                : path.includes('/price-lists')
                  ? rows
                  : path.includes('/customers')
                    ? customers
                    : [],
          meta: { request_id: row.id, next_cursor: null },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }),
  );
});
it('contract create uses canonical customer and reference, without a manual list or segment', async () => {
  state.profile.permissions.push('master.customer.read');
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Buat daftar harga' }));
  const option = await screen.findByRole('option', { name: 'Synthetic contract customer' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Pelanggan kontrak (opsional)' }), {
    target: { value: option.getAttribute('value') },
  });
  fireEvent.change(screen.getByLabelText('Kode'), { target: { value: 'TEST-CONTRACT' } });
  fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'Synthetic contract' } });
  fireEvent.change(screen.getByLabelText('Referensi kontrak'), {
    target: { value: 'SYNTHETIC-REF' },
  });
  fireEvent.change(screen.getByLabelText('Urutan (angka)'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('Berlaku mulai'), {
    target: { value: '2099-01-01T00:00' },
  });
  expect(screen.getByRole('combobox', { name: 'Tipe pelanggan' })).toBeDisabled();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Simpan' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]?.body).toMatchObject({
    customer_id: '96000000-0000-4000-8000-000000000005',
    contract_reference: 'SYNTHETIC-REF',
    customer_type_id: null,
  });
  expect(commands[0]?.key).toBeTruthy();
});
it('without customer read the UI does not fetch customers or render contract rows', async () => {
  rows = [
    {
      ...row,
      customer_id: '96000000-0000-4000-8000-000000000005',
      contract_reference: 'HIDDEN-REF',
    },
  ];
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Buat daftar harga' }));
  expect(screen.getByRole('combobox', { name: 'Pelanggan kontrak (opsional)' })).toBeDisabled();
  expect(screen.queryByText(/HIDDEN-REF/)).not.toBeInTheDocument();
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([url]) =>
        (typeof url === 'string' ? url : url instanceof URL ? url.href : url.url).includes(
          '/api/v1/customers',
        ),
      ),
  ).toBe(false);
});
it('contract detail displays source/reference and server pending state', async () => {
  state.profile.permissions.push('master.customer.read');
  rows = [
    {
      ...row,
      customer_id: '96000000-0000-4000-8000-000000000005',
      contract_reference: 'SYNTHETIC-REF',
    },
  ];
  mount();
  expect(await screen.findByText(/Sumber harga: Kontrak pelanggan/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Lihat harga barang' }));
  expect(await screen.findByText(/Referensi kontrak: SYNTHETIC-REF/)).toBeVisible();
});
afterEach(() => {
  cleanup();
  client.clear();
  dispose();
  vi.unstubAllGlobals();
});
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <PricingWorkspace />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}
it('scope-bound authorized list loads without fabricated prices', async () => {
  mount();
  expect(await screen.findByText('Synthetic price list')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Daftar Harga' })).toBeVisible();
  expect(screen.queryByText('0.00')).not.toBeInTheDocument();
});
it('missing read permission renders forbidden and never fetches Pricing', () => {
  state.profile.permissions = [];
  mount();
  expect(screen.getByRole('alert')).toHaveTextContent('izin');
  expect(screen.getByRole('heading', { name: 'Daftar Harga', level: 1 })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
});
it('empty state has no fabricated transactions', async () => {
  rows = [];
  mount();
  expect(await screen.findByText('Belum ada daftar harga.')).toBeVisible();
});
it('create submits explicit configuration with bound idempotency and no tenant/active override', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Buat daftar harga' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Simpan' })).toBeEnabled());
  for (const [name, value] of [
    ['Kode', 'NEW'],
    ['Nama', 'New list'],
    ['Urutan (angka)', '77'],
    ['Berlaku mulai', '2026-10-12T08:00:00'],
  ])
    fireEvent.change(screen.getByLabelText(name!), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({
    method: 'POST',

    body: { priority: 77, customer_type_id: null, branch_id: null },
  });
  expect(typeof commands[0]!.key).toBe('string');
  expect(commands[0]!.key).toBeTruthy();
  expect(commands[0]!.body).not.toHaveProperty('active');
  expect(commands[0]!.body).not.toHaveProperty('company_id');
});
it.each(['VERSION_CONFLICT', 'STATE_CONFLICT'])(
  '%s preserves explicit recovery and current OCC',
  async (code) => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Ubah pengaturan daftar' }));
    fireEvent.change(screen.getByLabelText('Nama'), { target: { value: 'Changed' } });
    error = code;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Simpan' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeVisible());
    expect(commands[0]).toMatchObject({ method: 'PATCH', version: '"v1"' });
    expect(screen.getByLabelText('Nama')).toHaveValue('Changed');
  },
);
it('minimum decimal and immutable active version render without floating-point conversion', async () => {
  items = [
    {
      ...row,
      id: '96000000-0000-4000-8000-000000000004',
      sku_id: row.id,
      unit_id: row.id,
      selling_price: '12345678901234567.89',
      minimum_price: '10.00',
      version_no: 2,
    },
  ];
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Lihat harga barang' }));
  expect(await screen.findByText('Rp 12.345.678.901.234.567,89')).toBeVisible();
  expect(screen.getByText('Rp 10')).toBeVisible();
  expect(screen.getByText('Disetujui, belum mulai')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Ubah konsep' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ajukan persetujuan' })).not.toBeInTheDocument();
});
it('permission/context change drops selected scoped data', async () => {
  items = [{ ...row, selling_price: '999.99', minimum_price: '888.88' }];
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Lihat harga barang' }));
  expect(await screen.findByText('Rp 999,99')).toBeVisible();
  state.profile.permissions = [];
  view.rerender(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <PricingWorkspace />
      </LocaleProvider>
    </QueryClientProvider>,
  );
  expect(screen.queryByText('Rp 999,99')).not.toBeInTheDocument();
});
it('successor draft uses POST and freezes predecessor identity/version without changing stock or active state', async () => {
  const prior = {
    ...row,
    id: '96000000-0000-4000-8000-000000000004',
    sku_id: row.id,
    unit_id: row.id,
    selling_price: '100.25',
    minimum_price: '20.05',
    version_no: 2,
  };
  items = [prior];
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Lihat harga barang' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Ubah harga' }));
  expect(screen.queryByRole('combobox', { name: /^SKU$/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Berlaku mulai'), {
    target: { value: '2026-10-12T10:00:00' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Simpan' }));
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toMatchObject({
    method: 'POST',
    version: null,
    body: {
      supersedes_price_item_id: prior.id,
      supersedes_price_item_version_no: 2,
      sku_id: row.id,
      unit_id: row.id,
      selling_price: '100.25',
      minimum_price: '20.05',
    },
  });
  expect(commands[0]!.body).not.toHaveProperty('active');
  expect(commands[0]!.key).toBeTruthy();
});
it.each(['PENDING', 'IN_REVIEW'])(
  '%s server state disables draft edit and duplicate proposal',
  async (status) => {
    items = [
      {
        ...row,
        active: false,
        sku_id: row.id,
        unit_id: row.id,
        selling_price: '100.00',
        minimum_price: '20.00',
        approval_status: status,
      },
    ];
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Lihat harga barang' }));
    expect(await screen.findByRole('button', { name: 'Ubah konsep' })).toBeDisabled();
    fireEvent.change(await screen.findByLabelText(/Alasan perubahan/), {
      target: { value: 'Test' },
    });
    expect(screen.getByRole('button', { name: 'Ajukan persetujuan' })).toBeDisabled();
    expect(commands).toHaveLength(0);
  },
);

it.each(['RETURNED', 'REJECTED'])(
  '%s resubmission links the server predecessor request and current OCC',
  async (status) => {
    items = [
      {
        ...row,
        active: false,
        sku_id: row.id,
        unit_id: row.id,
        selling_price: '100.25',
        minimum_price: '20.05',
        version_no: 2,
        approval_status: status,
        approval_request_id: row.id,
      },
    ];
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Lihat harga barang' }));
    fireEvent.change(await screen.findByLabelText(/Alasan perubahan/), {
      target: { value: 'Resubmit' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Ajukan persetujuan' }));
    await waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]).toMatchObject({
      method: 'POST',
      version: '"v2"',
      body: { reason: 'Resubmit', supersedes_approval_request_id: row.id },
    });
  },
);

it('PRICE-NAME-01: shows goods, unit and rupiah instead of IDs, and finds goods by name', async () => {
  const goods = (end: number) => `96000000-0000-4000-8000-0000000000${end}`;
  state.profile.permissions.push(
    'master.unit.read',
    'master.sku.read',
    'master.product.read',
    'inventory.balance.read',
  );
  const price = (id: string, sku: string, currently: boolean, to: string | null) => ({
    ...row,
    id,
    sku_id: sku,
    unit_id: goods(40),
    selling_price: '72000.00',
    minimum_price: '68000.00',
    currently_effective: currently,
    effective_to: to,
  });
  items = [
    price(goods(10), goods(20), true, null),
    price(goods(11), goods(21), true, null),
    price(goods(12), goods(20), false, '2026-10-13T00:00:00.000Z'),
  ];
  const base = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    const path = input instanceof Request ? input.url : String(input);
    const answers: Array<[string, unknown]> = [
      [`/master/units/${goods(40)}`, { name: 'Sak' }],
      [`/master/skus/${goods(20)}`, { sku: 'SMN-50', product_id: goods(30) }],
      [`/master/skus/${goods(21)}`, { sku: 'PKU-05', product_id: goods(31) }],
      [`/master/products/${goods(30)}`, { name: 'Semen PC 50 kg' }],
      [`/master/products/${goods(31)}`, { name: 'Paku 5 cm' }],
    ];
    const found = answers.find(([part]) => path.includes(part));
    return found
      ? Promise.resolve(
          new Response(
            JSON.stringify({ data: found[1], meta: { request_id: row.id, next_cursor: null } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        )
      : base(input, init);
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Lihat harga barang' }));
  expect(await screen.findByText('Semen PC 50 kg')).toBeVisible();
  expect(await screen.findByText('SMN-50, Sak')).toBeVisible();
  expect(screen.getAllByText('Rp 72.000')).toHaveLength(2);
  expect(document.body.textContent).not.toMatch(/96000000-0000-4000/);
  fireEvent.click(screen.getByLabelText(/Tampilkan harga lama/));
  expect(screen.getAllByText('Rp 72.000')).toHaveLength(3);
  fireEvent.change(screen.getByLabelText('Cari barang'), { target: { value: 'paku' } });
  expect(screen.queryByText('Semen PC 50 kg')).not.toBeInTheDocument();
  expect(screen.getByText('Paku 5 cm')).toBeVisible();
});

it('PRICE-NAME-01: reads typed rupiah exactly and refuses other text', () => {
  expect(typedPrice('72000')).toBe('72000.00');
  expect(typedPrice('Rp 72.000')).toBe('72000.00');
  expect(typedPrice('1.500,5')).toBe('1500.50');
  expect(typedPrice('72000.00')).toBe('72000.00');
  expect(typedPrice('12345678901234567.89')).toBe('12345678901234567.89');
  for (const wrong of ['', '-5', '7.2', '72.0000', '1,234.00', 'abc'])
    expect(typedPrice(wrong)).toBeNull();
  expect(shownPrice('72000.00')).toBe('72.000');
  expect(shownPrice('100.25')).toBe('100,25');
  expect(typedPrice(shownPrice('100.25'))).toBe('100.25');
  expect(tomorrowMorning(new Date(2026, 11, 31, 20))).toBe('2027-01-01T07:00:00');
});
