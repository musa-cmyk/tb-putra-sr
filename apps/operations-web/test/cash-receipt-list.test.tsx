// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { CashReceiptList } from '../app/payments/receipts/cash-receipt-list';
import ListPage from '../app/payments/receipts/page';
import {
  receiptFilters,
  listCashReceipts,
  emptyFilters,
} from '../app/payments/receipts/cash-receipt-list-api';
import { receiptListMessages } from '../app/payments/receipts/cash-receipt-list-i18n';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const ids = vi.hoisted(() => ({
  company: 'd8000000-0000-4000-8000-000000000001',
  user: 'd8000000-0000-4000-8000-000000000002',
  session: 'd8000000-0000-4000-8000-000000000003',
  branch: 'd8000000-0000-4000-8000-000000000004',
  counter: 'd8000000-0000-4000-8000-000000000005',
  receipt: 'd8000000-0000-4000-8000-000000000006',
  other: 'd8000000-0000-4000-8000-000000000007',
}));
function profile() {
  return {
    user: { id: ids.user },
    permissions: ['payment.receipt.read', 'payment.receipt.create'],
    effective_scopes: [
      { scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' as 'ALLOW' | 'DENY' },
    ],
    session: {
      id: ids.session,
      version_no: 1,
      context: {
        company_id: ids.company,
        branch_id: ids.branch,
        counter_id: ids.counter,
        warehouse_id: null,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-list-only',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
const t = receiptListMessages['id-ID'],
  en = receiptListMessages['en-US'];
const row = (document_no = 'PAY-01') => ({
  id: ids.receipt,
  branch_id: ids.branch,
  counter_id: ids.counter,
  customer_id: ids.other,
  document_no,
  invoice_document_no: 'INV-01',
  method_code: 'CASH',
  method_name: 'Tunai',
  received_at: '2026-11-06T00:00:00.123456Z',
  status: 'DRAFT',
  version_no: 1,
  total_amount: '9007199254740993.00',
  payment_kind: 'CASH',
});
function ok(
  items: unknown[] = [row()],
  next: string | null = null,
  extra: Record<string, unknown> = {},
) {
  return new Response(
    JSON.stringify({
      data: items,
      meta: {
        request_id: ids.other,
        server_time: '2026-11-06T00:00:00Z',
        next_cursor: next,
        data_as_of: '2026-11-06T00:00:00Z',
        coverage: 'INVOICE_RECEIPT_SLICE',
        consistency: 'LIVE_KEYSET_READ',
        ...extra,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
const clients: QueryClient[] = [];
function mount(enabled = true, page = false) {
  const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(q);
  const tree = () => (
    <QueryClientProvider client={q}>
      <LocaleProvider>
        <LanguageSwitch />
        {page ? <ListPage /> : <CashReceiptList enabled={enabled} />}
      </LocaleProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, redraw: () => view.rerender(tree()) };
}
beforeEach(() => {
  localStorage.clear();
  session.profile = profile();
  session.status = 'authenticated';
  bindAuthenticatedApiSession(session);
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((c) => c.clear());
  vi.restoreAllMocks();
});
function apply() {
  fireEvent.submit(screen.getByRole('form', { name: t.filter }));
}
describe('PAY-01 list UI — mocked HTTP only', () => {
  // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
  it('real route is enabled; the bare list still defaults off', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => undefined));
    mount(true, true);
    expect(screen.queryByText(t.inactive)).not.toBeInTheDocument();
  });
  it('shows exact decimal, current links and bounded query', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    mount();
    await screen.findByText('PAY-01');
    expect(screen.getByText('Rp 9.007.199.254.740.993')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'PAY-01' })).toHaveAttribute(
      'href',
      '/payments/receipts/' + ids.receipt,
    );
    expect(String(fetch.mock.calls[0]![0])).toContain('page_size=25');
    expect(screen.getByRole('link', { name: t.new })).toBeInTheDocument();
  });
  it('next/previous preserve applied filters; apply new filter resets cursor', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('cursor=page2') ? ok([row('PAY-02')]) : ok([row()], 'page2'),
      );
    mount();
    await screen.findByText('PAY-01');
    fireEvent.change(screen.getByLabelText(t.invoice_document_no), { target: { value: 'INV-01' } });
    apply();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await screen.findByText('PAY-01');
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('PAY-02');
    expect(String(fetch.mock.calls.at(-1)![0])).toContain('invoice_document_no=INV-01');
    fireEvent.click(screen.getByRole('button', { name: t.previous }));
    await screen.findByText('PAY-01');
    expect(String(fetch.mock.calls.at(-1)![0])).not.toContain('cursor=');
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('PAY-02');
    fireEvent.change(screen.getByLabelText(t.method_code), { target: { value: 'CASH' } });
    apply();
    await screen.findByText('PAY-01');
    expect(String(fetch.mock.calls.at(-1)![0])).not.toContain('cursor=');
  });
  it('late old-filter response never replaces latest results', async () => {
    let resolve: (r: Response) => void = () => {};
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue(ok([row('CURRENT')]));
    mount();
    fireEvent.change(screen.getByLabelText(t.document_no), { target: { value: 'CURRENT' } });
    apply();
    await screen.findByText('CURRENT');
    await act(async () => resolve(ok([row('STALE')])));
    expect(screen.queryByText('STALE')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('language changes preserve typed filters, results and do not refetch', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    mount();
    await screen.findByText('PAY-01');
    fireEvent.change(screen.getByLabelText(t.document_no), { target: { value: 'typed' } });
    fireEvent.change(screen.getByLabelText('Bahasa'), { target: { value: 'en-US' } });
    expect(screen.getByLabelText(en.document_no)).toHaveValue('typed');
    expect(screen.getByText('PAY-01')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('error retry keeps filters and does not render raw server messages', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'STATE_CONFLICT', message: 'private SQL token secret' },
            meta: { request_id: ids.other },
          }),
          { status: 409 },
        ),
      )
      .mockResolvedValue(ok([row('RECOVERED')]));
    mount();
    await screen.findByText('PAY-01');
    fireEvent.change(screen.getByLabelText(t.document_no), { target: { value: 'RECOVERED' } });
    apply();
    await screen.findByText(new RegExp(t.error));
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText('RECOVERED');
    expect(String(fetch.mock.calls.at(-1)![0])).toContain('document_no=RECOVERED');
  });
  it('permission revoke hides rows and ignores old in-flight responses', async () => {
    let resolve: (r: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    const v = mount();
    session.profile = { ...profile(), permissions: [] };
    v.redraw();
    await act(async () => resolve(ok([row('PRIVATE')])));
    expect(screen.queryByText('PRIVATE')).not.toBeInTheDocument();
    expect(screen.getByText(t.forbidden)).toBeInTheDocument();
  });
  it('wrong-scope response fails closed instead of displaying rows', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    session.profile.effective_scopes.push({
      scope_type: 'BRANCH',
      scope_id: ids.branch,
      effect: 'DENY',
    });
    mount();
    await screen.findByText(new RegExp(t.error));
    expect(screen.queryByText('PAY-01')).not.toBeInTheDocument();
  });
  it('renders genuine empty slice without claiming global completeness', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([]));
    mount();
    await screen.findByText(t.empty);
    expect(screen.getByLabelText(t.coverage)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.next })).toBeDisabled();
  });
  it('invalid filter blocks request; UTC interval is exact and exclusive', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    mount();
    await screen.findByText('PAY-01');
    fireEvent.change(screen.getByLabelText(t.received_from), {
      target: { value: '2026-11-07T00:00' },
    });
    fireEvent.change(screen.getByLabelText(t.received_to), {
      target: { value: '2026-11-06T00:00' },
    });
    apply();
    expect(screen.getByText(t.invalid)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(receiptFilters({ ...emptyFilters, received_from: '2026-02-30T12:00' })).toBeNull();
    expect(receiptFilters({ ...emptyFilters, received_from: '2026-11-06T12:00' })).toEqual({
      received_from: '2026-11-06T12:00:00.000Z',
    });
  });
  it('rejects missing coverage/meta, duplicate IDs and arbitrary raw properties', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([], null, { coverage: undefined }))
      .mockResolvedValueOnce(ok([row(), row()]))
      .mockResolvedValueOnce(ok([{ ...row(), private_proof: 'never shown' }]));
    for (let i = 0; i < 3; i++)
      await expect(
        listCashReceipts({ accessToken: session.accessToken, companyId: ids.company }, {}, null),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
