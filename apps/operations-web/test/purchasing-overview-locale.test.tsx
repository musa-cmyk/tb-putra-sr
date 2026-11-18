// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../app/lib/i18n';
import { PurchasingOverview } from '../app/purchasing/purchasing-workspaces';

const state = vi.hoisted(() => ({ permissions: [] as string[] }));
vi.mock('../app/providers', () => ({
  useSession: () => ({
    status: 'authenticated',
    accessToken: 'synthetic-overview-fixture',
    logout: vi.fn(),
    profile: {
      permissions: state.permissions,
      session: { id: 'overview-session', context: { company_id: 'overview-company' } },
    },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/purchasing',
}));
const cards = [
  ['master.supplier.read', 'Suppliers', '/purchasing/suppliers'],
  ['purchase.order.read', 'Purchase Order', '/purchasing/orders'],
  ['purchase.order.read', 'Receiving queue', '/purchasing/receiving'],
  ['purchase.receipt.read', 'Goods Receipt', '/purchasing/goods-receipts'],
  ['payable.invoice.read', 'Supplier invoices', '/purchasing/invoices'],
  ['master.sku_receipt_policy.read', 'SKU batch / expiry policies', '/purchasing/receipt-policies'],
] as const;
let client: QueryClient;
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}
function english() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Bahasa' }), {
    target: { value: 'en-US' },
  });
}
function overviewNav() {
  return within(screen.getByRole('navigation', { name: /^(Pembelian|Purchasing)$/ }));
}
beforeEach(() => {
  localStorage.clear();
  state.permissions = [...new Set(cards.map(([permission]) => permission))];
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  cleanup();
  client.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PRD-ADM-008 / BR-14 / AC-GEN-035: overview Purchasing bilingual', () => {
  it('translates all authorized cards, workflow and notices while keeping the same routes in both directions', () => {
    render(<PurchasingOverview />, { wrapper: Wrapper });
    expect(overviewNav().getByRole('link', { name: 'Pemasok' })).toHaveAttribute(
      'href',
      '/purchasing/suppliers',
    );
    expect(screen.getByText('Profil, termin dan kontak pemasok.')).toBeInTheDocument();
    english();
    expect(overviewNav().getAllByRole('link')).toHaveLength(6);
    for (const [, title, path] of cards)
      expect(overviewNav().getByRole('link', { name: title })).toHaveAttribute('href', path);
    for (const description of [
      'Supplier profiles, terms and contacts.',
      'Drafts, commercial snapshots, approval and receiving progress.',
      'Approved POs with a remaining quantity open for receiving.',
      'Receiving, stock posting and linked reversals.',
      'Drafts and commercial matching. AP posting is not available.',
      'Explicit requirements per SKU and effective interval.',
    ])
      expect(overviewNav().getByText(description)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Purchasing workflow' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Approval and posting are separate steps. All statuses and quantities come from the server.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Posted GRs are immutable. Corrections use linked reversals; stock changes through canonical Inventory commands.',
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(
      screen.getByText('Submit the PO for an independent checker decision.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Create a GR from the PO queue, then post according to the effective policy.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Post|Create receipt|Approve/ }),
    ).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
      target: { value: 'id-ID' },
    });
    expect(screen.getByRole('heading', { name: 'Alur pembelian' })).toBeInTheDocument();
    expect(overviewNav().getByRole('link', { name: 'Antrean penerimaan' })).toHaveAttribute(
      'href',
      '/purchasing/receiving',
    );
  });
  it('policy-only permission exposes only the policy card after switching language', () => {
    state.permissions = ['master.sku_receipt_policy.read'];
    render(<PurchasingOverview />, { wrapper: Wrapper });
    english();
    expect(overviewNav().getAllByRole('link')).toHaveLength(1);
    expect(
      overviewNav().getByRole('link', { name: 'SKU batch / expiry policies' }),
    ).toHaveAttribute('href', '/purchasing/receipt-policies');
    expect(
      overviewNav().queryByRole('link', { name: /Purchase Order|Pesanan pembelian/ }),
    ).not.toBeInTheDocument();
    expect(
      overviewNav().queryByText('Supplier profiles, terms and contacts.'),
    ).not.toBeInTheDocument();
  });
  it('no permission keeps the localized empty state and exposes no document cards', () => {
    state.permissions = [];
    render(<PurchasingOverview />, { wrapper: Wrapper });
    expect(
      screen.getByText(
        'Tidak ada workspace Purchasing yang dapat diakses dengan permission saat ini.',
      ),
    ).toBeInTheDocument();
    english();
    expect(
      screen.getByText('No Purchasing workspace is accessible with the current permissions.'),
    ).toBeInTheDocument();
    expect(overviewNav().queryAllByRole('link')).toHaveLength(0);
    expect(
      screen.queryByText('Drafts and commercial matching. AP posting is not available.'),
    ).not.toBeInTheDocument();
  });
  it('permission removal removes its card without resetting the selected locale', () => {
    state.permissions = ['purchase.order.read', 'purchase.receipt.read'];
    const view = render(<PurchasingOverview />, { wrapper: Wrapper });
    english();
    expect(overviewNav().getAllByRole('link')).toHaveLength(3);
    state.permissions = ['purchase.receipt.read'];
    view.rerender(<PurchasingOverview />);
    expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('en-US');
    expect(overviewNav().getAllByRole('link')).toHaveLength(1);
    expect(overviewNav().getByRole('link', { name: 'Goods Receipt' })).toBeInTheDocument();
    expect(overviewNav().queryByRole('link', { name: 'Receiving queue' })).not.toBeInTheDocument();
  });
});
