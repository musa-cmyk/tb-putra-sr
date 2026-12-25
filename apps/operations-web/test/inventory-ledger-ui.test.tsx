// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StockLedgerContent } from '../app/inventory/ledger/ledger-workspace';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import { stockLookup, stockLookupPermissions } from './helpers/stock-lookups';

const companyId = '74000000-0000-4000-8000-000000000001';
const warehouseId = '74000000-0000-4000-8000-000000000002';
const locationId = '74000000-0000-4000-8000-000000000003';
const skuId = '74000000-0000-4000-8000-000000000004';

const sessionState = vi.hoisted(() => ({
  accessToken: 'ledger-token',
  profile: {
    permissions: ['inventory.ledger.read'],
    session: {
      context: {
        company_id: '74000000-0000-4000-8000-000000000001',
        branch_id: null,
        warehouse_id: '74000000-0000-4000-8000-000000000002',
        counter_id: null,
      },
    },
  },
}));

vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

const ledgerEntry = {
  id: '74000000-0000-4000-8000-000000000005',
  inventory_posting_id: '74000000-0000-4000-8000-000000000006',
  sequence_no: 1,
  occurred_at: '2026-09-27T06:00:00.000Z',
  posted_at: '2026-09-27T06:00:01.000Z',
  correlation_id: 'corr-transfer-001',
  sku_id: skuId,
  sku: 'SKU-SEMEN-001',
  product_code: 'PRD-SEMEN',
  product_name: 'Semen Portland',
  stock_location_id: locationId,
  location_code: 'SELLABLE',
  location_name: 'Rak Penjualan',
  location_type: 'WAREHOUSE',
  branch_id: null,
  warehouse_id: warehouseId,
  movement_type: 'TRANSFER_IN',
  qty_delta_base: '9007199254740991.1234',
  balance_after_base: '-0.0001',
  reason_code_id: null,
  posting_type: 'TRANSFER',
  reference_type: 'STOCK_TRANSFER',
  reference_id: '74000000-0000-4000-8000-000000000007',
  reference_line_id: '74000000-0000-4000-8000-000000000008',
  reversal_of_id: null,
};

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '74000000-0000-4000-8000-000000000099',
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

