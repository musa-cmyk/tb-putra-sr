import type * as ApiModule from '../app/lib/api';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StockLocationsPage from '../app/admin/stock-locations/page';
import { ApiError } from '../app/lib/api';
import { LocaleProvider } from '../app/lib/i18n';

// LOC-01 (Owner decision 2026-11-17): stock locations ("rak") managed from a menu.
const state = vi.hoisted(() => ({
  session: {
    accessToken: 'token',
    profile: {
      user: { id: 'u-owner' },
      permissions: [] as string[],
      session: { context: { company_id: 'c-1' } },
      effective_scopes: [],
    },
  },
  request: vi.fn(),
}));
vi.mock('../app/providers', () => ({ useSession: () => state.session }));
vi.mock('../app/components/protected', () => ({
  Protected: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: state.request,
}));

const all = [
  'admin.stock_location.read',
  'admin.stock_location.create',
  'admin.stock_location.update',
  'admin.stock_location.deactivate',
  'admin.warehouse.read',
];
const location = (changes: Record<string, unknown> = {}) => ({
  id: 'l-1',
  code: 'RAK-UTAMA',
  name: 'Rak Utama',
  location_type: 'WAREHOUSE',
  sellable: true,
  active: true,
  branch_id: 'b-1',
  branch_code: 'PST',
  branch_name: 'Toko Pusat',
  warehouse_id: 'w-1',
  warehouse_code: 'GDG',
  warehouse_name: 'Gudang Utama',
  version_no: 3,
  ...changes,
});
const warehouses = [
  { id: 'w-1', code: 'GDG', name: 'Gudang Utama', active: true },
  { id: 'w-2', code: 'GDG-SMU', name: 'Gudang SMU', active: true },
];
const envelope = (data: unknown) => Promise.resolve({ data, meta: {} });
function route(writes: (path: string, options: Record<string, unknown>) => Promise<unknown>) {
  state.request.mockImplementation((path: string, options: Record<string, unknown> = {}) => {
    if (options.method && options.method !== 'GET') return writes(path, options);
    if (path.startsWith('/api/v1/stock-locations')) return envelope([location()]);
    if (path.startsWith('/api/v1/warehouses')) return envelope(warehouses);
    return Promise.reject(new Error('unexpected ' + path));
  });
}
const mount = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleProvider>
        <StockLocationsPage />
      </LocaleProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  localStorage.clear();
  state.session.profile.permissions = [...all];
});
afterEach(() => {
  cleanup();
  state.request.mockReset();
});

describe('LOC-01 stock location menu', () => {
  it('groups locations per warehouse and shows warehouses that still need one', async () => {
    route(() => Promise.reject(new Error('no writes')));
    mount();
    const main = await screen.findByRole('region', { name: 'GDG — Gudang Utama' });
    expect(within(main).getByText('RAK-UTAMA')).toBeInTheDocument();
    const empty = screen.getByRole('region', { name: 'GDG-SMU — Gudang SMU' });
    expect(within(empty).getByText(/Belum ada lokasi stok/)).toBeInTheDocument();
    expect(state.request).toHaveBeenCalledWith(
      '/api/v1/stock-locations?limit=100&active=true',
      expect.objectContaining({ companyId: 'c-1' }),
    );
  });

  it('creates with one idempotency key per intent, also when retrying an unknown result', async () => {
    const calls: Array<Record<string, unknown>> = [];
    let attempt = 0;
    route((_path, options) => {
      calls.push(options);
      attempt += 1;
      return attempt === 1
        ? Promise.reject(new ApiError('DEPENDENCY_UNAVAILABLE', 'x', 'r', 503))
        : envelope({ id: 'l-9', code: 'RAK-A1', active: true, version_no: 1 });
    });
    mount();
    const form = await screen.findByRole('form', { name: 'Tambah lokasi' });
    fireEvent.change(within(form).getByLabelText('Gudang'), { target: { value: 'w-2' } });
    fireEvent.change(within(form).getByLabelText('Kode'), { target: { value: 'rak-a1' } });
    fireEvent.change(within(form).getByLabelText('Nama'), { target: { value: 'Rak A1' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Simpan lokasi' }));
    expect(await screen.findByText(/Hasil belum pasti/)).toBeInTheDocument();
    fireEvent.click(within(form).getByRole('button', { name: 'Simpan lokasi' }));
    expect(await screen.findByText('Lokasi tersimpan.')).toBeInTheDocument();
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      idempotent: true,
      body: { warehouse_id: 'w-2', code: 'RAK-A1', name: 'Rak A1', sellable: true },
    });
    expect(calls[1]!.idempotencyKey).toBe(calls[0]!.idempotencyKey);
  });

  it('explains in plain words why a location cannot be deactivated', async () => {
    route((path) => {
      expect(path).toBe('/api/v1/stock-locations/l-1/deactivate');
      return Promise.reject(
        new ApiError('STATE_CONFLICT', 'x', 'r', 409, [
          { field: 'id', code: 'HAS_STOCK', message: 'HAS_STOCK' },
          { field: 'id', code: 'OPEN_SALES_ORDER', message: 'OPEN_SALES_ORDER' },
        ]),
      );
    });
    mount();
    await screen.findByText('RAK-UTAMA');
    fireEvent.click(screen.getByRole('button', { name: 'Nonaktifkan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ya, nonaktifkan' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Lokasi masih dipakai:');
    expect(alert).toHaveTextContent('masih ada stok atau stok dipesan');
    expect(alert).toHaveTextContent('ada pesanan penjualan yang belum selesai');
    const call = state.request.mock.calls.find(([, o]) => (o as { method?: string }).method)!;
    expect(call[1]).toMatchObject({ expectedVersion: 3, idempotent: true });
  });

  it('saves name and sellable with the current version and refreshes', async () => {
    route((path, options) => {
      expect(path).toBe('/api/v1/stock-locations/l-1');
      expect(options).toMatchObject({
        method: 'PATCH',
        expectedVersion: 3,
        body: { name: 'Rak Depan', sellable: false, expected_version: 3 },
      });
      return envelope({ id: 'l-1', code: 'RAK-UTAMA', active: true, version_no: 4 });
    });
    mount();
    const form = await screen.findByRole('form', { name: 'Simpan RAK-UTAMA' });
    const save = within(form).getByRole('button', { name: 'Simpan' });
    expect(save).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('Nama'), { target: { value: 'Rak Depan' } });
    fireEvent.click(within(form).getByLabelText(/boleh dijual/));
    fireEvent.click(save);
    await waitFor(() =>
      expect(
        state.request.mock.calls.filter(([p]) => String(p).startsWith('/api/v1/stock-locations?'))
          .length,
      ).toBeGreaterThan(1),
    );
  });

  it('read-only users see the list without forms or buttons', async () => {
    state.session.profile.permissions = ['admin.stock_location.read'];
    route(() => Promise.reject(new Error('no writes')));
    mount();
    expect(await screen.findByText('RAK-UTAMA')).toBeInTheDocument();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Nonaktifkan' })).not.toBeInTheDocument();
    expect(screen.getByText('Rak Utama')).toBeInTheDocument();
  });
});
