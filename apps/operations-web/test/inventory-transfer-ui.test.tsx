// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StockTransferDetailContent } from '../app/inventory/transfers/[transferId]/transfer-detail-workspace';
import { StockTransferListContent } from '../app/inventory/transfers/transfer-list-workspace';
import type { StockTransfer, TransferDiscrepancy } from '../app/inventory/inventory-api';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import { stockLookup, stockLookupPermissions } from './helpers/stock-lookups';

const ids = {
  company: '81000000-0000-4000-8000-000000000001',
  transfer: '81000000-0000-4000-8000-000000000002',
  sourceWarehouse: '81000000-0000-4000-8000-000000000003',
  destinationWarehouse: '81000000-0000-4000-8000-000000000004',
  sourceBranch: '81000000-0000-4000-8000-000000000005',
  destinationBranch: '81000000-0000-4000-8000-000000000006',
  reason: '81000000-0000-4000-8000-000000000007',
  sku: '81000000-0000-4000-8000-000000000008',
  skuUnit: '81000000-0000-4000-8000-000000000009',
  sourceLocation: '81000000-0000-4000-8000-000000000010',
  destinationLocation: '81000000-0000-4000-8000-000000000011',
  line: '81000000-0000-4000-8000-000000000012',
  approval: '81000000-0000-4000-8000-000000000013',
  discrepancy: '81000000-0000-4000-8000-000000000014',
};

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useParams: () => ({}) }));

const allPermissions = [
  'transfer.read',
  'transfer.create',
  'transfer.update',
  'transfer.request',
  'transfer.dispatch',
  'transfer.receive',
  'transfer.discrepancy.resolve',
  'transfer.complete',
  'transfer.cancel',
  'inventory.ledger.read',
  ...stockLookupPermissions,
];
const sessionState = vi.hoisted(() => ({
  accessToken: 'transfer-token',
  profile: {
    permissions: [] as string[],
    session: { context: { company_id: '81000000-0000-4000-8000-000000000001' } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

function transfer(overrides: Partial<StockTransfer> = {}): StockTransfer {
  return {
    id: ids.transfer,
    company_id: ids.company,
    document_no: 'TRF-2026-0001',
    source_branch_id: ids.sourceBranch,
    source_warehouse_id: ids.sourceWarehouse,
    destination_branch_id: ids.destinationBranch,
    destination_warehouse_id: ids.destinationWarehouse,
    reason_code_id: ids.reason,
    notes: 'Restock cabang',
    status: 'DRAFT',
    approval_status: null,
    effective_workflow_status: 'DRAFT',
    approval_request_id: null,
    version_no: 1,
    created_at: '2026-09-27T08:00:00.000Z',
    updated_at: '2026-09-27T08:00:00.000Z',
    lines: [
      {
        id: ids.line,
        company_id: ids.company,
        stock_transfer_id: ids.transfer,
        line_no: 1,
        sku_id: ids.sku,
        sku_unit_id: ids.skuUnit,
        source_stock_location_id: ids.sourceLocation,
        destination_stock_location_id: ids.destinationLocation,
        quantity: '10.1250',
        requested_qty_base: '10.1250',
        shipped_qty_base: '0.0000',
        received_qty_base: '0.0000',
        accounted_qty_base: '0.0000',
        remaining_to_ship_qty_base: '10.1250',
        remaining_in_transit_qty_base: '0.0000',
      },
    ],
    ...overrides,
  };
}

function discrepancy(overrides: Partial<TransferDiscrepancy> = {}): TransferDiscrepancy {
  return {
    id: ids.discrepancy,
    stock_transfer_id: ids.transfer,
    stock_transfer_item_id: ids.line,
    category: 'SHORT_RECEIPT',
    quantity_base: '1.2500',
    reason_code_id: ids.reason,
    notes: 'Kurang saat penerimaan',
    status: 'OPEN',
    approval_request_id: ids.approval,
    version_no: 1,
    ...overrides,
  };
}

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '81000000-0000-4000-8000-000000000099',
      server_time: '2026-09-27T08:00:00.000Z',
      next_cursor: nextCursor,
    },
  };
}

function json(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }),
  );
}

