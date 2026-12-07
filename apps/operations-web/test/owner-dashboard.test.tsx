// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OwnerDashboard } from '../app/owner-dashboard';

// DASH-01: today's overview on the home page; each card follows its own permission.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-dash',
  profile: {
    permissions: [] as string[],
    user: { id: 'da100000-0000-4000-8000-000000000001' },
    session: {
      id: 'da100000-0000-4000-8000-000000000002',
      version_no: 1,
      context: { company_id: 'da100000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/lib/i18n', async (original) => ({
  ...(await original<object>()),
  useLocale: () => ({ locale: 'id-ID', setLocale: () => undefined }),
}));

const respond = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);
const all = [
  'report.read',
  'sales.order.read',
  'cash.session.read',
  'finance.receivable.read',
  'inventory.balance.read',
  'approval.request.read',
];
const fake = (input: unknown) => {
  const url = String(input);
  if (url.includes('/reports/sales-summary'))
    return respond({ totals: { invoices: 12, net_sales: '4500000.00', returns_settled: 1 } });
  if (url.includes('/cash-sessions'))
    return respond([
      { status: 'OPEN', expected_amount_cache: '750000.00' },
      { status: 'OPEN', expected_amount_cache: '250000.50' },
    ]);
  if (url.includes('/receivables'))
    return respond({
      totals: {
        outstanding: '3000000.00',
        d1_30: '500000.00',
        d31_60: '0.00',
        d61_90: '0.00',
        d90_plus: '100000.00',
      },
    });
  if (url.includes('/low-stock'))
    return respond({
      total: 2,
      items: [
        {
          sku_id: 'da100000-0000-4000-8000-000000000010',
          product_name: 'Semen 50 kg',
          on_hand: '3.0000',
          min_stock: '20.0000',
          base_unit_code: 'SAK',
        },
      ],
    });
  if (url.includes('/approval-requests')) return respond([{ id: 'a1' }, { id: 'a2' }]);
  return respond(null, 404);
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DASH-01 ringkasan hari ini', () => {
  it('semua kartu tampil dengan angka yang dijumlahkan dengan benar', async () => {
    session.profile.permissions = all;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => fake(input));
    render(<OwnerDashboard />, { wrapper });
    expect(
      await screen.findByRole('link', { name: 'Penjualan bersih hari ini: Rp 4.500.000' }),
    ).toHaveAttribute('href', '/reports/sales');
    expect(
      await screen.findByRole('link', { name: 'Uang di laci kas yang buka: Rp 1.000.000' }),
    ).toBeInTheDocument();
    expect(screen.getByText('2 laci kas buka')).toBeInTheDocument();
    expect(await screen.findByText('Lewat jatuh tempo Rp 600.000')).toBeInTheDocument();
    expect(await screen.findByText('2 barang di bawah stok minimum')).toBeInTheDocument();
    expect(screen.getByText('Semen 50 kg: 3.0000 / 20.0000 SAK')).toBeInTheDocument();
    expect(await screen.findByText('2 permintaan')).toBeInTheDocument();
  });

  it('kartu hanya untuk izin yang dimiliki; tanpa izin tidak ada ringkasan dan tidak ada permintaan', async () => {
    session.profile.permissions = ['inventory.balance.read'];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => fake(input));
    render(<OwnerDashboard />, { wrapper });
    expect(await screen.findByText('2 barang di bawah stok minimum')).toBeInTheDocument();
    expect(screen.queryByText(/Penjualan bersih/u)).not.toBeInTheDocument();
    expect(fetch.mock.calls.every(([u]) => String(u).includes('/low-stock'))).toBe(true);
    cleanup();
    fetch.mockClear();
    session.profile.permissions = [];
    render(<OwnerDashboard />, { wrapper });
    expect(screen.queryByText('Ringkasan hari ini')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('kartu yang gagal dibaca (misalnya di luar cakupan) tidak ditampilkan', async () => {
    session.profile.permissions = ['finance.receivable.read', 'inventory.balance.read'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/receivables') ? respond(null, 403) : fake(input),
    );
    render(<OwnerDashboard />, { wrapper });
    expect(await screen.findByText('2 barang di bawah stok minimum')).toBeInTheDocument();
    expect(screen.queryByText(/Piutang pelanggan/u)).not.toBeInTheDocument();
  });
});
