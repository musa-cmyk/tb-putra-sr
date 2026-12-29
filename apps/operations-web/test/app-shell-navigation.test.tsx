// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeNavHref, AppHeader } from '../app/components/app-header';
import { resetAttention } from '../app/lib/attention';
import { LocaleProvider } from '../app/lib/i18n';
import HomePage from '../app/page';

// UI-SHELL-01 (keputusan Owner 16 Nov 2026): navigasi samping hitam-merah, dikelompokkan per
// pekerjaan. Tautan hanya penunjuk jalan; otorisasi tetap di server.
interface ShellState {
  permissions: string[];
  pathname: string | null;
  logout: ReturnType<typeof vi.fn>;
  branch: string | null;
}
const state: ShellState = vi.hoisted(() => ({
  permissions: [],
  pathname: '/',
  logout: vi.fn(),
  branch: 'branch-1',
}));
vi.mock('../app/providers', () => ({
  useSession: () => ({
    status: 'authenticated',
    accessToken: 'synthetic-shell-fixture',
    logout: state.logout,
    profile: {
      user: { id: 'u', username: 'kasir', account_status: 'ACTIVE', mfa_enabled: false },
      permissions: state.permissions,
      session: {
        id: 'shell-session',
        context: { company_id: 'company-1', branch_id: state.branch },
      },
    },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => state.pathname,
}));

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}
const nav = () => within(screen.getByRole('navigation', { name: 'Primary navigation' }));

beforeEach(() => {
  localStorage.clear();
  state.permissions = [];
  state.pathname = '/';
  state.branch = 'branch-1';
  state.logout.mockReset();
});
afterEach(() => cleanup());

describe('UI-BADGE-01 angka menu dan nama cabang', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetAttention();
  });
  it('numbers the entries that need work, keeps their names, and names the branch in use', async () => {
    vi.useFakeTimers();
    state.permissions = [
      'inventory.balance.read',
      'inventory.opname.read',
      'inventory.opname.post',
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const data = url.includes('/me/contexts')
        ? {
            branches: [
              { id: 'branch-1', name: 'Toko Pusat' },
              { id: 'branch-2', name: 'TB SMU' },
            ],
            counters: [],
          }
        : url.includes('/low-stock')
          ? { total: 12 }
          : [{ id: 'o1' }];
      return new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    render(<AppHeader />, { wrapper: Wrapper });
    expect(screen.getByLabelText('Konteks')).toHaveTextContent('Cabang terpilih');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_700);
    });
    expect(screen.getByLabelText('Konteks')).toHaveTextContent('Toko Pusat');
    const stock = nav().getByRole('link', { name: 'Stok minimum' });
    expect(stock.querySelector('.menu-badge')).toHaveTextContent('12');
    expect(stock.querySelector('.menu-badge')).toHaveAttribute('data-tone', 'bad');
    expect(stock).toHaveAccessibleDescription('12 barang di bawah stok minimum');
    expect(
      nav().getByRole('link', { name: 'Stok opname' }).querySelector('.menu-badge'),
    ).toHaveTextContent('1');
    expect(nav().getByRole('link', { name: 'Beranda' }).querySelector('.menu-badge')).toBeNull();
  });
});