function urlOf(input: RequestInfo | URL) {
  return new URL(input instanceof Request ? input.url : String(input), 'http://local.test');
}

function Wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <LocaleProvider>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </LocaleProvider>
  );
}

/** Names of both warehouses; the destination has exactly one rack. */
function names(url: URL): Promise<Response> | null {
  if (url.pathname === '/api/v1/me/contexts')
    return json(
      envelope({
        warehouses: [
          { id: ids.sourceWarehouse, name: 'Gudang Utama' },
          { id: ids.destinationWarehouse, name: 'Gudang Cabang' },
        ],
      }),
    );
  if (url.pathname === '/api/v1/stock-locations')
    return json(
      envelope(
        [
          [ids.sourceLocation, 'Rak Utama', ids.sourceWarehouse],
          [ids.destinationLocation, 'Rak Cabang', ids.destinationWarehouse],
        ].map(([id, name, warehouse_id]) => ({
          id,
          name,
          warehouse_id,
          location_type: 'WAREHOUSE',
          active: true,
        })),
      ),
    );
  return stockLookup(url, {
    ...ids,
    warehouse: ids.sourceWarehouse,
    location: ids.sourceLocation,
  });
}

function detailResponse(input: RequestInfo | URL, current: StockTransfer) {
  const lookup = names(urlOf(input));
  if (lookup) return lookup;
  const path = urlOf(input).pathname;
  if (path.endsWith('/discrepancies')) return json(envelope([]));
  if (path === '/api/v1/inventory-reconciliation') return json(envelope([]));
  return json(envelope(current));
}

