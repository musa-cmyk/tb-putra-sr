// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PurchasingDetail,
  PurchasingList,
  PurchasingOverview,
} from '../app/purchasing/purchasing-workspaces';
import { PurchasingEditor } from '../app/purchasing/purchasing-editor';
import ReceiptPolicyPage from '../app/purchasing/receipt-policies/page';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
import type { ReactNode } from 'react';
const state = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'test-fixture-purchasing',
  profile: {
    permissions: [
      'purchase.order.read',
      'purchase.order.update',
      'purchase.order.submit',
      'purchase.order.send',
      'purchase.order.cancel',
      'purchase.order.close',
      'purchase.receipt.read',
      'purchase.receipt.reverse',
      'purchase.receipt.post',
      'master.product.read',
      'master.sku.read',
      'master.sku_unit.read',
      'master.supplier.read',
    ],
    session: {
      id: '77000000-0000-4000-8000-000000000001',
      context: {
        company_id: '77000000-0000-4000-8000-000000000002',
        branch_id: null,
        warehouse_id: null,
        counter_id: null,
      },
    },
  },
  logout: async () => {},
}));
vi.mock('../app/providers', () => ({ useSession: () => state }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/purchasing/orders',
}));
const id = '77000000-0000-4000-8000-000000000003',
  line = '77000000-0000-4000-8000-000000000004';
const json = (data: unknown, status = 200) =>
  Promise.resolve(
    new Response(
      JSON.stringify(
        status < 400
          ? { data, meta: { request_id: id, server_time: '2026-10-07T00:00:00Z' } }
          : data,
      ),
      { status, headers: { 'content-type': 'application/json' } },
    ),
  );
