// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PurchasingEditor, SkuUnitSelector } from '../app/purchasing/purchasing-editor';
import { PurchasingLookup } from '../app/purchasing/purchasing-lookup';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const state = vi.hoisted(() => ({
  accessToken: 'lookup-test',
  profile: {
    permissions: ['master.product.read', 'master.sku.read', 'master.supplier.read'],
    session: {
      id: '78000000-0000-4000-8000-000000000001',
      context: {
        company_id: '78000000-0000-4000-8000-000000000002',
        branch_id: null,
        warehouse_id: null,
        counter_id: null,
      },
    },
  },
  logout: async () => {},
}));
vi.mock('../app/providers', () => ({ useSession: () => state }));
const permissions = [...state.profile.permissions];
const context = {
  accessToken: state.accessToken,
  companyId: state.profile.session.context.company_id,
  cacheScope: 'lookup-session',
};
const item = (n: number) => ({
  id: `78000000-0000-4000-8000-${String(n + 10).padStart(12, '0')}`,
  version_no: 1,
  name: `Produk ${n}`,
  sku: `SKU-${n}`,
  active: true,
});
const items = Array.from({ length: 101 }, (_, n) => item(n + 1));
const first = items.slice(0, 100);
const next = item(100).id;
const response = (data: unknown, next_cursor: string | null = null) =>
  new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: item(1).id,
        server_time: '2026-10-13T15:00:00Z',
        next_cursor,
      },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
const ready = (...args: Parameters<typeof response>) => Promise.resolve(response(...args));
function requestUrl(input: RequestInfo | URL) {
  return new URL(
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    'http://fixture.invalid',
  );
}
function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}
function SkuHarness() {
  const [value, setValue] = useState<Record<string, string>>({});
  return (
    <SkuUnitSelector
      context={context}
      value={value}
      skuOnly
      onChange={(field, entry) => setValue((previous) => ({ ...previous, [field]: entry }))}
    />
  );
}
let dispose: () => void;
beforeEach(() => {
  state.profile.permissions = [...permissions];
  state.profile.session.context.company_id = context.companyId;
  ({ dispose } = bindAuthenticatedApiSession(state));
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  dispose?.();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['Produk', 'SKU', 'Pemasok'] as const)(
  'UX-01 %s item 101 can be chosen through one explicitly requested next page',
  async (label) => {
    const user = userEvent.setup();
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestUrl(input);
      const rows = url.searchParams.has('cursor') ? [item(101)] : first;
      const cursor = url.searchParams.has('cursor') ? null : next;
      if (url.pathname === '/api/v1/master/products')
        return ready(label === 'SKU' ? [item(1)] : rows, label === 'SKU' ? null : cursor);
      if (url.pathname.endsWith('/skus')) return ready(rows, cursor);
      if (url.pathname === '/api/v1/master/suppliers')
        return ready({ items: rows, next_cursor: cursor });
      return ready({ warehouses: [] });
    });
    if (label === 'Pemasok') {
      render(
        <PurchasingEditor
          kind="invoices"
          context={context}
          pending={false}
          onSubmit={vi.fn()}
          onCancel={vi.fn()}
        />,
        { wrapper: Wrapper },
      );
    } else render(<SkuHarness />, { wrapper: Wrapper });
    if (label === 'SKU') {
      await screen.findByRole('option', { name: 'Produk 1' });
      await user.selectOptions(screen.getByLabelText('Produk'), item(1).id);
    }
    await screen.findByRole('option', { name: label === 'SKU' ? 'SKU-100' : 'Produk 100' });
    expect(screen.getByRole('combobox', { name: label })).toBeEnabled();
    expect(
      screen.queryByRole('option', { name: label === 'SKU' ? 'SKU-101' : 'Produk 101' }),
    ).not.toBeInTheDocument();
    const initialCalls = vi.mocked(fetch).mock.calls.length;
    await user.click(
      screen.getByRole('button', { name: `Pilihan ${label.toLowerCase()} berikutnya` }),
    );
    await screen.findByRole('option', { name: label === 'SKU' ? 'SKU-101' : 'Produk 101' });
    expect(vi.mocked(fetch).mock.calls.length).toBe(initialCalls + 1);
    await user.selectOptions(screen.getByLabelText(label), item(101).id);
    expect(screen.getByLabelText(label)).toHaveValue(item(101).id);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: `Pilihan ${label.toLowerCase()} berikutnya` }),
      ).toBeDisabled(),
    );
  },
);

