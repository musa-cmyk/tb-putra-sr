// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSwitch, LocaleProvider, useLocale } from '../app/lib/i18n';
import { ApiError } from '../app/lib/api';
import type * as Api from '../app/lib/api';
import type * as PurchasingApi from '../app/purchasing/purchasing-api';
import type { PurchasingContext, PurchasingRow } from '../app/purchasing/purchasing-api';
import { PurchasingDetail, PurchasingList } from '../app/purchasing/purchasing-workspaces';
import { PurchasingEditor, SkuUnitSelector } from '../app/purchasing/purchasing-editor';
import { PurchasingLookup } from '../app/purchasing/purchasing-lookup';
import PolicyPage from '../app/purchasing/receipt-policies/page';

const state = vi.hoisted(() => ({
  read: vi.fn<(context: PurchasingContext, path: string) => Promise<unknown>>(),
  command: vi.fn<typeof PurchasingApi.purchasingCommand>(),
  lookup: vi.fn<(path: string) => Promise<Api.ApiEnvelope<unknown>>>(),
  permissions: [] as string[],
}));
vi.mock('../app/providers', () => ({
  useSession: () => ({
    status: 'authenticated',
    accessToken: 'synthetic-purchasing-locale-fixture',
    logout: vi.fn(),
    profile: {
      permissions: state.permissions,
      session: { id: 'locale-session', context: { company_id: 'locale-company' } },
    },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/purchasing/orders',
}));
vi.mock('../app/purchasing/purchasing-api', async (original) => ({
  ...(await original<typeof PurchasingApi>()),
  purchasingRead: state.read,
  purchasingCommand: state.command,
}));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof Api>()),
  apiRequest: state.lookup,
}));

const context: PurchasingContext = {
  accessToken: 'synthetic-purchasing-locale-fixture',
  companyId: 'locale-company',
  cacheScope: 'locale-session',
};
const po: PurchasingRow = {
  id: 'po-1',
  version_no: 7,
  document_no: 'SYNTHETIC-PO',
  status: 'DRAFT',
  supplier_id: 'supplier-1',
  warehouse_id: 'warehouse-1',
  order_date: '2026-10-01',
  expected_date: '2026-10-04',
  currency_code: 'IDR',
  payment_term_days: 12,
  notes: 'draft note',
  lines: [
    {
      id: 'po-line-1',
      version_no: 1,
      sku_id: 'sku-1',
      sku_unit_id: 'unit-1',
      qty: '1.2500',
      unit_price: '123.45',
      discount_amount: '0.00',
      tax_amount: '0.00',
      conversion_to_base: '2.0000',
      remaining_qty_base: '2.5000',
      description_snapshot: 'Frozen synthetic line',
    },
  ],
};
let current: PurchasingRow;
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
function indonesian() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
    target: { value: 'id-ID' },
  });
}
function LookupHarness() {
  const { locale } = useLocale();
  const [value, setValue] = useState('');
  return (
    <>
      <LanguageSwitch />
      <PurchasingLookup
        context={context}
        path="/api/v1/master/products"
        label={locale === 'en-US' ? 'Product' : 'Produk'}
        locale={locale}
        enabled
        value={value}
        onChange={setValue}
      />
    </>
  );
}
beforeEach(() => {
  localStorage.clear();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  state.permissions = [
    'purchase.order.read',
    'purchase.order.update',
    'purchase.order.submit',
    'purchase.order.send',
    'purchase.order.cancel',
    'purchase.order.close',
    'purchase.receipt.read',
    'purchase.receipt.create',
    'purchase.receipt.post',
    'purchase.receipt.reverse',
    'master.product.read',
    'master.sku.read',
    'master.sku_unit.read',
    'master.supplier.read',
    'master.sku_receipt_policy.read',
    'master.sku_receipt_policy.create',
    'master.sku_receipt_policy.update',
  ];
  current = structuredClone(po);
  state.read.mockReset();
  state.command.mockReset();
  state.lookup.mockReset();
  state.read.mockImplementation((_context, path) =>
    Promise.resolve(
      path === '/api/v1/me/contexts'
        ? { warehouses: [{ id: 'warehouse-1', name: 'Synthetic warehouse' }] }
        : path.includes('/options?')
          ? {
              reasons: [
                {
                  id: 'reason-1',
                  name: 'Synthetic reason',
                  requires_note: true,
                  requires_attachment: true,
                },
              ],
              locations: [
                { id: 'location-1', name: 'Synthetic quarantine', location_type: 'QUARANTINE' },
              ],
            }
          : path.includes('/units')
            ? { revisions: [] }
            : path.includes('/receipt-policies')
              ? { items: [] }
              : path.includes('?')
                ? { items: [current], next_cursor: null }
                : current,
    ),
  );
  state.command.mockResolvedValue({ id: po.id, version_no: 8 });
  state.lookup.mockResolvedValue({
    data: [],
    meta: { request_id: 'synthetic-request', server_time: '2026-10-01T00:00:00Z' },
  });
  vi.stubGlobal('fetch', vi.fn());
});