const defaultPermissions = [...state.profile.permissions];
let dispose: () => void;
let document: Record<string, unknown>;
let commands: Array<{ url: string; body: Record<string, unknown>; key: string | null }>;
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
beforeEach(() => {
  state.profile.permissions = [...defaultPermissions];
  commands = [];
  document = {
    id,
    document_no: 'TEST-PO-1',
    status: 'APPROVED',
    version_no: 3,
    lines: [],
    sent_evidence: [],
  };
  ({ dispose } = bindAuthenticatedApiSession(state));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/api/v1/goods-receipts/options?'))
        return json({ reasons: [{ id, code: 'UAT', name: 'Alasan UAT' }], locations: [] });
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        commands.push({
          url,
          body: JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<
            string,
            unknown
          >,
          key: new Headers(init.headers).get('Idempotency-Key'),
        });
        return json({ id, status: 'REQUESTED', version_no: 4 });
      }
      return json(document);
    }),
  );
});
afterEach(() => {
  dispose?.();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('F4 UI bound authenticated sessions and workflow controls', () => {
  it('P07 policy-only authority can discover Purchasing without PO authority', () => {
    state.profile.permissions = ['master.sku_receipt_policy.read'];
    render(<PurchasingOverview />, { wrapper: Wrapper });
    expect(screen.getByRole('link', { name: 'Pembelian' })).toBeVisible();
    expect(screen.getByRole('link', { name: /Aturan batch/ })).toBeVisible();
    expect(screen.queryByRole('link', { name: /Pesanan pembelian/ })).not.toBeInTheDocument();
  });
  it.each(['suppliers', 'orders', 'receipts', 'invoices'] as const)(
    'P07 %s read denial issues no resource query or command',
    (kind) => {
      state.profile.permissions = [];
      render(<PurchasingList kind={kind} />, { wrapper: Wrapper });
      expect(screen.queryByRole('button', { name: 'Buat konsep' })).not.toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();
    },
  );
  it.each([
    [
      'orders',
      [
        'DRAFT',
        'REQUESTED',
        'RETURNED',
        'APPROVED',
        'PARTIAL_RECEIVED',
        'RECEIVED',
        'CLOSED',
        'CANCELLED',
      ],
    ],
    ['receipts', ['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'CANCELLED']],
    ['invoices', ['DRAFT', 'PENDING_APPROVAL', 'POSTED']],
  ] as const)('P07 %s filters use only canonical persisted states', async (kind, statuses) => {
    state.profile.permissions.push('payable.invoice.read');
    document = { items: [], next_cursor: null };
    render(<PurchasingList kind={kind} />, { wrapper: Wrapper });
    await screen.findByText('Belum ada dokumen yang sesuai.');
    expect(
      Array.from(screen.getByLabelText<HTMLSelectElement>('Status').options).map(
        (option) => option.value,
      ),
    ).toEqual(['', ...statuses]);
  });
  it('P07 queue uses canonical filter and cursor navigation without treating page count as total', async () => {
    const user = userEvent.setup();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toContain('receiving_queue=true');
      return url.includes('cursor=')
        ? json({ items: [], next_cursor: null })
        : json({ items: [{ id, document_no: 'QUEUE-PO', status: 'APPROVED' }], next_cursor: line });
    });
    render(<PurchasingList kind="orders" queue />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: 'QUEUE-PO' });
    expect(screen.getByText('Bukan total seluruh perusahaan')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await screen.findByText('Belum ada dokumen yang sesuai.');
    await user.click(screen.getByRole('button', { name: 'Halaman sebelumnya' }));
    await screen.findByRole('link', { name: 'QUEUE-PO' });
    expect(screen.queryByRole('button', { name: 'Buat konsep' })).not.toBeInTheDocument();
  });
  it.each(['VERSION_CONFLICT', 'STATE_CONFLICT'])(
    'P07 %s refreshes state and removes stale command capability',
    async (code) => {
      const user = userEvent.setup();
      vi.mocked(fetch).mockImplementation(async (_input, init) => {
        if (init?.method === 'POST') {
          document = {
            id,
            document_no: 'LATEST-PO',
            status: 'CANCELLED',
            version_no: 4,
            lines: [],
          };
          return json({ error: { code, message: 'Concurrent change' } }, 409);
        }
        return json(document);
      });
      render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
      await user.click(await screen.findByRole('button', { name: 'Catat dikirim ke pemasok' }));
      await screen.findByRole('heading', { name: 'LATEST-PO' });
      expect(
        screen.queryByRole('button', { name: 'Catat dikirim ke pemasok' }),
      ).not.toBeInTheDocument();
      expect(screen.queryByText('Tindakan tersimpan.')).not.toBeInTheDocument();
    },
  );
  it('P07 forbidden reload removes cached document and commands', async () => {
    const user = userEvent.setup();
    render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'TEST-PO-1' });
    vi.mocked(fetch).mockImplementation(async () =>
      json({ error: { code: 'SCOPE_FORBIDDEN', message: 'Denied warehouse' } }, 403),
    );
    await user.click(screen.getByRole('button', { name: 'Muat ulang versi terbaru' }));
    await screen.findByText(/Konteks perusahaan atau gudang di luar kewenangan/);
    expect(screen.queryByRole('heading', { name: 'TEST-PO-1' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Catat dikirim ke pemasok' }),
    ).not.toBeInTheDocument();
  });
  it.each(['PENDING', 'RETURNED', 'REJECTED', 'EXPIRED'])(
    'P07 receipt %s approval cannot expose posting',
    async (approval_status) => {
      document = {
        id,
        document_no: 'WAIT-GR',
        status: 'PENDING_APPROVAL',
        approval_status,
        version_no: 2,
        lines: [],
      };
      render(<PurchasingDetail kind="receipts" id={id} />, { wrapper: Wrapper });
      await screen.findByRole('heading', { name: 'WAIT-GR' });
      expect(screen.queryByRole('button', { name: /Bukukan penerimaan/ })).not.toBeInTheDocument();
    },
  );
  it('P07 approved receipt exception exposes a separate posting command', async () => {
    document = {
      id,
      document_no: 'APPROVED-GR',
      status: 'PENDING_APPROVAL',
      approval_status: 'APPROVED',
      version_no: 2,
      lines: [],
    };
    render(<PurchasingDetail kind="receipts" id={id} />, { wrapper: Wrapper });
    expect(await screen.findByRole('button', { name: /Bukukan penerimaan/ })).toBeVisible();
    expect(commands).toHaveLength(0);
  });
  it.each([
    [
      'orders',
      'REQUESTED',
      'EXPIRED',
      'Permintaan persetujuan kedaluwarsa. Dokumen belum diaktifkan.',
    ],
    [
      'orders',
      'REQUESTED',
      'CANCELLED',
      'Permintaan persetujuan dibatalkan. Dokumen belum diaktifkan.',
    ],
    [
      'receipts',
      'PENDING_APPROVAL',
      'EXPIRED',
      'Permintaan persetujuan kedaluwarsa. Dokumen belum diaktifkan.',
    ],
    [
      'receipts',
      'PENDING_APPROVAL',
      'CANCELLED',
      'Permintaan persetujuan dibatalkan. Dokumen belum diaktifkan.',
    ],
  ] as const)(
    'UX-02 %s approval %s/%s shows terminal guidance without activation',
    async (kind, status, approval_status, message) => {
      document = {
        id,
        document_no: 'TERMINAL-APPROVAL',
        status,
        approval_status,
        version_no: 2,
        lines: [],
      };
      render(<PurchasingDetail kind={kind} id={id} />, { wrapper: Wrapper });
      await screen.findByRole('heading', { name: 'TERMINAL-APPROVAL' });
      expect(screen.getByText(message)).toBeVisible();
      expect(
        screen.getByText(
          approval_status === 'EXPIRED'
            ? 'Diajukan — persetujuan kedaluwarsa'
            : 'Diajukan — persetujuan dibatalkan',
        ),
      ).toBeVisible();
      expect(screen.queryByText('Menunggu approval')).not.toBeInTheDocument();
      expect(screen.queryByText('Menunggu keputusan pemeriksa lain.')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Bukukan penerimaan/ })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Catat dikirim ke pemasok' }),
      ).not.toBeInTheDocument();
      expect(commands).toHaveLength(0);
    },
  );
  it('P07 supplier contacts require their own read permission and expose canonical contact fields', async () => {
    document = {
      id,
      name: 'SUPPLIER-P07',
      version_no: 1,
      contacts: [
        {
          id: line,
          name: 'Contact P07',
          phone: '021-0000',
          email: 'fixture@example.invalid',
          role_title: 'Purchasing',
        },
      ],
    };
    const view = render(<PurchasingDetail kind="suppliers" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'SUPPLIER-P07' });
    expect(screen.queryByText('Contact P07')).not.toBeInTheDocument();
    state.profile.permissions.push('master.supplier_contact.read');
    view.rerender(<PurchasingDetail kind="suppliers" id={id} />);
    expect(await screen.findByText('Contact P07')).toBeVisible();
    expect(screen.getByText(/fixture@example.invalid/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Tambah kontak' })).not.toBeInTheDocument();
  });
  it('renders empty list and loading-complete state', async () => {
    document = { items: [], next_cursor: null };
    render(<PurchasingList kind="orders" />, { wrapper: Wrapper });
    expect(await screen.findByText('Belum ada dokumen yang sesuai.')).toBeVisible();
  });
  it.each(['REQUESTED', 'RETURNED', 'CANCELLED', 'PARTIAL_RECEIVED', 'RECEIVED'])(
    'presents canonical %s state',
    async (status) => {
      document.status = status;
      render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
      expect(await screen.findByRole('heading', { name: 'TEST-PO-1' })).toBeVisible();
      if (status === 'RETURNED') {
        expect(screen.getByRole('button', { name: 'Edit draft' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Kirim ulang' })).toBeVisible();
      }
      if (status === 'REQUESTED' || status === 'CANCELLED')
        expect(screen.queryByRole('button', { name: 'Edit draft' })).not.toBeInTheDocument();
    },
  );
  it('sent evidence preserves APPROVED state and authenticated idempotency/OCC', async () => {
    const user = userEvent.setup();
    render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'TEST-PO-1' });
    await user.type(screen.getByLabelText('Referensi pengiriman'), 'REF-TEST');
    await user.click(screen.getByRole('button', { name: 'Catat dikirim ke pemasok' }));
    await waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]!.body).toMatchObject({ expected_version: 3, reference: 'REF-TEST' });
    expect(commands[0]!.key).toBeTruthy();
  });
  it('partial reversal sends only selected source lines and exact decimal text', async () => {
    document = {
      id,
      document_no: 'TEST-GR-1',
      warehouse_id: id,
      status: 'POSTED',
      version_no: 2,
      reversal_condition: 'NONE',
      lines: [
        {
          id: line,
          sku_id: 'TEST-SKU',
          remaining_reversible_qty: '8.0000',
          accepted_qty_base: '10.0000',
          rejected_qty_base: '0.0000',
        },
      ],
    };
    const user = userEvent.setup();
    render(<PurchasingDetail kind="receipts" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'TEST-GR-1' });
    await user.type(screen.getByLabelText('Alasan wajib'), 'Test correction');
    await user.selectOptions(screen.getByLabelText('Kode alasan Purchasing'), id);
    await user.type(screen.getByLabelText(/Qty dasar dibalik/), '2.1250');
    await user.click(screen.getByRole('button', { name: 'Ajukan reversal' }));
    await waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]!.body.lines).toEqual([
      { goods_receipt_item_id: line, quantity_base: '2.1250' },
    ]);
  });
  it.each([
    ['VERSION_CONFLICT', 'Versi berubah.'],
    ['STATE_CONFLICT', 'Aturan atau pengaturan'],
    ['FORBIDDEN', 'Anda tidak memiliki izin'],
  ])('distinguishes %s failure', async (code, message) => {
    vi.mocked(fetch).mockImplementation(async () =>
      json({ error: { code, message: 'Fixed test failure' } }, 409),
    );
    render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
    expect(await screen.findByText(new RegExp(message))).toBeVisible();
  });
  it('AP-01 tagihan cocok: tombol bukukan jadi hutang mengirim versi', async () => {
    document = {
      id,
      version_no: 3,
      status: 'DRAFT',
      match_status: 'MATCHED',
      supplier_invoice_no: 'TEST-INV',
    };
    state.profile.permissions.push('payable.invoice.read', 'payable.invoice.post');
    render(<PurchasingDetail kind="invoices" id={id} />, { wrapper: Wrapper });
    expect(await screen.findByText(/Stok tidak berubah/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Bukukan jadi hutang' }));
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([url]) => String(url).endsWith(`/supplier-invoices/${id}/post`)),
      ).toBe(true),
    );
    const call = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith(`/supplier-invoices/${id}/post`))!;
    expect(JSON.parse(String(call[1]!.body))).toEqual({ expected_version: 3 });
    state.profile.permissions = state.profile.permissions.filter(
      (permission) => !permission.startsWith('payable.invoice.'),
    );
  });
  it('AP-01 tagihan tidak cocok: ajukan ke Pemeriksa; sudah dibukukan: tampil sisa hutang', async () => {
    state.profile.permissions.push('payable.invoice.read', 'payable.invoice.post');
    document = {
      id,
      version_no: 1,
      status: 'DRAFT',
      match_status: 'MISMATCH',
      supplier_invoice_no: 'TEST-INV',
    };
    const view = render(<PurchasingDetail kind="invoices" id={id} />, { wrapper: Wrapper });
    expect(await screen.findByText(/Pemeriksa harus menyetujui selisihnya/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ajukan ke Pemeriksa' })).toBeVisible();
    view.unmount();
    document = {
      id,
      version_no: 2,
      status: 'POSTED',
      match_status: 'MATCHED',
      remaining_amount_cache: '100.00',
      supplier_invoice_no: 'TEST-INV',
    };
    render(<PurchasingDetail kind="invoices" id={id} />, { wrapper: Wrapper });
    expect(await screen.findByText(/Sisa hutang tagihan ini: Rp 100.00/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Bukukan jadi hutang' })).not.toBeInTheDocument();
    state.profile.permissions = state.profile.permissions.filter(
      (permission) => !permission.startsWith('payable.invoice.'),
    );
  });
  it('refreshes an expired command session and preserves its idempotency identity', async () => {
    vi.spyOn(globalThis.document, 'cookie', 'get').mockReturnValue('__Host-tbpsr_csrf=f4-test');
    const requests: Array<{ url: string; key: string | null; authorization: string | null }> = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        headers = new Headers(init?.headers);
      requests.push({
        url,
        key: headers.get('Idempotency-Key'),
        authorization: headers.get('Authorization'),
      });
      if (url === '/api/v1/auth/refresh') return json({ access_token: 'rotated-test-purchasing' });
      if (url === '/api/v1/me') return json(state.profile);
      if (url.endsWith('/mark-sent'))
        return requests.filter((request) => request.url === url).length === 1
          ? json(
              { error: { code: 'AUTH_ACCESS_TOKEN_EXPIRED', message: 'Expired test session' } },
              401,
            )
          : json({ id, reference: 'REF-RENEWED' });
      return json(document);
    });
    const user = userEvent.setup();
    render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'TEST-PO-1' });
    await user.type(screen.getByLabelText('Referensi pengiriman'), 'REF-RENEWED');
    await user.click(screen.getByRole('button', { name: 'Catat dikirim ke pemasok' }));
    await waitFor(() =>
      expect(requests.filter((request) => request.url.endsWith('/mark-sent'))).toHaveLength(2),
    );
    const attempts = requests.filter((request) => request.url.endsWith('/mark-sent'));
    expect(attempts[1]!.key).toBe(attempts[0]!.key);
    expect(attempts[1]!.authorization).toBe('Bearer rotated-test-purchasing');
    expect(requests.filter((request) => request.url === '/api/v1/auth/refresh')).toHaveLength(1);
  });
  it('shows frozen commercial amounts, receiving progress, batch/expiry and inventory lineage', async () => {
    document = {
      id,
      version_no: 2,
      status: 'POSTED',
      document_no: 'COMMERCIAL-GR',
      grand_total: '90.00',
      inventory_posting_id: 'POSTING-F4',
      lines: [
        {
          id: line,
          description_snapshot: 'Frozen SKU',
          qty: '10.0000',
          unit_price: '10.00',
          discount_amount: '10.00',
          tax_amount: '0.00',
          line_total: '90.00',
          received_qty_base_cache: '8.0000',
          remaining_qty_base: '2.0000',
          stock_location_id: 'LOCATION-F4',
          batch_no: 'BATCH-F4',
          expiry_date: '2030-01-01',
        },
      ],
    };
    render(<PurchasingDetail kind="receipts" id={id} />, { wrapper: Wrapper });
    expect(await screen.findByText('Frozen SKU')).toBeVisible();
    expect(screen.getByText('BATCH-F4')).toBeVisible();
    expect(screen.getByText('2030-01-01')).toBeVisible();
    expect(screen.getByText('POSTING-F4')).toBeVisible();
    expect(screen.getByText('8.0000')).toBeVisible();
  });
  it('policy UI requires explicit boolean choices and sends no invented defaults', async () => {
    state.profile.permissions.push(
      'master.sku_receipt_policy.read',
      'master.sku_receipt_policy.create',
    );
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST') {
        const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >;
        commands.push({ url, body, key: new Headers(init.headers).get('Idempotency-Key') });
        return json({ id, version_no: 1, ...body });
      }
      if (url.startsWith('/api/v1/master/products?')) return json([{ id, name: 'Product F4' }]);
      if (url.includes('/skus?')) return json([{ id: line, sku: 'SKU-F4' }]);
      if (url.endsWith('/units')) return json({ revisions: [] });
      return json({ items: [] });
    });
    const user = userEvent.setup();
    render(<ReceiptPolicyPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'Product F4' });
    await user.selectOptions(await screen.findByLabelText('Produk'), id);
    await screen.findByRole('option', { name: 'SKU-F4' });
    await user.selectOptions(await screen.findByLabelText('SKU'), line);
    expect(
      await screen.findByText(
        'Aturan belum diatur. Pembukuan penerimaan barang (GR) akan ditahan.',
      ),
    ).toBeVisible();
    expect(screen.getByLabelText('Batch wajib')).toHaveValue('');
    expect(screen.getByLabelText('Kedaluwarsa wajib')).toHaveValue('');
    fireEvent.submit(screen.getByRole('form', { name: 'Aturan SKU' }));
    expect(commands).toHaveLength(0);
    await user.selectOptions(screen.getByLabelText('Batch wajib'), 'false');
    await user.selectOptions(screen.getByLabelText('Kedaluwarsa wajib'), 'false');
    await user.type(screen.getByLabelText(/Berlaku mulai/), '2020-01-01T00:00:00Z');
    await user.click(screen.getByRole('button', { name: 'Simpan aturan' }));
    await waitFor(() => expect(commands).toHaveLength(1));
    expect(commands[0]!.body).toEqual({
      batch_required: false,
      expiry_required: false,
      effective_from: '2020-01-01T00:00:00Z',
      effective_to: null,
    });
  });
  it('scope switch removes the previous scope document immediately', async () => {
    const original = state.profile.session.context.company_id;
    const view = render(<PurchasingDetail kind="orders" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'TEST-PO-1' });
    try {
      state.profile.session.context.company_id = '77000000-0000-4000-8000-000000000099';
      document = { id, version_no: 1, status: 'DRAFT', document_no: 'OTHER-SCOPE' };
      view.rerender(<PurchasingDetail kind="orders" id={id} />);
      expect(screen.queryByRole('heading', { name: 'TEST-PO-1' })).not.toBeInTheDocument();
    } finally {
      state.profile.session.context.company_id = original;
    }
  });
  it('receiving scanner verifies frozen PO SKU without changing its purchase unit', async () => {
    const submit = vi.fn(),
      user = userEvent.setup();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith('/api/v1/master/products?')) return json([]);
      if (url.includes('/barcodes/'))
        return json({ target_type: 'SKU', target_id: line, association_state: 'CURRENT' });
      if (url.endsWith('/units'))
        return json({
          revisions: [
            {
              id,
              unit_code: 'PCS',
              allow_purchase: true,
              currently_effective: true,
              conversion_to_base: '1',
            },
          ],
        });
      if (url === '/api/v1/me/contexts') return json({ warehouses: [{ id, name: 'Warehouse' }] });
      if (url.includes('/options?')) return json({ reasons: [], locations: [] });
      return json({ items: [{ id, name: 'Supplier' }] });
    });
    render(
      <PurchasingEditor
        kind="receipts"
        context={{
          accessToken: state.accessToken,
          companyId: state.profile.session.context.company_id,
        }}
        initial={{
          id,
          version_no: 1,
          purchase_order_id: id,
          supplier_id: id,
          warehouse_id: id,
          lines: [
            {
              id: line,
              version_no: 1,
              purchase_order_item_id: line,
              sku_id: line,
              sku_unit_id: id,
            },
          ],
        }}
        pending={false}
        onSubmit={submit}
        onCancel={() => {}}
      />,
      { wrapper: Wrapper },
    );
    await user.type(screen.getByLabelText('Scan barcode'), 'SKU-F4{Enter}');
    await waitFor(() => expect(screen.getByLabelText('Satuan pembelian')).toHaveValue(id));
    expect(screen.getByLabelText('SKU')).toBeDisabled();
    expect(screen.getByLabelText('Satuan pembelian')).toBeDisabled();
    expect(submit).not.toHaveBeenCalled();
  });
});