function LookupHarness({ shape = 'reference' }: { shape?: 'reference' | 'supplier' }) {
  const [value, setValue] = useState('');
  return (
    <PurchasingLookup
      context={context}
      path={shape === 'supplier' ? '/api/v1/master/suppliers' : '/api/v1/master/products'}
      shape={shape}
      label="Produk"
      enabled
      value={value}
      onChange={setValue}
    />
  );
}

it.each(['reference', 'supplier'] as const)(
  'UX-01 %s search uses the existing search parameter, scope and response cursor',
  async (shape) => {
    const user = userEvent.setup();
    vi.mocked(fetch).mockImplementation((input) => {
      const url = requestUrl(input);
      const rows = url.searchParams.has('search') ? [item(101)] : [item(1)];
      return shape === 'reference' ? ready(rows) : ready({ items: rows, next_cursor: null });
    });
    render(<LookupHarness shape={shape} />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'Produk 1' });
    const count = vi.mocked(fetch).mock.calls.length;
    await user.type(screen.getByRole('searchbox', { name: 'Cari produk' }), '  Produk 101 &  ');
    expect(vi.mocked(fetch).mock.calls.length).toBe(count);
    await user.click(screen.getByRole('button', { name: 'Cari produk' }));
    await screen.findByRole('option', { name: 'Produk 101' });
    const [input, init] = vi.mocked(fetch).mock.calls.at(-1)!;
    const url = requestUrl(input);
    expect(url.searchParams.get('search')).toBe('Produk 101 &');
    expect(url.searchParams.has('q')).toBe(false);
    expect(url.searchParams.get('page_size')).toBe('100');
    expect(url.searchParams.get('active')).toBe(shape === 'reference' ? 'true' : null);
    expect(new Headers(init?.headers).get('X-Company-Id')).toBe(context.companyId);
    expect(screen.getByRole('searchbox', { name: 'Cari produk' })).toHaveAttribute(
      'maxlength',
      shape === 'reference' ? '200' : '160',
    );
  },
);

it('UX-01 preserves selection across pages and search, resets the cursor and never prefetches all pages', async () => {
  const user = userEvent.setup();
  vi.mocked(fetch).mockImplementation((input) => {
    const url = requestUrl(input);
    if (url.searchParams.has('search')) return ready([]);
    return url.searchParams.has('cursor') ? ready([item(101)]) : ready(first, next);
  });
  render(<LookupHarness />, { wrapper: Wrapper });
  await screen.findByRole('option', { name: 'Produk 100' });
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  await user.selectOptions(screen.getByLabelText('Produk'), item(1).id);
  await user.click(screen.getByRole('button', { name: 'Pilihan produk berikutnya' }));
  await screen.findByRole('option', { name: 'Produk 101' });
  expect(screen.getByLabelText('Produk')).toHaveValue(item(1).id);
  expect(screen.getByRole('option', { name: 'Produk 1' })).toBeInTheDocument();
  expect(screen.getAllByRole('option')).toHaveLength(3);
  await user.click(screen.getByRole('button', { name: 'Pilihan produk sebelumnya' }));
  await screen.findByRole('option', { name: 'Produk 100' });
  expect(screen.getByLabelText('Produk')).toHaveValue(item(1).id);
  await user.type(screen.getByRole('searchbox', { name: 'Cari produk' }), 'tidak ada');
  await user.click(screen.getByRole('button', { name: 'Cari produk' }));
  await screen.findByText('Tidak ada produk yang sesuai pencarian.');
  expect(screen.getByLabelText('Produk')).toHaveValue(item(1).id);
  expect(requestUrl(vi.mocked(fetch).mock.calls.at(-1)![0]).searchParams.has('cursor')).toBe(false);
  expect(vi.mocked(fetch)).toHaveBeenCalledTimes(4);
});

