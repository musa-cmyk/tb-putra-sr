// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InventoryOverviewContent,
  StockReservationsContent,
} from '../app/inventory/inventory-workspaces';
import { CurrentStockContent } from '../app/inventory/stock/stock-workspace';
import { StockLedgerContent } from '../app/inventory/ledger/ledger-workspace';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const state = vi.hoisted(() => ({
  accessToken: 'inventory-workspace',
  profile: {
    permissions: [
      'inventory.balance.read',
      'inventory.reservation.read',
      'transfer.read',
      'inventory.ledger.read',
    ],
    session: { context: { company_id: '94000000-0000-4000-8000-000000000001' } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => state }));
const summary = {
  sku_id: '94000000-0000-4000-8000-000000000002',
  sku: 'SKU-INV',
  product_name: 'Inventory fixture',
  base_unit_code: 'PCS',
  warehouse_id: '94000000-0000-4000-8000-000000000003',
  warehouse_name: 'Gudang fixture',
  location_type: 'WAREHOUSE',
  on_hand: '900719925474099.1234',
  reserved: '1.0000',
  available: '900719925474098.1234',
  in_transit: '0.0000',
  negative_stock_anomaly: false,
  open_discrepancy_count: 0,
};
const reservation = {
  id: '94000000-0000-4000-8000-000000000004',
  sku: 'SKU-INV',
  base_unit_code: 'PCS',
  location_code: 'WAREHOUSE',
  status: 'PARTIAL',
  quantity_reserved_base: '5.0000',
  quantity_consumed_base: '1.0000',
  quantity_remaining_base: '4.0000',
  document_no: 'TRF-INV',
  stock_transfer_id: '94000000-0000-4000-8000-000000000005',
  version_no: 2,
  updated_at: '2026-10-06T00:00:00Z',
};
const envelope = (data: unknown, next: string | null = null) => ({
  data,
  meta: {
    request_id: 'workspace',
    server_time: '2026-10-06T00:00:00Z',
    data_as_of: '2026-10-06T00:00:00Z',
    next_cursor: next,
  },
});
const json = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  );
function Wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}

