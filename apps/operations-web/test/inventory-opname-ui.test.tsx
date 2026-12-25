// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StockOpnameDetailContent } from '../app/inventory/opname/[opnameId]/opname-detail-workspace';
import { StockOpnameListContent } from '../app/inventory/opname/opname-list-workspace';
import type { StockOpname } from '../app/inventory/inventory-api';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import { stockLookup, stockLookupPermissions } from './helpers/stock-lookups';

const ids = {
  company: '78000000-0000-4000-8000-000000000001',
  warehouse: '78000000-0000-4000-8000-000000000002',
  opname: '78000000-0000-4000-8000-000000000003',
  reason: '78000000-0000-4000-8000-000000000004',
  sku: '78000000-0000-4000-8000-000000000005',
  location: '78000000-0000-4000-8000-000000000006',
  skuUnit: '78000000-0000-4000-8000-000000000007',
  line: '78000000-0000-4000-8000-000000000008',
  approval: '78000000-0000-4000-8000-000000000009',
  posting: '78000000-0000-4000-8000-000000000010',
  ledger: '78000000-0000-4000-8000-000000000011',
};

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useParams: () => ({}) }));

const sessionState = vi.hoisted(() => ({
  accessToken: 'opname-token',
  profile: {
    permissions: [
      'inventory.opname.read',
      'inventory.opname.create',
      'inventory.opname.count',
      'inventory.opname.review',
      'inventory.opname.post',
    ],
    session: { context: { company_id: '78000000-0000-4000-8000-000000000001' } },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => sessionState }));

function opname(overrides: Partial<StockOpname> = {}): StockOpname {
  return {
    id: ids.opname,
    company_id: ids.company,
    branch_id: '78000000-0000-4000-8000-000000000012',
    warehouse_id: ids.warehouse,
    document_no: 'OPN-2026-0001',
    reason_code_id: ids.reason,
    notes: 'Hitung fisik bulanan',
    status: 'COUNTING',
    approval_status: null,
    effective_workflow_label: 'COUNTING',
    count_mode: 'SELECTED',
    freeze_movement: true,
    snapshot_at: '2026-09-27T08:00:00.000Z',
    started_at: '2026-09-27T08:00:00.000Z',
    submitted_at: null,
    submitted_by: null,
    approval_request_id: null,
    approved_at: null,
    approved_by: null,
    completed_at: null,
    inventory_posting_id: null,
    cancelled_at: null,
    cancelled_by: null,
    correlation_id: 'correlation-opname',
    version_no: 2,
    created_at: '2026-09-27T08:00:00.000Z',
    created_by: '78000000-0000-4000-8000-000000000013',
    updated_at: '2026-09-27T08:00:00.000Z',
    updated_by: null,
    lines: [
      {
        id: ids.line,
        line_no: 1,
        sku_id: ids.sku,
        stock_location_id: ids.location,
        sku_unit_id: ids.skuUnit,
        system_qty_base: '10.1250',
        system_balance_version: 4,
        snapshot_last_ledger_id: ids.ledger,
        counted_qty_base: '12.3750',
        variance_qty_base: '2.2500',
        reason_code_id: null,
        note: null,
        inventory_ledger_id: null,
      },
    ],
    ...overrides,
  };
}

function envelope(data: unknown, nextCursor: string | null = null) {
  return {
    data,
    meta: {
      request_id: '78000000-0000-4000-8000-000000000099',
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

describe('F2-A.7c2 stock opname UI', () => {
  let apiSession: ReturnType<typeof bindAuthenticatedApiSession>;

  beforeEach(() => {
    apiSession = bindAuthenticatedApiSession(sessionState);
    push.mockReset();
    sessionState.profile.permissions = [
      'inventory.opname.read',
      'inventory.opname.create',
      'inventory.opname.count',
      'inventory.opname.review',
      'inventory.opname.post',
      ...stockLookupPermissions,
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => json(envelope([opname()], 'next')));
  });

  afterEach(() => {
    cleanup();
    apiSession.dispose();
    vi.restoreAllMocks();
  });

  it('renders list, freeze evidence, filters, and stable pagination', async () => {
    const urls: URL[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      urls.push(url);
      return json(envelope([opname()], url.searchParams.has('cursor') ? null : 'next'));
    });
    const user = userEvent.setup();
    render(<StockOpnameListContent />, { wrapper: Wrapper });

    expect(await screen.findByText('OPN-2026-0001')).toBeVisible();
    expect(screen.getByText('Pergerakan stok dibekukan')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Status dokumen'), 'APPROVED');
    await screen.findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(screen.getByLabelText('Gudang'), 'Gudang Utama');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('status')).toBe('APPROVED'));
    expect(urls.at(-1)?.searchParams.get('warehouse_id')).toBe(ids.warehouse);
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('cursor')).toBe('next'));
  });

  it('creates selected scope without client-side duplicate rows', async () => {
    let request: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname === '/api/v1/stock-opnames' && init?.method === 'POST') {
        request = new Request(url, init);
        return json(envelope(opname({ status: 'DRAFT', effective_workflow_label: 'DRAFT' })), 201);
      }
      return json(envelope([]));
    });
    const user = userEvent.setup();
    render(<StockOpnameListContent />, { wrapper: Wrapper });
    await screen.findByText('Belum ada stok opname di cabang/gudang Anda.');
    await user.click(screen.getByRole('button', { name: 'Buat opname' }));
    const editor = screen
      .getByRole('heading', { name: 'Buat opname', level: 2 })
      .closest('section')!;
    // Names only: no technical ID is typed or shown.
    await within(editor).findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(within(editor).getByLabelText('Gudang'), 'Gudang Utama');
    await within(editor).findByRole('option', { name: 'Koreksi hitung stok' });
    expect(within(editor).queryByRole('option', { name: 'Uang kurang' })).toBeNull();
    await user.selectOptions(within(editor).getByLabelText('Alasan'), 'Koreksi hitung stok');
    await user.click(within(editor).getByLabelText('Bekukan pergerakan stok selama opname'));
    await user.click(await within(editor).findByRole('button', { name: /Semen PC 50 kg/ }));
    expect(editor.textContent).not.toContain(ids.sku);
    expect(editor.textContent).not.toContain(ids.location);
    await user.click(within(editor).getByRole('button', { name: 'Buat opname' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(`/inventory/opname/${ids.opname}`));
    expect(request?.headers.get('Idempotency-Key')).toBeTruthy();
    expect((await request?.json()) as unknown).toMatchObject({
      warehouse_id: ids.warehouse,
      reason_code_id: ids.reason,
      freeze_movement: true,
      lines: [{ sku_id: ids.sku, stock_location_id: ids.location }],
    });
  });

  it('offers each item once and keeps the form when something is missing', async () => {
    const posts: string[] = [];
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (init?.method === 'POST') posts.push(url.pathname);
      return json(envelope([]));
    });
    const user = userEvent.setup();
    render(<StockOpnameListContent />, { wrapper: Wrapper });
    await screen.findByText('Belum ada stok opname di cabang/gudang Anda.');
    await user.click(screen.getByRole('button', { name: 'Buat opname' }));
    const editor = screen
      .getByRole('heading', { name: 'Buat opname', level: 2 })
      .closest('section')!;
    expect(within(editor).getByText(/Pilih gudang dulu/)).toBeVisible();
    await within(editor).findByRole('option', { name: 'Gudang Utama' });
    await user.selectOptions(within(editor).getByLabelText('Gudang'), 'Gudang Utama');
    await user.click(
      await within(editor).findByRole('button', { name: 'Masukkan semua barang gudang ini' }),
    );
    const lines = await within(editor).findByRole('list', { name: 'Barang yang dihitung' });
    expect(within(lines).getAllByRole('listitem')).toHaveLength(1);
    // Already chosen goods cannot be added twice.
    expect(within(editor).getByRole('button', { name: /Sudah ada di daftar/ })).toBeDisabled();
    await user.click(within(editor).getByRole('button', { name: 'Buat opname' }));
    expect(
      within(editor).getByText('Pilih gudang, alasan, dan minimal satu barang beserta raknya.'),
    ).toBeVisible();
    expect(within(lines).getByText('Semen PC 50 kg')).toBeVisible();
    await user.click(within(editor).getByRole('button', { name: 'Hapus Semen PC 50 kg' }));
    expect(within(editor).getByText(/Belum ada barang/)).toBeVisible();
    expect(posts).toEqual([]);
  });

  it('tells the person when the account may not read the names', async () => {
    sessionState.profile.permissions = ['inventory.opname.read', 'inventory.opname.create'];
    vi.mocked(globalThis.fetch).mockImplementation((input) => {
      return stockLookup(urlOf(input), ids) ?? json(envelope([]));
    });
    const user = userEvent.setup();
    render(<StockOpnameListContent />, { wrapper: Wrapper });
    await screen.findByText('Belum ada stok opname di cabang/gudang Anda.');
    await user.click(screen.getByRole('button', { name: 'Buat opname' }));
    expect(screen.getByText(/belum diberi izin melihat daftar pilihan ini/)).toBeVisible();
  });

  it('renders exact decimal snapshot/count/variance and keeps approval actions separate', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      (input) =>
        stockLookup(urlOf(input), ids) ??
        json(
          envelope(
            opname({
              status: 'PENDING_APPROVAL',
              effective_workflow_label: 'PENDING_APPROVAL',
              approval_status: 'PENDING',
              approval_request_id: ids.approval,
            }),
          ),
        ),
    );
    render(<StockOpnameDetailContent opnameId={ids.opname} />, { wrapper: Wrapper });

    expect(await screen.findByText(/Menunggu keputusan di modul Persetujuan/)).toBeVisible();
    expect(screen.getAllByTitle('10.1250').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Selisih positif/)[0]).toHaveTextContent('Selisih positif: 2,25');
    expect((await screen.findAllByText('Semen PC 50 kg')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Rak Utama').length).toBeGreaterThan(0);
    expect(screen.queryByText(ids.sku)).toBeNull();
    expect(screen.getByRole('link', { name: 'Buka permintaan persetujuan' })).toHaveAttribute(
      'href',
      `/approvals/${ids.approval}`,
    );
    expect(screen.queryByRole('button', { name: /Setujui|Tolak/ })).not.toBeInTheDocument();
  });

  it('updates physical counts with exact strings and optimistic concurrency', async () => {
    let countRequest: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname.endsWith('/counts') && init?.method === 'PUT') {
        countRequest = new Request(url, init);
        return json(envelope(opname({ version_no: 3 })));
      }
      return json(envelope(opname()));
    });
    const user = userEvent.setup();
    render(<StockOpnameDetailContent opnameId={ids.opname} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'OPN-2026-0001', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Perbarui hitungan' }));
    const quantity = screen.getByLabelText('Hasil hitung fisik');
    await user.clear(quantity);
    await user.type(quantity, '12.5000');
    // The difference is shown while typing, so a wrong number is noticed before saving.
    expect(screen.getByText('2,375')).toBeVisible();
    expect(screen.getByRole('heading', { name: '1. Semen PC 50 kg' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Simpan hitungan' }));

    expect(await screen.findByText('Hitungan fisik berhasil disimpan.')).toBeVisible();
    expect(countRequest?.headers.get('If-Match')).toBe('"v2"');
    expect(countRequest?.headers.get('Idempotency-Key')).toBeTruthy();
    expect((await countRequest?.json()) as unknown).toMatchObject({
      expected_version: 2,
      lines: [{ line_id: ids.line, counted_qty_base: '12.5000' }],
    });
  });

  it.each([
    {
      button: 'Ajukan untuk persetujuan',
      command: 'review',
      initial: {},
      success: 'Stok opname berhasil diajukan untuk persetujuan.',
    },
    {
      button: 'Batalkan dokumen',
      command: 'cancel',
      initial: {},
      success: 'Stok opname berhasil dibatalkan.',
    },
    {
      button: 'Bukukan selisih stok',
      command: 'post',
      initial: {
        status: 'APPROVED',
        effective_workflow_label: 'APPROVED',
        approval_status: 'APPROVED',
      },
      success: 'Selisih opname berhasil dicatat ke buku stok.',
    },
  ])('executes $command only through the canonical endpoint', async (scenario) => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    let commandRequest: Request | undefined;
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname.endsWith(`/${scenario.command}`) && init?.method === 'POST') {
        commandRequest = new Request(url, init);
      }
      return json(envelope(opname(scenario.initial as Partial<StockOpname>)));
    });
    const user = userEvent.setup();
    render(<StockOpnameDetailContent opnameId={ids.opname} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'OPN-2026-0001', level: 1 });
    await user.click(screen.getByRole('button', { name: scenario.button }));
    expect(await screen.findByText(scenario.success)).toBeVisible();
    expect(commandRequest?.headers.get('If-Match')).toBe('"v2"');
    expect(commandRequest?.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('allows count revision after RETURNED and reports snapshot drift on post', async () => {
    let returned = true;
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = urlOf(input);
      const lookup = stockLookup(url, ids);
      if (lookup) return lookup;
      if (url.pathname.endsWith('/post') && init?.method === 'POST') {
        returned = false;
        return json(
          { error: { code: 'VERSION_CONFLICT', message: 'Stock changed after opname snapshot' } },
          409,
        );
      }
      return json(
        envelope(
          returned
            ? opname({
                status: 'PENDING_APPROVAL',
                effective_workflow_label: 'RETURNED',
                approval_status: 'RETURNED',
              })
            : opname({
                status: 'APPROVED',
                effective_workflow_label: 'APPROVED',
                approval_status: 'APPROVED',
              }),
        ),
      );
    });
    const user = userEvent.setup();
    const { unmount } = render(<StockOpnameDetailContent opnameId={ids.opname} />, {
      wrapper: Wrapper,
    });
    expect(await screen.findByText(/Permintaan dikembalikan/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Perbarui hitungan' })).toBeVisible();
    unmount();

    returned = false;
    render(<StockOpnameDetailContent opnameId={ids.opname} />, { wrapper: Wrapper });
    await screen.findByText(/Persetujuan selesai/);
    await user.click(screen.getByRole('button', { name: 'Bukukan selisih stok' }));
    expect(await screen.findByText(/Saldo stok berubah setelah data dihitung/)).toBeVisible();
  });

  it('renders REJECTED as derived approval state while keeping counts revisable', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      (input) =>
        stockLookup(urlOf(input), ids) ??
        json(
          envelope(
            opname({
              status: 'PENDING_APPROVAL',
              effective_workflow_label: 'REJECTED',
              approval_status: 'REJECTED',
            }),
          ),
        ),
    );
    render(<StockOpnameDetailContent opnameId={ids.opname} />, { wrapper: Wrapper });
    expect(await screen.findByText(/Permintaan ditolak/)).toBeVisible();
    expect(screen.getByText('Menunggu persetujuan')).toBeVisible();
    expect(screen.queryByText('PENDING_APPROVAL')).toBeNull();
    expect(screen.getByRole('button', { name: 'Perbarui hitungan' })).toBeVisible();
  });

  it('renders posted evidence as immutable and hides forbidden resources', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      (input) =>
        stockLookup(urlOf(input), ids) ??
        json(
          envelope(
            opname({
              status: 'POSTED',
              effective_workflow_label: 'POSTED',
              inventory_posting_id: ids.posting,
              lines: opname().lines.map((line) => ({ ...line, inventory_ledger_id: ids.ledger })),
            }),
          ),
        ),
    );
    const { unmount } = render(<StockOpnameDetailContent opnameId={ids.opname} />, {
      wrapper: Wrapper,
    });
    expect(
      await screen.findByText(/sudah dibukukan dan bersifat tidak dapat diubah/),
    ).toBeVisible();
    expect(screen.getAllByText(ids.posting).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Perbarui hitungan' })).not.toBeInTheDocument();
    unmount();

    vi.mocked(globalThis.fetch).mockImplementation(() =>
      json({ error: { code: 'SCOPE_FORBIDDEN', message: 'hidden' } }, 403),
    );
    render(<StockOpnameDetailContent opnameId={ids.opname} />, { wrapper: Wrapper });
    expect(
      await screen.findByText('Anda tidak diizinkan mengakses stok opname ini.'),
    ).toBeVisible();
    expect(screen.queryByText('OPN-2026-0001')).not.toBeInTheDocument();
  });
});