describe('UI-SHELL-01 app navigation', () => {
  it('shows only links allowed by the session permissions, grouped by work area', () => {
    state.permissions = ['sales.order.create', 'cash.session.read', 'inventory.balance.read'];
    render(<AppHeader />, { wrapper: Wrapper });
    expect(nav().getByRole('link', { name: 'Kasir' })).toHaveAttribute('href', '/pos');
    expect(nav().getByRole('link', { name: 'Kas' })).toHaveAttribute('href', '/cash/sessions');
    expect(nav().getByRole('link', { name: 'Persediaan' })).toHaveAttribute('href', '/inventory');
    // UI-ICON-01: every menu entry carries a decorative icon; the label stays the accessible name.
    for (const entry of nav().getAllByRole('link'))
      expect(entry.querySelector('svg.ui-icon[aria-hidden="true"]')).not.toBeNull();
    expect(nav().getByText('Penjualan')).toBeInTheDocument();
    expect(nav().getByText('Kas & pembayaran')).toBeInTheDocument();
    expect(nav().getByText('Gudang')).toBeInTheDocument();
    expect(nav().queryByText('Pengaturan')).not.toBeInTheDocument();
    expect(nav().queryByRole('link', { name: 'Persetujuan' })).not.toBeInTheDocument();
    expect(nav().queryByRole('link', { name: 'Pembelian' })).not.toBeInTheDocument();
    // Beranda, Konteks and Keamanan are always reachable.
    expect(nav().getByRole('link', { name: 'Beranda' })).toHaveAttribute('href', '/');
    expect(nav().getByRole('link', { name: 'Konteks' })).toHaveAttribute('href', '/select-context');
    expect(nav().getByRole('link', { name: 'Keamanan' })).toHaveAttribute('href', '/security');
  });

  it('keeps every former header link reachable for a full-permission profile', () => {
    state.permissions = [
      'sales.order.create',
      'sales.order.read',
      'cash.session.read',
      'payment.receipt.read',
      'delivery.order.read',
      'admin.employee.read',
      'sales.runtime.configure',
      'admin.reason_code.read',
      'sales.price.override',
      'pricing.manual_limit.manage',
      'purchase.order.read',
      'report.read',
      'migration.read',
      'public.site.read',
      'public.product.read',
      'public.branch.read',
      'master.price_list.read',
      'master.customer.read',
      'approval.request.read',
      'master.product.read',
      'inventory.balance.read',
      'inventory.ledger.read',
      'inventory.reservation.read',
      'inventory.adjustment.read',
      'inventory.opname.read',
      'transfer.read',
      'admin.stock_location.read',
      'admin.branch.read',
      'audit.read',
    ];
    render(<AppHeader />, { wrapper: Wrapper });
    const hrefs = nav()
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'));
    expect(new Set(hrefs)).toEqual(
      new Set([
        '/',
        '/pos',
        '/sales/orders',
        '/sales/manual-pricing',
        '/delivery',
        '/cash/sessions',
        '/payments/receipts',
        '/inventory',
        '/inventory/minimum',
        '/inventory/ledger',
        '/inventory/reservations',
        '/inventory/adjustments',
        '/inventory/opname',
        '/inventory/transfers',
        '/admin/stock-locations',
        '/purchasing',
        '/master/products',
        '/master/customers',
        '/master/pricing',
        '/master/pricing/manual-limits',
        '/approvals',
        '/reports/sales',
        '/reports',
        '/admin/audit',
        '/admin/access',
        '/admin/organization',
        '/admin/employees',
        '/admin/reason-codes',
        '/admin/sales-runtime',
        '/admin/import',
        '/admin/migration',
        '/admin/publication/site',
        '/admin/publication/products',
        '/admin/publication/branches',
        '/select-context',
        '/security',
      ]),
    );
    expect(hrefs).toHaveLength(new Set(hrefs).size);
  });

  it('marks exactly the most specific matching link as the current page', () => {
    state.permissions = ['master.price_list.read', 'pricing.manual_limit.manage'];
    state.pathname = '/master/pricing/manual-limits/abc';
    render(<AppHeader />, { wrapper: Wrapper });
    expect(nav().getByRole('link', { name: 'Batas potongan' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(nav().getByRole('link', { name: 'Daftar harga' })).not.toHaveAttribute('aria-current');
    expect(nav().getByRole('link', { name: 'Beranda' })).not.toHaveAttribute('aria-current');
  });

  it('opens and closes the small-screen menu with an accessible toggle', () => {
    render(<AppHeader />, { wrapper: Wrapper });
    const toggle = screen.getByRole('button', { name: 'Menu' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'app-sidebar-panel');
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Tutup' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the user and active context, follows the language, and signs out', () => {
    state.branch = null;
    state.permissions = ['purchase.order.read'];
    render(<AppHeader />, { wrapper: Wrapper });
    expect(screen.getByText('kasir')).toBeInTheDocument();
    expect(screen.getByLabelText('Konteks')).toHaveTextContent('Perusahaan');
    fireEvent.change(screen.getByRole('combobox', { name: 'Bahasa' }), {
      target: { value: 'en-US' },
    });
    expect(nav().getByRole('link', { name: 'Purchasing' })).toHaveAttribute('href', '/purchasing');
    expect(nav().getByRole('link', { name: 'Home' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(state.logout).toHaveBeenCalledTimes(1);
  });
});

describe('UI-SHELL-02 home shortcuts', () => {
  // DASH-01 cards load in the background; these tests cover the shortcuts only.
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => undefined));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  it('lists only the daily tasks the user may open and asks for a branch first', () => {
    state.branch = null;
    state.permissions = ['sales.order.create', 'cash.session.read'];
    render(<HomePage />, { wrapper: Wrapper });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Selamat datang, kasir');
    const shortcuts = within(screen.getByRole('list'));
    expect(shortcuts.getByRole('link', { name: /Kasir/ })).toHaveAttribute('href', '/pos');
    expect(shortcuts.getByRole('link', { name: 'Kas' })).toHaveAttribute('href', '/cash/sessions');
    expect(shortcuts.getAllByRole('link')).toHaveLength(2);
    expect(screen.getByText(/Pilih cabang dan loket dulu/)).toBeInTheDocument();
  });

  it('UI-HOME-02 puts the main menu first, each tile with an icon, report only with both permissions', () => {
    state.permissions = ['sales.order.create', 'payment.receipt.read', 'report.read'];
    render(<HomePage />, { wrapper: Wrapper });
    expect(screen.getByRole('heading', { level: 2, name: 'Menu utama' })).toBeInTheDocument();
    const shortcuts = within(screen.getByRole('list'));
    const links = shortcuts.getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/pos', '/payments/receipts']);
    for (const link of links) {
      const icon = link.querySelector('svg.ui-icon');
      expect(icon).not.toBeNull();
      expect(icon).toHaveAttribute('aria-hidden', 'true');
    }
    cleanup();
    state.permissions = ['report.read', 'sales.order.read'];
    render(<HomePage />, { wrapper: Wrapper });
    expect(
      within(screen.getByRole('list')).getByRole('link', { name: /^Laporan/ }),
    ).toHaveAttribute('href', '/reports/sales');
  });

  it('explains an account without work permissions instead of showing an empty grid', () => {
    render(<HomePage />, { wrapper: Wrapper });
    expect(screen.getByRole('heading', { name: 'Belum ada menu kerja' })).toBeInTheDocument();
    expect(screen.queryByText(/Pilih cabang dan loket dulu/)).not.toBeInTheDocument();
  });
});

describe('activeNavHref', () => {
  it('prefers the longest prefix and never matches partial segments', () => {
    const hrefs = ['/', '/inventory', '/inventory/ledger', '/master/pricing'];
    expect(activeNavHref('/inventory/ledger', hrefs)).toBe('/inventory/ledger');
    expect(activeNavHref('/inventory/adjustments/1', hrefs)).toBe('/inventory');
    expect(activeNavHref('/inventoryx', hrefs)).toBeNull();
    expect(activeNavHref('/', hrefs)).toBe('/');
    expect(activeNavHref('/unknown', hrefs)).toBeNull();
    expect(activeNavHref(null, hrefs)).toBeNull();
  });
});