describe('F2-A overview and reservation workspaces', () => {
  let session: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    session = bindAuthenticatedApiSession(state);
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) =>
      json(
        envelope(
          (input instanceof Request ? input.url : input.toString()).includes('inventory-summary')
            ? [summary]
            : (input instanceof Request ? input.url : input.toString()).includes(
                  'stock-reservations',
                )
              ? [reservation]
              : [],
        ),
      ),
    );
  });
  afterEach(() => {
    cleanup();
    session.dispose();
    vi.restoreAllMocks();
  });
  it('renders exact stock quantities, custody guidance, freshness and permission-aware navigation', async () => {
    render(<InventoryOverviewContent />, { wrapper: Wrapper });
    expect(await screen.findByText('900.719.925.474.099,1234')).toHaveAttribute(
      'title',
      '900719925474099.1234',
    );
    expect(
      screen.getByLabelText(/Stok yang sedang dikirim antar gudang tidak dihitung/),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Stok per lokasi' })).toHaveAttribute(
      'href',
      '/inventory/stock',
    );
    expect(screen.getByText(/Data per/)).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Penyesuaian' })).not.toBeInTheDocument();
  });
  it('renders reservation lineage, base quantities and history without any release/stock command', async () => {
    render(<StockReservationsContent />, { wrapper: Wrapper });
    expect(await screen.findByRole('link', { name: 'TRF-INV' })).toHaveAttribute(
      'href',
      `/inventory/transfers/${reservation.stock_transfer_id}`,
    );
    expect(screen.getByText('4')).toHaveAttribute('title', '4.0000');
    expect(screen.getByText('Sebagian keluar', { selector: 'span' })).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /release|lepaskan|post/i }),
    ).not.toBeInTheDocument();
  });
  it('applies canonical reservation filters and stable cursor pagination', async () => {
    const urls: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
        'http://localhost',
      );
      urls.push(url);
      return json(
        envelope([reservation], url.searchParams.has('cursor') ? null : 'reservation-next'),
      );
    });
    const user = userEvent.setup();
    render(<StockReservationsContent />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: 'TRF-INV' });
    await user.type(screen.getByLabelText('Cari SKU atau dokumen'), ' TRF ');
    await user.selectOptions(screen.getByLabelText('Status'), 'PARTIAL');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('q')).toBe('TRF'));
    expect(urls.at(-1)?.searchParams.get('status')).toBe('PARTIAL');
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('reservation-next'));
    expect(screen.getByRole('button', { name: 'Sebelumnya' })).toBeEnabled();
  });
  it.each([InventoryOverviewContent, StockReservationsContent])(
    'renders empty and forbidden without leaking evidence',
    async (Content) => {
      vi.mocked(globalThis.fetch).mockImplementation(() => json(envelope([])));
      const mounted = render(<Content />, { wrapper: Wrapper });
      expect(
        (await screen.findAllByText('Tidak ada bukti untuk akses atau filter ini.')).length,
      ).toBeGreaterThan(0);
      mounted.unmount();
      vi.mocked(globalThis.fetch).mockImplementation(() =>
        json({ error: { code: 'SCOPE_FORBIDDEN', message: 'private tenant details' } }, 403),
      );
      render(<Content />, { wrapper: Wrapper });
      expect((await screen.findAllByText(/tidak diizinkan/)).length).toBeGreaterThan(0);
      expect(screen.queryByText('SKU-INV')).not.toBeInTheDocument();
      expect(screen.queryByText(/private tenant/)).not.toBeInTheDocument();
    },
  );
  it('shows loading and a safe server-failure retry', async () => {
    let resolve!: (value: Response) => void;
    vi.mocked(globalThis.fetch).mockImplementation(
      () =>
        new Promise<Response>((finish) => {
          resolve = finish;
        }),
    );
    render(<StockReservationsContent />, { wrapper: Wrapper });
    expect(screen.getByText('Memuat persediaan…')).toHaveAttribute('role', 'status');
    resolve(
      new Response(
        JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'private details' } }),
        { status: 500 },
      ),
    );
    expect(await screen.findByRole('button', { name: 'Coba lagi' })).toBeVisible();
    expect(screen.queryByText('private details')).not.toBeInTheDocument();
  });
  it.each([
    InventoryOverviewContent,
    StockReservationsContent,
    CurrentStockContent,
    StockLedgerContent,
  ])(
    'hides previously cached inventory evidence after a fresh read is forbidden',
    async (Content) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let denied = false;
      const stock = {
        ...summary,
        sku: 'CACHE-SECRET',
        product_code: 'CACHE',
        base_unit_name: 'Piece',
        location_code: 'RACK',
        location_name: 'Rack',
        stock_location_id: reservation.id,
        warehouse_code: 'WH',
        updated_at: reservation.updated_at,
        last_ledger_id: null,
      };
      const ledger = {
        ...stock,
        id: reservation.id,
        occurred_at: reservation.updated_at,
        qty_delta_base: '1.0000',
        balance_after_base: '1.0000',
        movement_type: 'ADJUSTMENT_IN',
        reference_type: 'STOCK_ADJUSTMENT',
        reference_id: reservation.id,
        reference_line_id: null,
        correlation_id: 'cache-fixture',
      };
      vi.mocked(globalThis.fetch).mockImplementation((input) => {
        if (denied)
          return json(
            { error: { code: 'SCOPE_FORBIDDEN', message: 'private tenant details' } },
            403,
          );
        const path = input instanceof Request ? input.url : input.toString();
        const item = path.includes('stock-reservations')
          ? { ...reservation, sku: 'CACHE-SECRET' }
          : path.includes('inventory-ledger')
            ? ledger
            : stock;
        return json(envelope(path.includes('inventory-reconciliation') ? [] : [item]));
      });
      render(
        <QueryClientProvider client={client}>
          <LocaleProvider>
            <Content />
          </LocaleProvider>
        </QueryClientProvider>,
      );
      await screen.findAllByText(/CACHE-SECRET/);
      denied = true;
      await act(async () => {
        await client.invalidateQueries();
      });
      await waitFor(() => expect(screen.queryByText(/CACHE-SECRET/)).not.toBeInTheDocument());
      expect(screen.queryByText(/private tenant details/)).not.toBeInTheDocument();
      expect((await screen.findAllByText(/tidak diizinkan/)).length).toBeGreaterThan(0);
    },
  );
});
