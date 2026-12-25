// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StockAdjustmentDetailContent } from '../app/inventory/adjustments/[adjustmentId]/adjustment-detail-workspace';
import { StockAdjustmentListContent } from '../app/inventory/adjustments/adjustment-list-workspace';
import { LocaleProvider } from '../app/lib/i18n';
import type { StockAdjustment } from '../app/inventory/inventory-api';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import { stockLookup, stockLookupPermissions } from './helpers/stock-lookups';

const ids = {
  company: '76000000-0000-4000-8000-000000000001',
  warehouse: '76000000-0000-4000-8000-000000000002',
  adjustment: '76000000-0000-4000-8000-000000000003',
  reason: '76000000-0000-4000-8000-000000000004',
  sku: '76000000-0000-4000-8000-000000000005',
  location: '76000000-0000-4000-8000-000000000006',
  skuUnit: '76000000-0000-4000-8000-000000000007',
  line: '76000000-0000-4000-8000-000000000008',
  approval: '76000000-0000-4000-8000-000000000009',
  posting: '76000000-0000-4000-8000-000000000010',
};

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useParams: () => ({}) }));

const sessionState = vi.hoisted(() => ({
  accessToken: 'inventory-token',
  profile: {
    permissions: [
      'inventory.adjustment.read',
      'inventory.adjustment.create',
      'inventory.adjustment.post',
    ],
    session: { context: { company_id: '76000000-0000-4000-8000-000000000001' } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

function adjustment(overrides: Partial<StockAdjustment> = {}): StockAdjustment {
  return { ...adjustmentBase(), ...overrides };
}

function adjustmentBase(): StockAdjustment {
  return {
    id: ids.adjustment,
    company_id: ids.company,
    branch_id: '76000000-0000-4000-8000-000000000011',
    warehouse_id: ids.warehouse,
    document_no: 'ADJ-2026-0001',
    adjustment_type: 'MANUAL',
    reason_code_id: ids.reason,
    approval_request_id: null as string | null,
    approval_status: null,
    effective_workflow_label: 'DRAFT',
    inventory_posting_id: null as string | null,
    notes: 'Koreksi fisik',
    status: 'DRAFT',
    correlation_id: 'correlation-adjustment',
    submitted_at: null,
    submitted_by: null,
    posted_at: null,
    posted_by: null,
    cancelled_at: null,
    cancelled_by: null,
    version_no: 2,
    created_at: '2026-09-27T08:00:00.000Z',
    created_by: '76000000-0000-4000-8000-000000000012',
    updated_at: '2026-09-27T08:00:00.000Z',
    updated_by: null,
    lines: [
      {
        id: ids.line,
        line_no: 1,
        sku_id: ids.sku,
        stock_location_id: ids.location,
        sku_unit_id: ids.skuUnit,
        quantity_delta: '-2.1250',
        qty_delta_base: '-2.1250',
        reason_code_id: null,
        note: 'Selisih',
        inventory_posting_id: null,
        inventory_ledger_id: null,
      },
    ],
  };
}

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '76000000-0000-4000-8000-000000000099',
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

describe('F2-A.7c1 stock adjustment UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;

  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    push.mockReset();
    sessionState.profile.permissions = [
      'inventory.adjustment.read',
      'inventory.adjustment.create',
      'inventory.adjustment.post',
      ...stockLookupPermissions,
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => json(envelope([adjustment()], 'next')));
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders list state, filters, and stable pagination', async () => {
    const urls: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      urls.push(url);
      return json(envelope([adjustment()], url.searchParams.has('cursor') ? null : 'next'));
    });
    const user = userEvent.setup();
    render(<StockAdjustmentListContent />, { wrapper: Wrapper });

    expect(await screen.findByText('ADJ-2026-0001')).toBeVisible();
    expect(screen.getAllByText('Konsep').length).toBeGreaterThan(1);
    expect((await screen.findAllByText('Gudang Utama')).length).toBeGreaterThan(1);
    expect(screen.queryByText(ids.warehouse)).toBeNull();
    await user.selectOptions(screen.getByLabelText('Status dokumen'), 'POSTED');
    await user.selectOptions(screen.getByLabelText('Gudang'), 'Gudang Utama');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('status')).toBe('POSTED'));
    expect(urls.at(-1)?.searchParams.get('warehouse_id')).toBe(ids.warehouse);
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('next'));
  });

  it('creates a draft with exact decimal strings and idempotency', async () => {
    let command: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname === '/api/v1/stock-adjustments' && init?.method === 'POST') {
        command = new Request(url, init);
        return json(envelope(adjustment()), 201);
      }
      return json(envelope([]));
    });
    const user = userEvent.setup();
    render(<StockAdjustmentListContent />, { wrapper: Wrapper });
    await screen.findByText('Belum ada penyesuaian stok di cabang/gudang Anda.');
    await user.click(screen.getByRole('button', { name: 'Buat konsep' }));
    const editor = screen
      .getByRole('heading', { name: 'Buat konsep', level: 2 })
      .closest('section')!;
    await within(editor).findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(within(editor).getByLabelText('Gudang'), 'Gudang Utama');
    await within(editor).findByRole('option', { name: 'Koreksi hitung stok' });
    await user.selectOptions(within(editor).getByLabelText('Alasan'), 'Koreksi hitung stok');
    await user.click(await within(editor).findByRole('button', { name: /Semen PC 50 kg/ }));
    // Rack comes with the goods and the base unit is chosen by itself.
    expect(within(editor).getByLabelText('Rak')).toHaveValue(ids.location);
    await waitFor(() => expect(within(editor).getByLabelText('Satuan')).toHaveValue(ids.skuUnit));
    await user.type(within(editor).getByLabelText('Perubahan jumlah'), '-2,1250');
    await user.click(within(editor).getByRole('button', { name: 'Buat konsep' }));

    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(`/inventory/adjustments/${ids.adjustment}`),
    );
    expect(command?.headers.get('Idempotency-Key')).toBeTruthy();
    const body = (await command?.json()) as {
      adjustment_type: string;
      lines: Array<{ quantity_delta: string }>;
    };
    expect(body).toMatchObject({
      warehouse_id: ids.warehouse,
      reason_code_id: ids.reason,
      adjustment_type: 'KOREKSI',
      lines: [{ sku_id: ids.sku, stock_location_id: ids.location, sku_unit_id: ids.skuUnit }],
    });
    expect(body.lines[0]?.quantity_delta).toBe('-2.1250');
  });

  it('keeps approval actions separate and allows revision after RETURNED', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json(
        envelope(
          adjustment({
            status: 'PENDING_APPROVAL',
            effective_workflow_label: 'RETURNED',
            approval_status: 'RETURNED',
            approval_request_id: ids.approval,
          }),
        ),
      ),
    );
    const user = userEvent.setup();
    render(<StockAdjustmentDetailContent adjustmentId={ids.adjustment} />, { wrapper: Wrapper });

    expect(await screen.findByText(/Permintaan dikembalikan/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Buka permintaan persetujuan' })).toHaveAttribute(
      'href',
      `/approvals/${ids.approval}`,
    );
    expect(screen.queryByRole('button', { name: /Setujui|Tolak/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit draft' }));
    expect(screen.getByDisplayValue('-2.1250')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Simpan konsep' })).toBeVisible();
  });

  it('edits a draft with optimistic concurrency without changing decimal representation', async () => {
    let patchRequest: Request | undefined;
    let current = adjustment();
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (
        url.pathname === `/api/v1/stock-adjustments/${ids.adjustment}` &&
        init?.method === 'PATCH'
      ) {
        patchRequest = new Request(url, init);
        current = adjustment({
          version_no: 3,
          lines: adjustment().lines.map((line) => ({ ...line, quantity_delta: '-3.5000' })),
        });
      }
      return json(envelope(current));
    });
    const user = userEvent.setup();
    render(<StockAdjustmentDetailContent adjustmentId={ids.adjustment} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'ADJ-2026-0001', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Edit draft' }));
    const quantity = screen.getByLabelText('Perubahan jumlah');
    await user.clear(quantity);
    await user.type(quantity, '-3.5000');
    await user.click(screen.getByRole('button', { name: 'Simpan konsep' }));

    expect(await screen.findByText('Konsep berhasil disimpan.')).toBeVisible();
    expect(patchRequest?.headers.get('If-Match')).toBe('"v2"');
    expect(patchRequest?.headers.get('Idempotency-Key')).toBeTruthy();
    const body = (await patchRequest?.json()) as {
      expected_version: number;
      lines: Array<{ quantity_delta: string }>;
    };
    expect(body.expected_version).toBe(2);
    expect(body.lines[0]?.quantity_delta).toBe('-3.5000');
  });

  it.each([
    {
      button: 'Ajukan untuk persetujuan',
      command: 'submit',
      success: 'Dokumen berhasil diajukan untuk persetujuan.',
      initial: {},
      result: { status: 'PENDING_APPROVAL', effective_workflow_label: 'PENDING_APPROVAL' },
    },
    {
      button: 'Batalkan dokumen',
      command: 'cancel',
      success: 'Dokumen berhasil dibatalkan.',
      initial: {},
      result: { status: 'CANCELLED', effective_workflow_label: 'CANCELLED' },
    },
    {
      button: 'Bukukan stok',
      command: 'post',
      success: 'Penyesuaian berhasil dicatat ke buku stok.',
      initial: { status: 'APPROVED', effective_workflow_label: 'APPROVED' },
      result: {
        status: 'POSTED',
        effective_workflow_label: 'POSTED',
        inventory_posting_id: ids.posting,
      },
    },
  ])('executes $command through the canonical command endpoint', async (scenario) => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let current = adjustment(scenario.initial as Partial<StockAdjustment>);
    let commandRequest: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname.endsWith(`/${scenario.command}`) && init?.method === 'POST') {
        commandRequest = new Request(url, init);
        current = adjustment({ ...current, ...(scenario.result as Partial<StockAdjustment>) });
      }
      return json(envelope(current));
    });
    const user = userEvent.setup();
    render(<StockAdjustmentDetailContent adjustmentId={ids.adjustment} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'ADJ-2026-0001', level: 1 });
    await user.click(screen.getByRole('button', { name: scenario.button }));

    expect(await screen.findByText(scenario.success)).toBeVisible();
    expect(commandRequest?.headers.get('If-Match')).toBe('"v2"');
    expect(commandRequest?.headers.get('Idempotency-Key')).toBeTruthy();
    expect((await commandRequest?.json()) as unknown).toMatchObject({ expected_version: 2 });
  });

  it('posts only an approved document and surfaces stale-version conflict', async () => {
    let detailCalls = 0;
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname.endsWith('/post') && init?.method === 'POST') {
        return json(
          {
            error: { code: 'VERSION_CONFLICT', message: 'stale' },
            meta: { request_id: 'conflict' },
          },
          409,
        );
      }
      detailCalls += 1;
      return json(
        envelope(adjustment({ status: 'APPROVED', effective_workflow_label: 'APPROVED' })),
      );
    });
    const user = userEvent.setup();
    render(<StockAdjustmentDetailContent adjustmentId={ids.adjustment} />, { wrapper: Wrapper });
    await screen.findByText(/Persetujuan selesai/);
    await user.click(screen.getByRole('button', { name: 'Bukukan stok' }));
    expect(await screen.findByText(/Versi berubah/)).toBeVisible();
    expect(detailCalls).toBeGreaterThan(1);
  });

  it('renders posted evidence as immutable and handles forbidden resources', async () => {
    const posted = adjustment({
      status: 'POSTED',
      effective_workflow_label: 'POSTED',
      inventory_posting_id: ids.posting,
      lines: adjustment().lines.map((line) => ({
        ...line,
        inventory_posting_id: ids.posting,
        inventory_ledger_id: '76000000-0000-4000-8000-000000000013',
      })),
    });
    vi.mocked(globalThis.fetch).mockImplementation(() => json(envelope(posted)));
    const { unmount } = render(<StockAdjustmentDetailContent adjustmentId={ids.adjustment} />, {
      wrapper: Wrapper,
    });
    expect(
      await screen.findByText(/sudah dibukukan dan bersifat tidak dapat diubah/),
    ).toBeVisible();
    expect(screen.getAllByText(ids.posting).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Edit draft' })).not.toBeInTheDocument();
    unmount();

    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json({ error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' } }, 403),
    );
    render(<StockAdjustmentDetailContent adjustmentId={ids.adjustment} />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Anda tidak diizinkan mengakses penyesuaian stok ini.'),
    ).toBeVisible();
    expect(screen.queryByText('ADJ-2026-0001')).not.toBeInTheDocument();
  });
});