describe('F2-A.7b stock ledger history UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    sessionState.profile.permissions = ['inventory.ledger.read', ...stockLookupPermissions];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json(envelope([ledgerEntry], 'next-ledger')),
    );
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders ledger, source evidence, and exact decimal strings without numeric coercion', async () => {
    render(<StockLedgerContent />, { wrapper: Wrapper });

    expect(await screen.findAllByText('SKU-SEMEN-001')).not.toHaveLength(0);
    expect(screen.getAllByText('Semen Portland')).not.toHaveLength(0);
    expect(screen.getAllByText('Transfer masuk', { selector: '.status-badge' })).not.toHaveLength(
      0,
    );
    expect(screen.getAllByText('9.007.199.254.740.991,1234')[0]).toHaveAttribute(
      'title',
      '9007199254740991.1234',
    );
    expect(screen.getAllByText('-0,0001')).not.toHaveLength(0);
    // Evidence stays available, folded away from the daily columns.
    expect(screen.getAllByText('Data teknis untuk audit')).not.toHaveLength(0);
    expect(screen.getAllByText('STOCK_TRANSFER')).not.toHaveLength(0);
    expect(screen.getAllByText(ledgerEntry.reference_id)).not.toHaveLength(0);
    expect(screen.getAllByText('corr-transfer-001')).not.toHaveLength(0);
    expect(screen.getAllByText(ledgerEntry.reference_line_id)).not.toHaveLength(0);
  });

  it('AC-INV-01-03 initial stock-link scope applies to the first read, pagination and explicit reset', async () => {
    const urls: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = new URL(requestUrl(input), 'http://local.test');
      const lookup = names(url);
      if (lookup) return lookup;
      urls.push(url);
      return json(envelope([ledgerEntry], url.searchParams.has('cursor') ? null : 'next-ledger'));
    });
    const user = userEvent.setup();
    render(<StockLedgerContent initialScope={{ warehouseId, locationId, skuId }} />, {
      wrapper: Wrapper,
    });
    await screen.findAllByText('SKU-SEMEN-001');
    const first = urls.find((url) => url.pathname === '/api/v1/inventory-ledger')!;
    expect(first.searchParams.get('warehouse_id')).toBe(warehouseId);
    expect(first.searchParams.get('location_id')).toBe(locationId);
    expect(first.searchParams.get('sku_id')).toBe(skuId);
    expect(screen.getByLabelText('Gudang')).toHaveValue(warehouseId);
    expect(screen.getByLabelText('Rak')).toHaveValue(locationId);
    expect(screen.getByText(/Hanya barang/)).toHaveTextContent('Hanya barang: Semen Portland');

    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('next-ledger'));
    expect(urls.at(-1)?.searchParams.get('warehouse_id')).toBe(warehouseId);
    expect(urls.at(-1)?.searchParams.get('location_id')).toBe(locationId);
    expect(urls.at(-1)?.searchParams.get('sku_id')).toBe(skuId);

    await user.click(screen.getByRole('button', { name: 'Bersihkan filter' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.has('sku_id')).toBe(false));
    expect(urls.at(-1)?.searchParams.has('warehouse_id')).toBe(false);
    expect(urls.at(-1)?.searchParams.has('location_id')).toBe(false);
    expect(urls.at(-1)?.searchParams.has('cursor')).toBe(false);
    expect(urls.at(-1)?.searchParams.has('company_id')).toBe(false);
    expect(screen.queryByText(/Hanya barang/)).not.toBeInTheDocument();
    expect(new Headers(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).get('X-Company-Id')).toBe(
      companyId,
    );
  });

  it('PRD 15.2 initial scoped empty result is labeled filtered-empty, not empty history', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => json(envelope([])));
    render(<StockLedgerContent initialScope={{ skuId }} />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Tidak ada pergerakan stok yang cocok dengan filter ini.'),
    ).toBeVisible();
    expect(
      screen.queryByText('Belum ada pergerakan stok di cabang/gudang Anda.'),
    ).not.toBeInTheDocument();
  });

  it('sends only canonical INV-02 filters and preserves stable cursor pagination', async () => {
    const urls: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = new URL(requestUrl(input), 'http://local.test');
      const lookup = names(url);
      if (lookup) return lookup;
      urls.push(url);
      return json(envelope([ledgerEntry], url.searchParams.has('cursor') ? null : 'next-ledger'));
    });
    const user = userEvent.setup();
    render(<StockLedgerContent />, { wrapper: Wrapper });
    await screen.findAllByText('SKU-SEMEN-001');

    await user.type(screen.getByLabelText('Cari produk atau SKU'), ' semen ');
    await screen.findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(screen.getByLabelText('Gudang'), 'Gudang Utama');
    await screen.findByRole('option', { name: 'Rak Utama' });
    await user.selectOptions(screen.getByLabelText('Rak'), 'Rak Utama');
    await user.selectOptions(screen.getByLabelText('Jenis pergerakan'), 'TRANSFER_IN');
    await user.selectOptions(screen.getByLabelText('Jenis dokumen sumber'), 'Transfer diterima');
    fireEvent.change(screen.getByLabelText('Waktu mulai'), {
      target: { value: '2026-09-01T08:30' },
    });
    fireEvent.change(screen.getByLabelText('Waktu akhir'), {
      target: { value: '2026-09-30T17:00' },
    });
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));

    await waitFor(() => expect(urls.at(-1)?.searchParams.get('q')).toBe('semen'));
    expect(urls.at(-1)?.searchParams.get('warehouse_id')).toBe(warehouseId);
    expect(urls.at(-1)?.searchParams.get('location_id')).toBe(locationId);
    expect(urls.at(-1)?.searchParams.get('movement_type')).toBe('TRANSFER_IN');
    expect(urls.at(-1)?.searchParams.get('reference_type')).toBe('TRANSFER_RECEIPT');
    expect(urls.at(-1)?.searchParams.get('occurred_at_gte')).toBe(
      new Date('2026-09-01T08:30').toISOString(),
    );
    expect(urls.at(-1)?.searchParams.get('occurred_at_lte')).toBe(
      new Date('2026-09-30T17:00').toISOString(),
    );
    expect(urls.at(-1)?.searchParams.get('page_size')).toBe('25');

    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('next-ledger'));
    expect(screen.getByRole('button', { name: 'Halaman sebelumnya' })).toBeEnabled();

    expect(
      new Headers(vi.mocked(globalThis.fetch).mock.calls.at(-1)?.[1]?.headers).get('X-Company-Id'),
    ).toBe(companyId);
  });

  it('distinguishes empty and filtered-empty states', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => json(envelope([])));
    const user = userEvent.setup();
    render(<StockLedgerContent />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Belum ada pergerakan stok di cabang/gudang Anda.'),
    ).toBeVisible();

    await user.type(screen.getByLabelText('Cari produk atau SKU'), 'tidak ada');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    expect(
      await screen.findByText('Tidak ada pergerakan stok yang cocok dengan filter ini.'),
    ).toBeVisible();
  });

  it('renders fail-closed forbidden and retryable error states without ledger evidence', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json({ error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' } }, 403),
    );
    const { unmount } = render(<StockLedgerContent />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Anda tidak diizinkan melihat buku stok di cabang/gudang ini.'),
    ).toBeVisible();
    expect(screen.queryByText('corr-transfer-001')).not.toBeInTheDocument();
    unmount();

    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      json({ error: { code: 'UNAVAILABLE', message: 'offline' } }, 503),
    );
    render(<StockLedgerContent />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: 'Coba lagi' })).toBeVisible();
    expect(screen.queryByText('corr-transfer-001')).not.toBeInTheDocument();
  });

  it('announces the loading state', () => {
    vi.mocked(globalThis.fetch).mockImplementation(() => new Promise<Response>(() => undefined));
    render(<StockLedgerContent />, { wrapper: Wrapper });
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Memuat riwayat buku stok…');
  });
});