it('UX-01 an older search response cannot replace a newer result', async () => {
  const user = userEvent.setup();
  let resolveOld!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation((input) => {
    const url = requestUrl(input);
    if (url.searchParams.get('search') === 'lama')
      return new Promise<Response>((resolve) => {
        resolveOld = resolve;
      });
    return ready([url.searchParams.has('search') ? item(3) : item(1)]);
  });
  render(<LookupHarness />, { wrapper: Wrapper });
  await screen.findByRole('option', { name: 'Produk 1' });
  await user.type(screen.getByRole('searchbox', { name: 'Cari produk' }), 'lama');
  await user.click(screen.getByRole('button', { name: 'Cari produk' }));
  await screen.findByText('Memuat pilihan produk…');
  expect(screen.queryByRole('option', { name: 'Produk 1' })).not.toBeInTheDocument();
  await user.clear(screen.getByRole('searchbox', { name: 'Cari produk' }));
  await user.type(screen.getByRole('searchbox', { name: 'Cari produk' }), 'baru');
  await user.click(screen.getByRole('button', { name: 'Cari produk' }));
  await screen.findByRole('option', { name: 'Produk 3' });
  await act(async () => {
    resolveOld(response([item(2)]));
    await Promise.resolve();
  });
  expect(screen.getByRole('option', { name: 'Produk 3' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'Produk 2' })).not.toBeInTheDocument();
});

