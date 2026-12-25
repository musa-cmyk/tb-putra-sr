// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CurrentStockContent } from '../app/inventory/stock/stock-workspace';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import { stockLookup, stockLookupPermissions } from './helpers/stock-lookups';

const companyId = '72000000-0000-4000-8000-000000000001';
const branchId = '72000000-0000-4000-8000-000000000002';
const warehouseId = '72000000-0000-4000-8000-000000000003';
const locationId = '72000000-0000-4000-8000-000000000004';
const skuId = '72000000-0000-4000-8000-000000000005';

const sessionState = vi.hoisted(() => ({
  accessToken: 'inventory-token',
  profile: {
    permissions: ['inventory.balance.read'],
    session: {
      context: {
        company_id: '72000000-0000-4000-8000-000000000001',
        branch_id: '72000000-0000-4000-8000-000000000002',
        warehouse_id: '72000000-0000-4000-8000-000000000003',
        counter_id: null,
      },
    },
  },
}));

vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

const stock = {
  company_id: companyId,
  sku_id: skuId,
  sku: 'SKU-SEMEN-001',
  product_id: '72000000-0000-4000-8000-000000000006',
  product_code: 'PRD-SEMEN',
  product_name: 'Semen Portland',
  base_unit_id: '72000000-0000-4000-8000-000000000007',
  base_unit_code: 'SAK',
  base_unit_name: 'Sak',
  stock_location_id: locationId,
  location_code: 'SELLABLE',
  location_name: 'Rak Penjualan',
  location_type: 'WAREHOUSE',
  branch_id: branchId,
  branch_code: 'CBG-01',
  branch_name: 'Cabang Utama',
  warehouse_id: warehouseId,
  warehouse_code: 'GDG-01',
  warehouse_name: 'Gudang Utama',
  on_hand: '9007199254740991.1234',
  reserved: '0.1000',
  available: '-0.0001',
  negative_stock_anomaly: true,
  version_no: 4,
  last_ledger_id: '72000000-0000-4000-8000-000000000008',
  updated_at: '2026-09-27T06:00:00.000Z',
};

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '72000000-0000-4000-8000-000000000099',
      server_time: '2026-09-27T06:00:00.000Z',
      data_as_of: '2026-09-27T05:59:59.000Z',
      freshness_status: 'CURRENT',
      next_cursor: nextCursor,
    },
  };
}

function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  );
}

/** Names for the filters; the stock and ledger rows themselves are answered by each test. */
function names(url: URL) {
  if (url.pathname === '/api/v1/stock-balances') return null;
  if (url.pathname === '/api/v1/me/contexts')
    return json(
      envelope({
        branches: [{ id: branchId, name: 'Toko Pusat' }],
        warehouses: [{ id: warehouseId, name: 'Gudang Utama' }],
      }),
    );
  return stockLookup(url, {
    company: companyId,
    warehouse: warehouseId,
    location: locationId,
    sku: skuId,
    reason: 'reason',
    skuUnit: 'unit',
  });
}

function requestUrl(input: RequestInfo | URL) {
  return input instanceof Request ? input.url : String(input);
}

function Wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

describe('F2-A.7a current stock UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    sessionState.profile.permissions = ['inventory.balance.read', ...stockLookupPermissions];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => json(envelope([stock], 'next-stock')));
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders canonical stock metadata, exact decimal strings, and a non-color anomaly label', async () => {
    render(<CurrentStockContent />, { wrapper: Wrapper });

    expect(await screen.findAllByText('SKU-SEMEN-001')).not.toHaveLength(0);
    expect(screen.getAllByText('Semen Portland')).not.toHaveLength(0);
    expect(screen.getAllByText('GDG-01 — Gudang Utama')).not.toHaveLength(0);
    expect(screen.getAllByText('SELLABLE — Rak Penjualan')).not.toHaveLength(0);
    expect(screen.getAllByText('9.007.199.254.740.991,1234')[0]).toHaveAttribute(
      'title',
      '9007199254740991.1234',
    );
    expect(screen.getAllByText('0,1')).not.toHaveLength(0);
    expect(screen.getAllByText('-0,0001')).not.toHaveLength(0);
    expect(screen.getAllByText('Peringatan: stok negatif')).not.toHaveLength(0);
    expect(screen.getByText(/Data per/)).toHaveTextContent('Terkini');
  });

  it('sends only canonical INV-01 filters and keeps cursor pagination stable', async () => {
    const urls: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = new URL(requestUrl(input), 'http://local.test');
      const lookup = names(url);
      if (lookup) return lookup;
      urls.push(url);
      return json(envelope([stock], url.searchParams.has('cursor') ? null : 'next-stock'));
    });
    const user = userEvent.setup();
    render(<CurrentStockContent />, { wrapper: Wrapper });
    await screen.findAllByText('SKU-SEMEN-001');

    await user.type(screen.getByLabelText('Cari produk atau SKU'), ' semen ');
    // Goods are found with the search box; places are chosen by name.
    await screen.findByRole('option', { name: 'Toko Pusat' });
    await user.selectOptions(screen.getByLabelText('Cabang'), 'Toko Pusat');
    await screen.findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(screen.getByLabelText('Gudang'), 'Gudang Utama');
    await screen.findByRole('option', { name: 'Rak Utama' });
    await user.selectOptions(screen.getByLabelText('Rak'), 'Rak Utama');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));

    await waitFor(() => expect(urls.at(-1)?.searchParams.get('q')).toBe('semen'));
    expect(urls.at(-1)?.searchParams.get('branch_id')).toBe(branchId);
    expect(urls.at(-1)?.searchParams.get('warehouse_id')).toBe(warehouseId);
    expect(urls.at(-1)?.searchParams.get('location_id')).toBe(locationId);
    expect(urls.at(-1)?.searchParams.get('page_size')).toBe('25');

    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('next-stock'));
    expect(screen.getByRole('button', { name: 'Halaman sebelumnya' })).toBeEnabled();

    expect(
      new Headers(vi.mocked(globalThis.fetch).mock.calls.at(-1)?.[1]?.headers).get('X-Company-Id'),
    ).toBe(companyId);
  });

  it('distinguishes empty and filtered-empty states', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => json(envelope([])));
    const user = userEvent.setup();
    render(<CurrentStockContent />, { wrapper: Wrapper });
    expect(await screen.findByText('Belum ada saldo stok di cabang/gudang Anda.')).toBeVisible();

    await user.type(screen.getByLabelText('Cari produk atau SKU'), 'tidak ada');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    expect(
      await screen.findByText('Tidak ada saldo stok yang cocok dengan filter ini.'),
    ).toBeVisible();
  });

  it('renders fail-closed forbidden and retryable API error states without stock rows', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json(
        {
          error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' },
          meta: { request_id: 'hidden-request' },
        },
        403,
      ),
    );
    const { unmount } = render(<CurrentStockContent />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Anda tidak diizinkan melihat saldo stok di cabang/gudang ini.'),
    ).toBeVisible();
    expect(screen.queryByText('SKU-SEMEN-001')).not.toBeInTheDocument();
    unmount();

    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json({ error: { code: 'UNAVAILABLE', message: 'offline' } }, 503),
    );
    render(<CurrentStockContent />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: 'Coba lagi' })).toBeVisible();
    expect(screen.queryByText('SKU-SEMEN-001')).not.toBeInTheDocument();
  });

  it('announces the loading state', () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise<Response>(() => undefined));
    render(<CurrentStockContent />, { wrapper: Wrapper });
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Memuat saldo stok…');
  });
});