describe('F2-A.7c3 warehouse transfer UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;

  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    push.mockReset();
    sessionState.profile.permissions = [...allPermissions];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => detailResponse(input, transfer()));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders the list, persisted/effective state, reservation, filter, and stable pagination', async () => {
    const urls: URL[] = [];
    const item = transfer({
      status: 'SHIPPED',
      effective_workflow_status: 'SHIPPED',
      approval_status: 'APPROVED',
    });
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      urls.push(url);
      return json(envelope([item], url.searchParams.has('cursor') ? null : 'next'));
    });
    const user = userEvent.setup();
    render(<StockTransferListContent />, { wrapper: Wrapper });

    expect(await screen.findByText('TRF-2026-0001')).toBeVisible();
    expect(screen.getByText(/SEBAGIAN/)).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Status tersimpan'), 'SHIPPED');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('status')).toBe('SHIPPED'));
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('next'));
  });

  it('creates a draft with exact decimal strings and idempotency', async () => {
    let request: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (url.pathname === '/api/v1/stock-transfers' && init?.method === 'POST') {
        request = new Request(url, init);
        return json(envelope(transfer()), 201);
      }
      return json(envelope([]));
    });
    const user = userEvent.setup();
    render(<StockTransferListContent />, { wrapper: Wrapper });
    await screen.findByText('Belum ada transfer gudang di cabang/gudang Anda.');
    await user.click(screen.getByRole('button', { name: 'Buat konsep transfer' }));
    const editor = screen
      .getByRole('heading', { name: 'Buat konsep transfer' })
      .closest('section')!;
    await within(editor).findAllByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(within(editor).getByLabelText('Gudang asal'), 'Gudang Utama');
    await user.selectOptions(within(editor).getByLabelText('Gudang tujuan'), 'Gudang Cabang');
    await within(editor).findByRole('option', { name: 'Koreksi hitung stok' });
    await user.selectOptions(within(editor).getByLabelText('Alasan'), 'Koreksi hitung stok');
    await user.click(await within(editor).findByRole('button', { name: /Semen PC 50 kg/ }));
    // The only rack and the base unit are filled in; nobody types an ID.
    await waitFor(() =>
      expect(within(editor).getByLabelText('Rak tujuan')).toHaveValue(ids.destinationLocation),
    );
    await waitFor(() => expect(within(editor).getByLabelText('Satuan')).toHaveValue(ids.skuUnit));
    await user.type(within(editor).getByLabelText('Jumlah diminta'), '10.1250');
    await user.click(within(editor).getByRole('button', { name: 'Buat konsep' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(`/inventory/transfers/${ids.transfer}`));
    expect(request?.headers.get('Idempotency-Key')).toBeTruthy();
    expect((await request?.json()) as unknown).toMatchObject({
      source_warehouse_id: ids.sourceWarehouse,
      destination_warehouse_id: ids.destinationWarehouse,
      reason_code_id: ids.reason,
      lines: [
        {
          sku_id: ids.sku,
          sku_unit_id: ids.skuUnit,
          source_stock_location_id: ids.sourceLocation,
          destination_stock_location_id: ids.destinationLocation,
          quantity: '10.1250',
        },
      ],
    });
  });

  it('keeps approval actions separate and allows returned drafts to be revised and resubmitted', async () => {
    const returned = transfer({
      status: 'REQUESTED',
      effective_workflow_status: 'RETURNED',
      approval_status: 'RETURNED',
      approval_request_id: ids.approval,
      version_no: 4,
    });
    let request: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (url.pathname.endsWith('/request') && init?.method === 'POST') {
        request = new Request(url, init);
        return json(envelope({ ...returned, approval_status: 'PENDING' }));
      }
      return detailResponse(input, returned);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });

    expect(await screen.findByText(/Permintaan dikembalikan/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit draft' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Setujui|Tolak/ })).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Buka permintaan persetujuan transfer' }),
    ).toHaveAttribute('href', `/approvals/${ids.approval}`);
    await user.click(screen.getByRole('button', { name: 'Ajukan persetujuan' }));
    await waitFor(() => expect(request).toBeDefined());
    expect(request?.headers.get('If-Match')).toBe('"v4"');
    expect(request?.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('shows partial dispatch evidence, exact quantities, and prevents receive or cancel', async () => {
    const shipped = transfer({
      status: 'SHIPPED',
      effective_workflow_status: 'SHIPPED',
      approval_status: 'APPROVED',
      lines: [
        {
          ...transfer().lines[0]!,
          shipped_qty_base: '4.1250',
          remaining_to_ship_qty_base: '6.0000',
          remaining_in_transit_qty_base: '4.1250',
        },
      ],
    });
    vi.mocked(globalThis.fetch).mockImplementation((input) => detailResponse(input, shipped));
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });

    expect(await screen.findByText(/Sebagian barang sudah dikirim/)).toBeVisible();
    expect(screen.getAllByTitle('4.1250').length).toBeGreaterThan(0);
    expect(screen.getAllByTitle('6.0000').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Kirim barang' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Terima barang' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Batalkan transfer' })).not.toBeInTheDocument();
  });

  it('updates an editable draft with optimistic concurrency and can cancel before dispatch', async () => {
    const draft = transfer({ version_no: 3 });
    const requests: Request[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (
        init?.method === 'PATCH' ||
        (init?.method === 'POST' && url.pathname.endsWith('/cancel'))
      ) {
        requests.push(new Request(url, init));
        return json(envelope(draft));
      }
      return detailResponse(input, draft);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    await screen.findByText('TRF-2026-0001');
    await user.click(screen.getByRole('button', { name: 'Edit draft' }));
    const notes = screen.getByLabelText('Catatan');
    await user.clear(notes);
    await user.type(notes, 'Revisi aman');
    await user.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await waitFor(() => expect(requests.length).toBe(1));
    expect(requests[0]!.method).toBe('PATCH');
    expect(requests[0]!.headers.get('If-Match')).toBe('"v3"');
    expect((await requests[0]!.json()) as unknown).toMatchObject({
      expected_version: 3,
      notes: 'Revisi aman',
      lines: [{ quantity: '10.1250' }],
    });
    await user.click(await screen.findByRole('button', { name: 'Batalkan transfer' }));
    await waitFor(() => expect(requests.length).toBe(2));
    expect(requests[1]!.url).toContain('/cancel');
  });

  it('dispatches only approved stock with exact base quantities', async () => {
    const approved = transfer({
      status: 'APPROVED',
      effective_workflow_status: 'APPROVED',
      approval_status: 'APPROVED',
      version_no: 6,
    });
    let request: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (url.pathname.endsWith('/dispatch') && init?.method === 'POST') {
        request = new Request(url, init);
        return json(envelope({ ...approved, status: 'SHIPPED' }));
      }
      return detailResponse(input, approved);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    await screen.findByText(/reservasi sumber telah dibuat/i);
    await user.click(screen.getByRole('button', { name: 'Kirim barang' }));
    await user.type(screen.getByLabelText('Jumlah dikirim'), '4.1250');
    await user.click(screen.getByRole('button', { name: 'Kirim barang' }));
    await waitFor(() => expect(request).toBeDefined());
    expect((await request?.json()) as unknown).toMatchObject({
      expected_version: 6,
      lines: [{ line_id: ids.line, quantity_base: '4.1250' }],
    });
  });

  it('records receipts and discrepancies through canonical commands without float conversion', async () => {
    const inTransit = transfer({
      status: 'IN_TRANSIT',
      effective_workflow_status: 'IN_TRANSIT',
      approval_status: 'APPROVED',
      version_no: 7,
      lines: [
        {
          ...transfer().lines[0]!,
          shipped_qty_base: '10.1250',
          remaining_to_ship_qty_base: '0.0000',
          remaining_in_transit_qty_base: '10.1250',
        },
      ],
    });
    const requests: Request[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (init?.method === 'POST') {
        requests.push(new Request(url, init));
        if (url.pathname.endsWith('/discrepancies')) return json(envelope(discrepancy()), 201);
        return json(envelope(inTransit), 201);
      }
      return detailResponse(input, inTransit);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    await screen.findByText(/Semua barang sudah berangkat/);
    await user.click(screen.getByRole('button', { name: 'Terima barang' }));
    await user.type(screen.getByLabelText('Diterima baik'), '8.8750');
    await user.type(screen.getByLabelText('Kurang'), '1.2500');
    await user.selectOptions(screen.getByLabelText('Alasan selisih'), 'Koreksi hitung stok');
    await user.click(screen.getByRole('button', { name: 'Terima barang' }));
    await waitFor(() => expect(requests.length).toBe(1));
    expect((await requests[0]!.json()) as unknown).toMatchObject({
      expected_version: 7,
      lines: [{ accepted_qty_base: '8.8750', shortage_qty_base: '1.2500' }],
    });
    expect(requests[0]!.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('shows discrepancy approval evidence and blocks completion until every discrepancy resolves', async () => {
    const received = transfer({
      status: 'RECEIVED',
      effective_workflow_status: 'RECEIVED',
      approval_status: 'APPROVED',
      lines: [
        {
          ...transfer().lines[0]!,
          shipped_qty_base: '10.1250',
          received_qty_base: '8.8750',
          accounted_qty_base: '10.1250',
          remaining_to_ship_qty_base: '0.0000',
          remaining_in_transit_qty_base: '0.0000',
        },
      ],
    });
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (url.pathname.endsWith('/discrepancies')) return json(envelope([discrepancy()]));
      return detailResponse(input, received);
    });
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });

    expect(await screen.findByText('Kurang saat penerimaan')).toBeVisible();
    expect(screen.getByText(/belum dapat diselesaikan/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Selesaikan transfer' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka persetujuan selisih' })).toHaveAttribute(
      'href',
      `/approvals/${ids.approval}`,
    );
  });

  it('creates a canonical discrepancy and completes only after resolution', async () => {
    const received = transfer({
      status: 'RECEIVED',
      effective_workflow_status: 'RECEIVED',
      approval_status: 'APPROVED',
      version_no: 9,
      lines: [
        {
          ...transfer().lines[0]!,
          shipped_qty_base: '10.1250',
          received_qty_base: '10.1250',
          accounted_qty_base: '10.1250',
          remaining_to_ship_qty_base: '0.0000',
          remaining_in_transit_qty_base: '0.0000',
        },
      ],
    });
    const resolved = discrepancy({ status: 'RESOLVED', approval_request_id: null });
    const requests: Request[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (init?.method === 'POST') {
        requests.push(new Request(url, init));
        return url.pathname.endsWith('/discrepancies')
          ? json(envelope(resolved), 201)
          : json(envelope({ ...received, status: 'COMPLETED' }));
      }
      if (url.pathname.endsWith('/discrepancies')) return json(envelope([resolved]));
      return detailResponse(input, received);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    await screen.findByText('TRF-2026-0001');
    expect(await screen.findByRole('button', { name: 'Selesaikan transfer' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Catat selisih' }));
    await user.selectOptions(screen.getByLabelText('Baris'), ids.line);
    await user.type(screen.getByLabelText('Jumlah selisih'), '0.5000');
    await user.selectOptions(screen.getByLabelText('Alasan selisih'), 'Koreksi hitung stok');
    await user.click(screen.getByRole('button', { name: 'Catat selisih' }));
    await waitFor(() => expect(requests.length).toBe(1));
    expect((await requests[0]!.json()) as unknown).toMatchObject({
      expected_version: 9,
      line_id: ids.line,
      quantity_base: '0.5000',
    });
    expect(requests[0]!.headers.get('Idempotency-Key')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Selesaikan transfer' }));
    await waitFor(() => expect(requests.length).toBe(2));
    expect(requests[1]!.url).toContain('/complete');
  });

  it('renders non-enumerating forbidden state', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json(
        {
          error: {
            code: 'SCOPE_FORBIDDEN',
            message: 'Forbidden',
            request_id: '81000000-0000-4000-8000-000000000099',
          },
        },
        403,
      ),
    );
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    expect(await screen.findByText('Anda tidak diizinkan mengakses transfer ini.')).toBeVisible();
    expect(screen.queryByText('TRF-2026-0001')).not.toBeInTheDocument();
  });
  it('requests discrepancy approval with discrepancy OCC and no direct stock activation', async () => {
    const current = transfer({
      status: 'RECEIVED',
      effective_workflow_status: 'RECEIVED',
      version_no: 9,
    });
    const difference = discrepancy({ approval_request_id: null, version_no: 3 });
    const commands: Request[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (init?.method === 'POST') {
        commands.push(new Request(url, init));
        return json(
          envelope({
            ...difference,
            status: 'PENDING_APPROVAL',
            approval_request_id: ids.approval,
          }),
          201,
        );
      }
      if (url.pathname.endsWith('/discrepancies')) return json(envelope([difference]));
      return detailResponse(input, current);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    const submit = await screen.findByRole('button', { name: 'Ajukan resolusi untuk approval' });
    expect(submit).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Kode resolusi'), 'CONFIRM_SHORTAGE');
    await user.click(submit);
    await waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]!.url).toContain(
      '/discrepancies/' + ids.discrepancy + '/resolution-requests',
    );
    expect(commands[0]!.headers.get('If-Match')).toBe('"v3"');
    expect(commands[0]!.headers.get('Idempotency-Key')).toBeTruthy();
    expect(await commands[0]!.json()).toEqual({
      expected_version: 3,
      resolution_code: 'CONFIRM_SHORTAGE',
    });
    expect(screen.queryByRole('button', { name: /Setujui|Approve/ })).not.toBeInTheDocument();
    expect(await screen.findByText(/Stok belum berubah sampai pemeriksa/)).toBeVisible();
  });

  it.each([
    ['VERSION_CONFLICT', 'stale', /Versi berubah/],
    ['STATE_CONFLICT', 'No effective approval policy applies', /Aturan persetujuan belum ada/],
  ])('distinguishes %s in command feedback', async (code, message, expected) => {
    vi.mocked(globalThis.fetch).mockImplementation((input, init) =>
      init?.method === 'POST'
        ? json({ error: { code, message } }, 409)
        : detailResponse(input, transfer()),
    );
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    await user.click(await screen.findByRole('button', { name: 'Ajukan persetujuan' }));
    expect(await screen.findByText(expected)).toBeVisible();
    if (code === 'STATE_CONFLICT')
      expect(screen.queryByText(/Versi berubah/)).not.toBeInTheDocument();
  });

  it.each(['SHIPPED', 'IN_TRANSIT'] as const)(
    'receiving workspace respects %s lifecycle',
    async (status) => {
      const current = transfer({
        status,
        effective_workflow_status: status,
        lines: [
          {
            ...transfer().lines[0]!,
            shipped_qty_base: '10.1250',
            remaining_in_transit_qty_base: '10.1250',
          },
        ],
      });
      vi.mocked(globalThis.fetch).mockImplementation((input) => detailResponse(input, current));
      render(<StockTransferDetailContent transferId={ids.transfer} receiveMode />, {
        wrapper: Wrapper,
      });
      await screen.findByText('TRF-2026-0001');
      if (status === 'IN_TRANSIT') expect(screen.getByLabelText('Diterima baik')).toBeVisible();
      else {
        expect(screen.queryByLabelText('Diterima baik')).not.toBeInTheDocument();
        expect(screen.getByText(/belum dapat diterima/)).toBeVisible();
      }
    },
  );
  it.each([
    ['dispatch', 'DRAFT', 'Jumlah dikirim'],
    ['dispatch', 'IN_TRANSIT', 'Jumlah dikirim'],
    ['receive', 'SHIPPED', 'Diterima baik'],
    ['receive', 'COMPLETED', 'Diterima baik'],
  ] as const)('direct %s workspace cannot edit in %s', async (workspace, status, field) => {
    vi.mocked(globalThis.fetch).mockImplementation((input) =>
      detailResponse(input, transfer({ status, effective_workflow_status: status })),
    );
    render(<StockTransferDetailContent transferId={ids.transfer} workspace={workspace} />, {
      wrapper: Wrapper,
    });
    await screen.findByText('TRF-2026-0001');
    expect(screen.queryByLabelText(new RegExp(field))).not.toBeInTheDocument();
    expect(
      screen
        .getByRole('navigation', { name: 'Bagian transfer' })
        .querySelector('[aria-current="page"]'),
    ).toHaveAttribute('href', '/inventory/transfers/' + ids.transfer + '/' + workspace);
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.every(([, init]) => !init?.method || init.method === 'GET'),
    ).toBe(true);
  });

  it.each([
    ['dispatch', 'APPROVED', 'Jumlah dikirim'],
    ['receive', 'IN_TRANSIT', 'Diterima baik'],
  ] as const)(
    'direct %s workspace respects read-only authority',
    async (workspace, status, field) => {
      sessionState.profile.permissions = ['transfer.read'];
      vi.mocked(globalThis.fetch).mockImplementation((input) =>
        detailResponse(input, transfer({ status, effective_workflow_status: status })),
      );
      render(<StockTransferDetailContent transferId={ids.transfer} workspace={workspace} />, {
        wrapper: Wrapper,
      });
      await screen.findByText('TRF-2026-0001');
      expect(screen.queryByLabelText(new RegExp(field))).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Kirim barang' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Terima barang' })).not.toBeInTheDocument();
    },
  );

  it('completion fails closed when discrepancy evidence cannot be read', async () => {
    const current = transfer({
      status: 'RECEIVED',
      effective_workflow_status: 'RECEIVED',
      lines: [
        {
          ...transfer().lines[0]!,
          remaining_to_ship_qty_base: '0.0000',
          remaining_in_transit_qty_base: '0.0000',
        },
      ],
    });
    vi.mocked(globalThis.fetch).mockImplementation((input) =>
      urlOf(input).pathname.endsWith('/discrepancies')
        ? json({ error: { code: 'SCOPE_FORBIDDEN', message: 'Forbidden' } }, 403)
        : detailResponse(input, current),
    );
    render(<StockTransferDetailContent transferId={ids.transfer} workspace="complete" />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByText('Belum diverifikasi')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Selesaikan transfer' })).not.toBeInTheDocument();
  });

  it('terminal completion is read-only and does not fabricate historical events', async () => {
    vi.mocked(globalThis.fetch).mockImplementation((input) =>
      detailResponse(
        input,
        transfer({ status: 'COMPLETED', effective_workflow_status: 'COMPLETED' }),
      ),
    );
    render(<StockTransferDetailContent transferId={ids.transfer} workspace="complete" />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByText('Transfer selesai dan tidak dapat diubah.')).toBeVisible();
    for (const name of [
      'Kirim barang',
      'Terima barang',
      'Catat selisih',
      'Selesaikan transfer',
      'Batalkan transfer',
    ])
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    expect(screen.getByText('Timeline audit memerlukan izin audit.read.')).toBeVisible();
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(([input]) => urlOf(input).pathname === '/api/v1/audit-logs'),
    ).toBe(false);
  });

  it('loads only canonical document audit with company scope, permission and pagination', async () => {
    sessionState.profile.permissions.push('audit.read');
    const auditQueries: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = names(url);
      if (lookup) return lookup;
      if (url.pathname === '/api/v1/audit-logs') {
        auditQueries.push(url);
        expect(new Headers(init?.headers).get('X-Company-Id')).toBe(ids.company);
        return json(
          envelope(
            [
              {
                id: 'audit-fixture',
                occurred_at: '2026-09-27T09:00:00.000Z',
                action: url.searchParams.has('cursor')
                  ? 'inventory.transfer.created'
                  : 'inventory.transfer.dispatched',
                actor_type: 'USER',
                actor_user_id: ids.sourceBranch,
                request_id: 'audit-request-fixture',
              },
            ],
            url.searchParams.has('cursor') ? null : 'audit-next',
          ),
        );
      }
      return detailResponse(input, transfer());
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} />, { wrapper: Wrapper });
    expect(await screen.findByText('inventory.transfer.dispatched')).toBeVisible();
    expect(auditQueries[0]!.searchParams.get('entity_type')).toBe('stock_transfer');
    expect(auditQueries[0]!.searchParams.get('entity_id')).toBe(ids.transfer);
    await user.click(
      within(screen.getByRole('navigation', { name: 'Paginasi audit transfer' })).getByRole(
        'button',
        { name: 'Halaman berikutnya' },
      ),
    );
    expect(await screen.findByText('inventory.transfer.created')).toBeVisible();
    expect(auditQueries.at(-1)!.searchParams.get('cursor')).toBe('audit-next');
  });

  it('does not request audit or show a document when the transfer is outside scope', async () => {
    sessionState.profile.permissions.push('audit.read');
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json({ error: { code: 'SCOPE_FORBIDDEN', message: 'Forbidden' } }, 403),
    );
    render(<StockTransferDetailContent transferId={ids.transfer} workspace="complete" />, {
      wrapper: Wrapper,
    });
    await screen.findByText('Anda tidak diizinkan mengakses transfer ini.');
    expect(screen.queryByRole('navigation', { name: 'Bagian transfer' })).not.toBeInTheDocument();
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(([input]) => urlOf(input).pathname === '/api/v1/audit-logs'),
    ).toBe(false);
  });
  it('closes an open dispatch editor when a conflict refresh returns a terminal state', async () => {
    let current = transfer({ status: 'APPROVED', effective_workflow_status: 'APPROVED' });
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      if (init?.method === 'POST') {
        current = transfer({
          status: 'COMPLETED',
          effective_workflow_status: 'COMPLETED',
          version_no: 8,
        });
        return json({ error: { code: 'VERSION_CONFLICT', message: 'stale' } }, 409);
      }
      return detailResponse(input, current);
    });
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} workspace="dispatch" />, {
      wrapper: Wrapper,
    });
    await user.type(await screen.findByLabelText(/Jumlah dikirim/), '1.0000');
    await user.click(screen.getByRole('button', { name: 'Kirim barang' }));
    expect(await screen.findByText(/Versi berubah/)).toBeVisible();
    expect(await screen.findByText('Transfer selesai dan tidak dapat diubah.')).toBeVisible();
    expect(screen.queryByLabelText(/Jumlah dikirim/)).not.toBeInTheDocument();
  });

  it('does not offer completion when the server read model still has quantity in transit', async () => {
    const current = transfer({
      status: 'RECEIVED',
      effective_workflow_status: 'RECEIVED',
      lines: [
        {
          ...transfer().lines[0]!,
          remaining_to_ship_qty_base: '0.0000',
          remaining_in_transit_qty_base: '0.1250',
        },
      ],
    });
    vi.mocked(globalThis.fetch).mockImplementation((input) => detailResponse(input, current));
    render(<StockTransferDetailContent transferId={ids.transfer} workspace="complete" />, {
      wrapper: Wrapper,
    });
    await screen.findByText('TRF-2026-0001');
    expect(screen.queryByRole('button', { name: 'Selesaikan transfer' })).not.toBeInTheDocument();
    expect(screen.getByText('Tidak ada sisa dalam transit').closest('li')).toHaveTextContent(
      'Belum terpenuhi',
    );
  });
  it('refreshes canonical receiving state after an external final dispatch', async () => {
    let current = transfer({ status: 'SHIPPED', effective_workflow_status: 'SHIPPED' });
    vi.mocked(globalThis.fetch).mockImplementation((input) => detailResponse(input, current));
    const user = userEvent.setup();
    render(<StockTransferDetailContent transferId={ids.transfer} workspace="receive" />, {
      wrapper: Wrapper,
    });
    await screen.findByText('TRF-2026-0001');
    expect(screen.queryByLabelText('Diterima baik')).not.toBeInTheDocument();
    current = transfer({
      status: 'IN_TRANSIT',
      effective_workflow_status: 'IN_TRANSIT',
      version_no: 6,
    });
    await user.click(screen.getByRole('button', { name: 'Muat ulang data' }));
    expect(await screen.findByLabelText('Diterima baik')).toBeVisible();
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.every(([, init]) => !init?.method || init.method === 'GET'),
    ).toBe(true);
  });
  it('hides cached inventory evidence if ledger read authority disappears', async () => {
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      if (urlOf(input).pathname === '/api/v1/inventory-reconciliation')
        return json(
          envelope([
            {
              posting_ids: ['posting-evidence-fixture'],
              posting_count: 1,
              ledger_count: 2,
              reconciliation_status: 'MATCHED',
            },
          ]),
        );
      return detailResponse(input, transfer());
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = () => (
      <LocaleProvider>
        <QueryClientProvider client={client}>
          <StockTransferDetailContent transferId={ids.transfer} />
        </QueryClientProvider>
      </LocaleProvider>
    );
    const { rerender } = render(view());
    expect(await screen.findByText('posting-evidence-fixture')).toBeInTheDocument();
    sessionState.profile.permissions = sessionState.profile.permissions.filter(
      (value) => value !== 'inventory.ledger.read',
    );
    rerender(view());
    expect(screen.getByText('Bukti pembukuan memerlukan izin baca kartu stok.')).toBeVisible();
    expect(screen.queryByText('posting-evidence-fixture')).not.toBeInTheDocument();
    client.clear();
  });
});