it('UX-01 permission removal hides old choices and disables requests', async () => {
  vi.mocked(fetch).mockResolvedValue(response([item(1)]));
  const view = render(<SkuHarness />, { wrapper: Wrapper });
  await screen.findByRole('option', { name: 'Produk 1' });
  const count = vi.mocked(fetch).mock.calls.length;
  state.profile.permissions = [];
  view.rerender(<SkuHarness />);
  expect(screen.queryByRole('option', { name: 'Produk 1' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Produk')).toBeDisabled();
  expect(screen.getByRole('searchbox', { name: 'Cari produk' })).toBeDisabled();
  expect(
    screen.queryByRole('button', { name: 'Pilihan produk berikutnya' }),
  ).not.toBeInTheDocument();
  expect(vi.mocked(fetch).mock.calls.length).toBe(count);
});

it('UX-01 a changed context cache scope does not display choices from the old scope', async () => {
  let finish!: (value: Response) => void;
  vi.mocked(fetch).mockResolvedValueOnce(response([item(1)]));
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const props = {
    context,
    path: '/api/v1/master/products',
    label: 'Produk',
    enabled: true,
    value: '',
    onChange: vi.fn(),
  };
  const view = render(<PurchasingLookup {...props} />, { wrapper: Wrapper });
  await screen.findByRole('option', { name: 'Produk 1' });
  view.rerender(
    <PurchasingLookup {...props} context={{ ...context, cacheScope: 'changed-branch-scope' }} />,
  );
  await screen.findByText('Memuat pilihan produk…');
  expect(screen.queryByRole('option', { name: 'Produk 1' })).not.toBeInTheDocument();
  await act(async () => {
    finish(response([item(3)]));
    await Promise.resolve();
  });
  await screen.findByRole('option', { name: 'Produk 3' });
});

it('UX-01 read errors remove old options, preserve the chosen value and allow explicit recovery', async () => {
  const user = userEvent.setup();
  vi.mocked(fetch).mockResolvedValueOnce(response([item(1)]));
  render(<LookupHarness />, { wrapper: Wrapper });
  await screen.findByRole('option', { name: 'Produk 1' });
  await user.selectOptions(screen.getByLabelText('Produk'), item(1).id);
  vi.mocked(fetch).mockResolvedValueOnce(
    new Response(JSON.stringify({ error: { code: 'SCOPE_FORBIDDEN', message: 'denied' } }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    }),
  );
  await user.type(screen.getByRole('searchbox', { name: 'Cari produk' }), 'ditolak');
  await user.click(screen.getByRole('button', { name: 'Cari produk' }));
  await screen.findByText(/Konteks perusahaan atau gudang di luar kewenangan/);
  expect(screen.queryByRole('option', { name: 'Produk 1' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Produk')).toHaveValue(item(1).id);
  expect(screen.getByLabelText('Produk')).toBeDisabled();
  vi.mocked(fetch).mockResolvedValueOnce(response([item(1)]));
  await user.click(screen.getByRole('button', { name: 'Cari produk' }));
  await screen.findByRole('option', { name: 'Produk 1' });
  expect(screen.getByLabelText('Produk')).toBeEnabled();
});

it('UX-01 a locked PO lineage does not request editable product or SKU choices', () => {
  render(
    <SkuUnitSelector
      context={context}
      value={{ sku_id: item(1).id }}
      onChange={vi.fn()}
      skuOnly
      locked
    />,
    { wrapper: Wrapper },
  );
  expect(screen.getByLabelText('Produk')).toBeDisabled();
  expect(screen.getByLabelText('SKU')).toBeDisabled();
  expect(screen.getByLabelText('SKU')).toHaveValue(item(1).id);
  expect(fetch).not.toHaveBeenCalled();
});

it('UX-01 changing product clears the previous SKU and unit, without submitting a document', async () => {
  const user = userEvent.setup();
  vi.mocked(fetch).mockImplementation((input) => {
    const url = requestUrl(input);
    return ready(url.pathname.endsWith('/skus') ? [item(3)] : [item(1), item(2)]);
  });
  const changes = vi.fn();
  render(
    <SkuUnitSelector
      context={context}
      value={{ sku_id: item(3).id, sku_unit_id: item(4).id }}
      onChange={changes}
      skuOnly
    />,
    { wrapper: Wrapper },
  );
  await screen.findByRole('option', { name: 'Produk 2' });
  await user.selectOptions(screen.getByLabelText('Produk'), item(2).id);
  expect(changes.mock.calls).toEqual([
    ['sku_id', ''],
    ['sku_unit_id', ''],
  ]);
  const lastUrl = requestUrl(vi.mocked(fetch).mock.calls.at(-1)![0]);
  expect(lastUrl.pathname).toBe(`/api/v1/master/products/${item(2).id}/skus`);
});

it('UX-01 an oversized response fails closed instead of retaining more than one bounded page', async () => {
  vi.mocked(fetch).mockResolvedValue(response(items));
  render(<LookupHarness />, { wrapper: Wrapper });
  await screen.findByText('Permintaan belum dapat diselesaikan. Silakan coba kembali.');
  expect(screen.queryByRole('option', { name: 'Produk 101' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Produk')).toBeDisabled();
});

it('UX-01 company changes clear the old page and send only the newly bound company context', async () => {
  let finish!: (value: Response) => void;
  vi.mocked(fetch).mockResolvedValueOnce(response([item(1)]));
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const props = {
    context,
    path: '/api/v1/master/products',
    label: 'Produk',
    enabled: true,
    value: '',
    onChange: vi.fn(),
  };
  const view = render(<PurchasingLookup {...props} />, { wrapper: Wrapper });
  await screen.findByRole('option', { name: 'Produk 1' });
  const companyId = '78000000-0000-4000-8000-000000000099';
  dispose();
  state.profile.session.context.company_id = companyId;
  ({ dispose } = bindAuthenticatedApiSession(state));
  view.rerender(
    <PurchasingLookup {...props} context={{ ...context, companyId, cacheScope: 'company-b' }} />,
  );
  await screen.findByText('Memuat pilihan produk…');
  expect(screen.queryByRole('option', { name: 'Produk 1' })).not.toBeInTheDocument();
  expect(new Headers(vi.mocked(fetch).mock.calls.at(-1)![1]?.headers).get('X-Company-Id')).toBe(
    companyId,
  );
  await act(async () => {
    finish(response([item(2)]));
    await Promise.resolve();
  });
  await screen.findByRole('option', { name: 'Produk 2' });
  expect(screen.queryByRole('option', { name: 'Produk 1' })).not.toBeInTheDocument();
});
