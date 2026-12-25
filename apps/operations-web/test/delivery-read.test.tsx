// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DeliveryPage from '../app/delivery/page';
import { DeliveryDetailView } from '../app/delivery/[deliveryId]/delivery-detail';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-delivery-read',
  profile: {
    permissions: ['delivery.order.read'],
    user: { id: 'dc000000-0000-4000-8000-000000000001' },
    session: {
      id: 'dc000000-0000-4000-8000-000000000002',
      context: { company_id: 'dc000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const id = 'dc000000-0000-4000-8000-000000000004';
function row(document_no = 'DO-SYNTHETIC') {
  return {
    id,
    document_no,
    version_no: 1,
    status: 'WAITING',
    branch_id: id,
    source_warehouse_id: id,
    warehouse_code: 'WH-SYNTHETIC',
    warehouse_name: 'Synthetic warehouse',
    sales_order_id: id,
    scheduled_date: null,
  };
}
function success(data: unknown, next: string | null = null) {
  return new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: 'synthetic-read',
        server_time: '2026-11-02T00:00:00Z',
        data_as_of: '2026-11-02T00:00:00Z',
        next_cursor: next,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
function failure(code = 'DELIVERY_READ_UNAVAILABLE', status = 503) {
  return new Response(
    JSON.stringify({
      error: { code, message: 'private synthetic driver detail' },
      meta: { request_id: 'synthetic-failure' },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mount(detailId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Tree() {
    return (
      <QueryClientProvider client={client}>
        <LocaleProvider>
          {detailId === undefined ? <DeliveryPage /> : <DeliveryDetailView id={detailId} />}
        </LocaleProvider>
      </QueryClientProvider>
    );
  }
  return { ...render(<Tree />), Tree, client };
}
// Names come from their own lookup, so this file counts only the delivery requests.
vi.mock('../app/inventory/stock-lookup-api', async (original) => ({
  ...(await original<object>()),
  readWarehouses: () =>
    Promise.resolve([{ id: 'warehouse-synthetic', code: 'GDG', name: 'Gudang Utama' }]),
}));

describe('DLV-01/03 / AC-DLV-01-01/02 read-only product UI (synthetic)', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['delivery.order.read'];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });
  it('applies supported filters, keeps them across cursor pages and resets paging on changes', async () => {
    const calls: URL[] = [];
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      calls.push(url);
      return success(
        [row(url.searchParams.has('cursor') ? 'DO-SECOND' : 'DO-FIRST')],
        url.searchParams.has('cursor') ? null : 'opaque-delivery-next',
      );
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText('DO-FIRST');
    await user.type(screen.getByLabelText('Nomor pengiriman'), 'DO-');
    await user.selectOptions(screen.getByLabelText('Status'), 'WAITING');
    await user.selectOptions(screen.getByLabelText('Gudang asal'), 'Gudang Utama');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(calls.at(-1)?.searchParams.get('status')).toBe('WAITING'));
    expect(calls.at(-1)?.searchParams.get('warehouse_id')).toBe('warehouse-synthetic');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await screen.findByText('DO-SECOND');
    expect(calls.at(-1)?.searchParams.get('cursor')).toBe('opaque-delivery-next');
    expect(calls.at(-1)?.searchParams.get('search')).toBe('DO-');
    const count = fetch.mock.calls.length;
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Delivery number')).toHaveValue('DO-');
    expect(screen.getByLabelText('Status')).toHaveValue('WAITING');
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(fetch).toHaveBeenCalledTimes(count);
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await screen.findByText('DO-FIRST');
    await waitFor(() => expect(calls.at(-1)?.searchParams.has('cursor')).toBe(false));
    expect(calls.at(-1)?.searchParams.has('status')).toBe(false);
    expect(screen.getByRole('link', { name: 'Open details: DO-FIRST' })).toHaveAttribute(
      'href',
      `/delivery/${id}`,
    );
  });
  it('distinguishes unavailable data from empty success and recovers only by explicit reload', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(failure())
      .mockResolvedValueOnce(success([row()]));
    const user = userEvent.setup();
    mount();
    await screen.findByText(/Daftar ini bukan bukti/);
    expect(screen.queryByText(/Tidak ada pengiriman yang cocok/)).not.toBeInTheDocument();
    expect(screen.queryByText('private synthetic driver detail')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Muat ulang' }));
    await screen.findByText('DO-SYNTHETIC');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('does not reuse earlier results after new filters or revoked read authority', async () => {
    let oldResolve: ((r: Response) => void) | undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(String(input), 'http://localhost');
      if (!url.searchParams.has('search'))
        return new Promise<Response>((resolve) => {
          oldResolve = resolve;
        });
      return Promise.resolve(success([row('DO-NEW')]));
    });
    const user = userEvent.setup();
    const view = mount();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await user.type(screen.getByLabelText('Nomor pengiriman'), 'NEW');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await screen.findByText('DO-NEW');
    await act(async () => {
      oldResolve?.(success([row('DO-STALE')]));
    });
    expect(screen.queryByText('DO-STALE')).not.toBeInTheDocument();
    session.profile.permissions = [];
    view.rerender(<view.Tree />);
    expect(screen.queryByText('DO-NEW')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Buka rincian/ })).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('renders exact base quantities and history without write actions or private POD data', async () => {
    const body = () =>
      success({
        ...row(),
        items: [
          {
            id,
            line_no: 1,
            sku_id: id,
            sales_order_item_id: id,
            planned_qty_base: '999999999999999.9999',
            dispatched_qty_base: '1.0000',
            delivered_qty_base: '0.0000',
            returned_qty_base: '0.0000',
          },
        ],
        assignments: [
          {
            id,
            occurred_at: '2026-11-02T00:00:00Z',
            driver_employee_id: id,
            vehicle_reference: 'V-SYNTHETIC',
            unassigned_at: null,
          },
        ],
        attempts: [
          {
            id,
            attempt_no: 1,
            outcome: 'FAILED',
            dispatch_at: null,
            arrived_at: null,
            completed_at: null,
            return_received_at: null,
            has_pod: true,
          },
        ],
        phone: 'private-contact',
        signature_url: 'private-pod-path',
        cod_amount: 'private-cod',
      });
    // DLV-02b: the detail page also loads the surat jalan document panel (separate endpoint).
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('/document') ? failure('NOT_FOUND', 404) : body(),
      );
    const readCalls = () =>
      fetch.mock.calls.filter(([input]) => !String(input).includes('/document')).length;
    const user = userEvent.setup();
    const view = mount(id);
    await screen.findByTitle('999999999999999.9999');
    expect(screen.getByText('V-SYNTHETIC')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka penjualan' })).toHaveAttribute(
      'href',
      `/sales/orders/${id}`,
    );
    expect(screen.getByText('Sopir sebelumnya')).toBeInTheDocument();
    expect(screen.getByText('Tercatat')).toBeInTheDocument();
    for (const value of ['private-contact', 'private-pod-path', 'private-cod'])
      expect(screen.queryByText(value)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /dispatch|kirim|selesai|complete|assign/i }),
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByRole('heading', { name: 'Item quantities' })).toBeInTheDocument();
    expect(screen.getByTitle('999999999999999.9999')).toBeInTheDocument();
    expect(readCalls()).toBe(1);
    session.profile.permissions = [];
    view.rerender(<view.Tree />);
    expect(screen.queryByTitle('999999999999999.9999')).not.toBeInTheDocument();
  });
  it('does not request malformed detail IDs or data without read permission', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount('../outside');
    expect(screen.getByText('Pengiriman tidak ditemukan dalam akses Anda.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    cleanup();
    session.profile.permissions = [];
    mount();
    expect(fetch).not.toHaveBeenCalled();
  });
});