describe('PRD-ADM-008 / F4-DEC-013: invoice DRAFT and matching presentation', () => {
  beforeEach(() => {
    state.permissions.push('payable.invoice.read', 'payable.invoice.create');
    current = {
      id: 'invoice-1',
      version_no: 5,
      status: 'DRAFT',
      supplier_invoice_no: 'SYNTHETIC-INVOICE',
      supplier_id: 'supplier-1',
      branch_id: 'branch-1',
      purchase_order_id: 'po-1',
      invoice_date: '2026-10-01',
      due_date: '2026-10-13',
      original_amount: '123.4500',
      match_status: 'SERVER_MATCH_RESULT',
      lines: [
        {
          id: 'invoice-line-1',
          version_no: 1,
          goods_receipt_item_id: 'gr-line-1',
          qty_base: '1.2500',
          unit_price: '123.45',
          tax_amount: '0.00',
          description: 'Synthetic invoice line',
        },
      ],
      match_facts_json: [
        {
          goods_receipt_item_id: 'gr-line-1',
          net_receivable_qty_base: '10.0000',
          prior_invoiced_qty_base: '2.5000',
          commercial_verified: true,
          match_variance_amount: '0.00',
        },
        {
          goods_receipt_item_id: 'gr-line-2',
          net_receivable_qty_base: '2.0000',
          prior_invoiced_qty_base: '0.0000',
          commercial_verified: false,
          match_variance_amount: '1.25',
        },
      ],
    };
    state.lookup.mockResolvedValue({
      data: {
        items: [{ id: 'supplier-1', version_no: 1, name: 'Synthetic supplier' }],
        next_cursor: null,
      },
      meta: { request_id: 'synthetic-request', server_time: '2026-10-01T00:00:00Z' },
    });
  });
  it('invoice list title, DRAFT filter and Finance notice follow locale without changing query or permissions', async () => {
    render(<PurchasingList kind="invoices" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: 'SYNTHETIC-INVOICE' });
    fireEvent.change(screen.getByLabelText('Cari'), { target: { value: 'SYNTHETIC' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'DRAFT' } });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const count = state.read.mock.calls.length;
    english();
    expect(screen.getByRole('heading', { name: 'Supplier invoices' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Invoices matching the PO and goods receipt can be posted to payables at once; mismatches need the checker.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Search')).toHaveValue('SYNTHETIC');
    expect(screen.getByRole('option', { name: 'Draft' })).toHaveValue('DRAFT');
    expect(screen.getByRole('link', { name: 'SYNTHETIC-INVOICE' })).toHaveAttribute(
      'href',
      '/purchasing/invoices/invoice-1',
    );
    expect(state.read).toHaveBeenCalledTimes(count);
    expect(state.read.mock.calls.at(-1)?.[1]).toContain(
      '/api/v1/supplier-invoices?page_size=25&search=SYNTHETIC&status=DRAFT',
    );
    expect(state.command).not.toHaveBeenCalled();
  });
  it('invoice facts and boundary translate while server result, quantities, variance and source IDs stay unchanged', async () => {
    render(<PurchasingDetail kind="invoices" id="invoice-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Rincian pencocokan' });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const count = state.read.mock.calls.length;
    english();
    expect(screen.getByRole('heading', { name: 'Matching facts' })).toBeInTheDocument();
    expect(screen.getByText('Invoice amount')).toBeInTheDocument();
    expect(screen.getByText('Matching result')).toBeInTheDocument();
    expect(screen.getByText('SERVER_MATCH_RESULT')).toBeInTheDocument();
    expect(screen.getByText('123.4500')).toBeInTheDocument();
    expect(
      screen.getByText(
        /GR line gr-line-1.*Remaining billable quantity 10\.0000.*Previously invoiced 2\.5000.*Commercial verification matches.*Amount variance 0\.00/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /GR line gr-line-2.*Commercial verification not yet matching \/ configuration incomplete.*Amount variance 1\.25/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Posting an invoice adds a payable to the supplier. Stock does not change.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Post.*invoice|Post.*payable|Edit draft/i }),
    ).not.toBeInTheDocument();
    expect(state.read).toHaveBeenCalledTimes(count);
    expect(state.command).not.toHaveBeenCalled();
    indonesian();
    expect(screen.getByRole('heading', { name: 'Rincian pencocokan' })).toBeInTheDocument();
    expect(screen.getByText('SERVER_MATCH_RESULT')).toBeInTheDocument();
  });
  it('invoice form keeps source GR, branch, dates and exact decimal input across both language directions', async () => {
    const submit = vi.fn();
    render(
      <>
        <LanguageSwitch />
        <PurchasingEditor
          kind="invoices"
          context={context}
          initial={current}
          pending={false}
          onSubmit={submit}
          onCancel={vi.fn()}
        />
      </>,
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    fireEvent.change(screen.getByLabelText('Kuantitas satuan dasar'), {
      target: { value: '2.1250' },
    });
    fireEvent.change(screen.getByLabelText('Harga satuan dasar'), { target: { value: '88.12' } });
    fireEvent.change(screen.getByLabelText('Deskripsi'), {
      target: { value: 'edited synthetic line' },
    });
    english();
    expect(screen.getByLabelText('Branch')).toHaveValue('branch-1');
    expect(screen.getByLabelText('Source PO')).toHaveValue('po-1');
    expect(screen.getByLabelText('Supplier invoice number')).toHaveValue('SYNTHETIC-INVOICE');
    expect(screen.getByLabelText('Source GR line')).toHaveValue('gr-line-1');
    expect(screen.getByLabelText('Quantity in base units')).toHaveValue('2.1250');
    expect(screen.getByLabelText('Price per base unit')).toHaveValue('88.12');
    expect(screen.getByLabelText('Due date')).toHaveValue('2026-10-13');
    indonesian();
    expect(screen.getByLabelText('Deskripsi')).toHaveValue('edited synthetic line');
    fireEvent.submit(screen.getByRole('form', { name: 'Form Purchasing' }));
    expect(submit).toHaveBeenCalledWith({
      branch_id: 'branch-1',
      purchase_order_id: 'po-1',
      supplier_invoice_no: 'SYNTHETIC-INVOICE',
      invoice_date: '2026-10-01',
      due_date: '2026-10-13',
      supplier_id: 'supplier-1',
      lines: [
        {
          goods_receipt_item_id: 'gr-line-1',
          qty_base: '2.1250',
          unit_price: '88.12',
          tax_amount: '0.00',
          description: 'edited synthetic line',
        },
      ],
    });
    expect(state.command).not.toHaveBeenCalled();
  });
  it('invoice create retry keeps canonical body and idempotency key when locale changes after uncertain failure', async () => {
    state.command.mockRejectedValue(new Error('synthetic uncertain result'));
    render(<PurchasingList kind="invoices" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: 'SYNTHETIC-INVOICE' });
    fireEvent.click(screen.getByRole('button', { name: 'Buat konsep' }));
    await screen.findByRole('option', { name: 'Synthetic supplier' });
    fireEvent.change(screen.getByLabelText('Pemasok'), { target: { value: 'supplier-1' } });
    for (const [label, value] of [
      ['Cabang', 'branch-1'],
      ['PO asal', 'po-1'],
      ['Nomor invoice pemasok', 'NEW-SYNTHETIC-INVOICE'],
      ['Tanggal invoice', '2026-10-01'],
      ['Jatuh tempo', '2026-10-13'],
      ['Baris GR asal', 'gr-line-1'],
      ['Kuantitas satuan dasar', '1.2500'],
      ['Harga satuan dasar', '123.45'],
      ['Pajak baris', '0.00'],
      ['Deskripsi', 'Synthetic line'],
    ]) {
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    }
    fireEvent.submit(screen.getByRole('form', { name: 'Form Purchasing' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Simpan konsep' })).toBeEnabled(),
    );
    expect(state.command).toHaveBeenCalledTimes(1);
    english();
    expect(screen.getByRole('heading', { name: 'Supplier invoice draft' })).toBeInTheDocument();
    expect(screen.getByLabelText('Supplier invoice number')).toHaveValue('NEW-SYNTHETIC-INVOICE');
    expect(screen.getByLabelText('Quantity in base units')).toHaveValue('1.2500');
    expect(state.command).toHaveBeenCalledTimes(1);
    fireEvent.submit(screen.getByRole('form', { name: 'Purchasing form' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
    expect(state.command.mock.calls[1]).toEqual(state.command.mock.calls[0]);
    expect(state.command.mock.calls[0]?.[1]).toBe('/api/v1/supplier-invoices');
    expect(state.command.mock.calls[0]?.[2]).toEqual({
      branch_id: 'branch-1',
      purchase_order_id: 'po-1',
      supplier_invoice_no: 'NEW-SYNTHETIC-INVOICE',
      invoice_date: '2026-10-01',
      due_date: '2026-10-13',
      supplier_id: 'supplier-1',
      lines: [
        {
          goods_receipt_item_id: 'gr-line-1',
          qty_base: '1.2500',
          unit_price: '123.45',
          tax_amount: '0.00',
          description: 'Synthetic line',
        },
      ],
    });
  });
  it('invoice read denial keeps data and commands hidden after a locale switch', () => {
    state.permissions = state.permissions.filter(
      (permission) => !permission.startsWith('payable.invoice.'),
    );
    render(
      <>
        <LanguageSwitch />
        <PurchasingDetail kind="invoices" id="invoice-1" />
      </>,
      { wrapper: Wrapper },
    );
    english();
    expect(screen.queryByRole('heading', { name: 'Matching facts' })).not.toBeInTheDocument();
    expect(screen.queryByText('SERVER_MATCH_RESULT')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Save draft|Post.*invoice|Post.*payable/i }),
    ).not.toBeInTheDocument();
    expect(state.read).not.toHaveBeenCalled();
    expect(state.command).not.toHaveBeenCalled();
  });
  it('invoice scope error removes cached metadata and uses English wrapper guidance without resending commands', async () => {
    render(<PurchasingDetail kind="invoices" id="invoice-1" />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Rincian pencocokan' });
    english();
    state.read.mockRejectedValueOnce(
      new ApiError('SCOPE_FORBIDDEN', 'synthetic scope error', 'synthetic-reference', 403),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload latest version' }));
    await screen.findByText(
      /The company or warehouse context is outside your authority.*Reference: synthetic-reference/,
    );
    expect(screen.queryByRole('heading', { name: 'Matching facts' })).not.toBeInTheDocument();
    expect(screen.queryByText('123.4500')).not.toBeInTheDocument();
    expect(state.command).not.toHaveBeenCalled();
  });
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  cleanup();
  client.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PRD-ADM-008 / BR-14 / AC-GEN-035: PO, GR and policy presentation only', () => {
  it('PO invoice history heading follows locale while its document ID and amount remain unchanged', async () => {
    current = {
      ...po,
      invoice_history: [
        {
          id: 'invoice-history-1',
          version_no: 1,
          supplier_invoice_no: 'SYNTHETIC-INVOICE',
          original_amount: '12.34',
        },
      ],
    };
    render(<PurchasingDetail kind="orders" id={po.id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: 'Progress invoice' });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const count = state.read.mock.calls.length;
    english();
    expect(screen.getByRole('heading', { name: 'Invoice progress' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'SYNTHETIC-INVOICE' })).toHaveAttribute(
      'href',
      '/purchasing/invoices/invoice-history-1',
    );
    expect(screen.getByText(/12\.34/)).toBeInTheDocument();
    expect(state.read).toHaveBeenCalledTimes(count);
    expect(state.command).not.toHaveBeenCalled();
  });
  it('PO filter keeps canonical status/search and does not refetch on language change', async () => {
    render(<PurchasingList kind="orders" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: 'SYNTHETIC-PO' });
    fireEvent.change(screen.getByLabelText('Cari'), { target: { value: 'SYNTHETIC' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'PARTIAL_RECEIVED' } });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const calls = state.read.mock.calls.length;
    english();
    expect(screen.getByLabelText('Search')).toHaveValue('SYNTHETIC');
    expect(screen.getByRole('option', { name: 'Partially received' })).toHaveValue(
      'PARTIAL_RECEIVED',
    );
    expect(screen.getByLabelText('Status')).toHaveValue('PARTIAL_RECEIVED');
    expect(state.read).toHaveBeenCalledTimes(calls);
    expect(state.read.mock.calls.at(-1)?.[1]).toContain('status=PARTIAL_RECEIVED');
  });
  it('PO editor retains entered exact decimals, IDs and term when language changes mid-edit', async () => {
    const submit = vi.fn();
    render(
      <>
        <LanguageSwitch />
        <PurchasingEditor
          kind="orders"
          context={context}
          initial={po}
          pending={false}
          onSubmit={submit}
          onCancel={vi.fn()}
        />
      </>,
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    fireEvent.change(screen.getByLabelText('Catatan'), { target: { value: 'keep my edit' } });
    fireEvent.change(screen.getByLabelText('Kuantitas'), { target: { value: '2.1250' } });
    english();
    expect(screen.getByLabelText('Notes')).toHaveValue('keep my edit');
    expect(screen.getByLabelText('Quantity')).toHaveValue('2.1250');
    expect(screen.getByLabelText('Payment term (days)')).toHaveValue(12);
    expect(screen.getByLabelText('Purchase unit')).toHaveValue('unit-1');
    fireEvent.submit(screen.getByRole('form', { name: 'Purchasing form' }));
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        supplier_id: 'supplier-1',
        warehouse_id: 'warehouse-1',
        payment_term_days: 12,
        notes: 'keep my edit',
        lines: [
          expect.objectContaining({
            sku_id: 'sku-1',
            sku_unit_id: 'unit-1',
            qty: '2.1250',
            unit_price: '123.45',
          }),
        ],
      }),
    );
  });
  it('GR editor translates condition without changing frozen PO lineage, base strings or values', async () => {
    const submit = vi.fn();
    const receipt: PurchasingRow = {
      ...po,
      purchase_order_id: po.id,
      received_at: '2026-10-01T09:30',
      supplier_document_no: 'DOC-1',
      lines: [
        {
          ...po.lines![0]!,
          purchase_order_item_id: 'po-line-1',
          received_qty: '1.2500',
          accepted_qty_base: '2.5000',
          rejected_qty_base: '0.0000',
          unit_cost: '12.50',
        },
      ],
    };
    render(
      <>
        <LanguageSwitch />
        <PurchasingEditor
          kind="receipts"
          context={context}
          initial={receipt}
          pending={false}
          onSubmit={submit}
          onCancel={vi.fn()}
        />
      </>,
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    english();
    expect(
      screen.getByLabelText('Source PO (blank only for authorized non-PO receipts)'),
    ).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Source PO line')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Purchase unit')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Condition'), { target: { value: 'DAMAGED' } });
    expect(screen.getByRole('option', { name: 'Damaged / quarantine' })).toHaveValue('DAMAGED');
    fireEvent.change(screen.getByLabelText('Destination stock location'), {
      target: { value: 'location-1' },
    });
    indonesian();
    expect(screen.getByLabelText('Kondisi')).toHaveValue('DAMAGED');
    fireEvent.submit(screen.getByRole('form', { name: 'Form Purchasing' }));
    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        purchase_order_id: po.id,
        lines: [
          expect.objectContaining({
            purchase_order_item_id: 'po-line-1',
            sku_id: 'sku-1',
            sku_unit_id: 'unit-1',
            accepted_qty_base: '2.5000',
            condition: 'DAMAGED',
            stock_location_id: 'location-1',
          }),
        ],
      }),
    );
  });
  it.each(['EXPIRED', 'CANCELLED'])(
    'approval %s remains inactive and does not expose sending/receiving',
    async (status) => {
      current = { ...po, status: 'REQUESTED', approval_status: status };
      render(<PurchasingDetail kind="orders" id={po.id} />, { wrapper: Wrapper });
      await screen.findByText(
        status === 'EXPIRED'
          ? /Permintaan persetujuan kedaluwarsa/
          : /Permintaan persetujuan dibatalkan/,
      );
      english();
      expect(
        screen.getByText(
          status === 'EXPIRED' ? /Approval request expired/ : /Approval request cancelled/,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create receipt' })).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Record sent to supplier' }),
      ).not.toBeInTheDocument();
      expect(state.command).not.toHaveBeenCalled();
    },
  );
  it('uncertain mark-sent keeps reference, version and idempotency key across locale and explicit retry', async () => {
    current = { ...po, status: 'APPROVED' };
    state.command.mockRejectedValue(new Error('synthetic uncertain result'));
    render(<PurchasingDetail kind="orders" id={po.id} />, { wrapper: Wrapper });
    await screen.findByLabelText('Referensi pengiriman');
    fireEvent.change(screen.getByLabelText('Referensi pengiriman'), {
      target: { value: 'synthetic-reference' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Catat dikirim ke pemasok' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Catat dikirim ke pemasok' })).toBeEnabled(),
    );
    english();
    expect(screen.getByLabelText('Sending reference')).toHaveValue('synthetic-reference');
    fireEvent.click(screen.getByRole('button', { name: 'Record sent to supplier' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
    expect(state.command.mock.calls[1]).toEqual(state.command.mock.calls[0]);
    expect(state.command.mock.calls[0]?.slice(1, 3)).toEqual([
      '/api/v1/purchase-orders/po-1/mark-sent',
      { expected_version: 7, reference: 'synthetic-reference', note: null },
    ]);
  });
  it('partial reversal preserves entered reason, source line and exact quantity after language change', async () => {
    current = {
      ...po,
      status: 'POSTED',
      lines: [
        { id: 'gr-line-1', version_no: 1, sku_id: 'sku-1', remaining_reversible_qty: '2.5000' },
      ],
    };
    render(<PurchasingDetail kind="receipts" id="gr-1" />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: /Synthetic reason/ });
    fireEvent.change(screen.getByLabelText('Alasan wajib'), {
      target: { value: 'synthetic reason detail' },
    });
    fireEvent.change(screen.getByLabelText('Kode alasan Purchasing'), {
      target: { value: 'reason-1' },
    });
    fireEvent.change(screen.getByLabelText(/Qty dasar dibalik/), { target: { value: '0.1250' } });
    english();
    expect(screen.getByLabelText(/Base quantity to reverse/)).toHaveValue('0.1250');
    expect(screen.getByRole('option', { name: /verified attachment required/ })).toHaveValue(
      'reason-1',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Request reversal' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
    expect(state.command.mock.calls[0]?.slice(1, 3)).toEqual([
      '/api/v1/goods-receipts/gr-1/reverse',
      {
        expected_version: 7,
        reason: 'synthetic reason detail',
        reason_code_id: 'reason-1',
        lines: [{ goods_receipt_item_id: 'gr-line-1', quantity_base: '0.1250' }],
      },
    ]);
  });
  it('policy create requires explicit booleans and preserves them plus ISO time across locale', async () => {
    state.lookup.mockImplementation((path) =>
      Promise.resolve({
        data: path.includes('/products?')
          ? [{ id: 'product-1', name: 'Synthetic product' }]
          : [{ id: 'sku-1', sku: 'SYNTHETIC-SKU' }],
        meta: { request_id: 'fixture', server_time: '2026-10-01T00:00:00Z' },
      }),
    );
    render(<PolicyPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'Synthetic product' });
    fireEvent.change(screen.getByLabelText('Produk'), { target: { value: 'product-1' } });
    await screen.findByRole('option', { name: 'SYNTHETIC-SKU' });
    fireEvent.change(screen.getByLabelText('SKU'), { target: { value: 'sku-1' } });
    await screen.findByRole('form', { name: 'Aturan SKU' });
    expect(screen.getByLabelText('Batch wajib')).toHaveValue('');
    expect(screen.getByLabelText('Kedaluwarsa wajib')).toHaveValue('');
    fireEvent.submit(screen.getByRole('form', { name: 'Aturan SKU' }));
    expect(state.command).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Batch wajib'), { target: { value: 'false' } });
    fireEvent.change(screen.getByLabelText('Kedaluwarsa wajib'), { target: { value: 'true' } });
    fireEvent.change(screen.getByLabelText('Berlaku mulai (ISO 8601 dengan zona waktu)'), {
      target: { value: '2026-11-01T00:00:00+07:00' },
    });
    english();
    expect(screen.getByLabelText('Batch required')).toHaveValue('false');
    expect(screen.getByLabelText('Expiry required')).toHaveValue('true');
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
    expect(state.command.mock.calls[0]?.[2]).toEqual({
      batch_required: false,
      expiry_required: true,
      effective_from: '2026-11-01T00:00:00+07:00',
      effective_to: null,
    });
  });
  it('editing an existing policy retains its ID, OCC version and effective interval across locale', async () => {
    state.lookup.mockImplementation((path) =>
      Promise.resolve({
        data: path.includes('/products?')
          ? [{ id: 'product-1', name: 'Synthetic product' }]
          : [{ id: 'sku-1', sku: 'SYNTHETIC-SKU' }],
        meta: { request_id: 'fixture', server_time: '2026-10-01T00:00:00Z' },
      }),
    );
    state.read.mockResolvedValue({
      items: [
        {
          id: 'policy-1',
          version_no: 4,
          active: true,
          currently_effective: false,
          batch_required: true,
          expiry_required: false,
          effective_from: '2026-11-01T00:00:00+07:00',
          effective_to: null,
        },
      ],
    });
    render(<PolicyPage />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'Synthetic product' });
    fireEvent.change(screen.getByLabelText('Produk'), { target: { value: 'product-1' } });
    await screen.findByRole('option', { name: 'SYNTHETIC-SKU' });
    fireEvent.change(screen.getByLabelText('SKU'), { target: { value: 'sku-1' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Ubah aturan' }));
    fireEvent.change(screen.getByLabelText('Berlaku sampai (kosong tanpa akhir)'), {
      target: { value: '2026-12-01T00:00:00+07:00' },
    });
    english();
    expect(screen.getByLabelText('Batch required')).toHaveValue('true');
    expect(screen.getByLabelText('Expiry required')).toHaveValue('false');
    expect(screen.getByLabelText('Effective until (blank for no end)')).toHaveValue(
      '2026-12-01T00:00:00+07:00',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
    expect(state.command.mock.calls[0]?.slice(1, 3)).toEqual([
      '/api/v1/master/skus/sku-1/receipt-policies/policy-1',
      {
        batch_required: true,
        expiry_required: false,
        effective_from: '2026-11-01T00:00:00+07:00',
        effective_to: '2026-12-01T00:00:00+07:00',
        expected_version: 4,
      },
    ]);
    expect(state.command.mock.calls[0]?.slice(4)).toEqual([4, 'PATCH']);
  });
  it('lookup selection, pending search input and cursor survive locale without another request', async () => {
    state.lookup.mockImplementation((path) =>
      Promise.resolve({
        data: [{ id: 'product-1', name: 'Synthetic product' }],
        meta: {
          request_id: 'fixture',
          server_time: '2026-10-01T00:00:00Z',
          next_cursor: path.includes('cursor=') ? null : 'cursor-1',
        },
      }),
    );
    render(<LookupHarness />, { wrapper: Wrapper });
    await screen.findByRole('option', { name: 'Synthetic product' });
    fireEvent.change(screen.getByLabelText('Produk'), { target: { value: 'product-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pilihan produk berikutnya' }));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    fireEvent.change(screen.getByLabelText('Cari produk'), {
      target: { value: 'unsubmitted input' },
    });
    const calls = state.lookup.mock.calls.length;
    english();
    expect(screen.getByLabelText('Product')).toHaveValue('product-1');
    expect(screen.getByLabelText('Search product')).toHaveValue('unsubmitted input');
    expect(screen.getByRole('button', { name: 'Previous product options' })).toBeEnabled();
    expect(state.lookup).toHaveBeenCalledTimes(calls);
    expect(state.lookup.mock.calls.at(-1)?.[0]).toContain('cursor=cursor-1');
  });
  it('English master permission notice does not grant or request missing master reads', () => {
    state.permissions = [];
    render(
      <>
        <LanguageSwitch />
        <SkuUnitSelector context={context} value={{}} onChange={vi.fn()} />
      </>,
      { wrapper: Wrapper },
    );
    english();
    expect(
      screen.getByText('Selecting a SKU/unit requires the corresponding master read permissions.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find barcode' })).toBeDisabled();
    expect(
      within(screen.getByRole('group', { name: 'product option pages' })).getByRole('button', {
        name: 'Next product options',
      }),
    ).toBeDisabled();
    expect(state.lookup).not.toHaveBeenCalled();
    expect(state.read).not.toHaveBeenCalled();
  });
});
