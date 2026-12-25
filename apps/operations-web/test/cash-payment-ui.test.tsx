// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CashPaymentCreate,
  CashPaymentDetail,
} from '../app/payments/receipts/cash-payment-workspace';
import CreatePage from '../app/payments/receipts/new/page';
import { tenderInput, validateDetail } from '../app/payments/receipts/cash-payment-api';
import { cashPaymentMessages } from '../app/payments/receipts/cash-payment-i18n';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const ids = vi.hoisted(() => ({
  company: 'd6000000-0000-4000-8000-000000000001',
  user: 'd6000000-0000-4000-8000-000000000002',
  branch: 'd6000000-0000-4000-8000-000000000003',
  counter: 'd6000000-0000-4000-8000-000000000004',
  receipt: 'd6000000-0000-4000-8000-000000000005',
  other: 'd6000000-0000-4000-8000-000000000006',
}));
function profile() {
  return {
    user: { id: ids.user },
    permissions: ['payment.receipt.create', 'payment.receipt.read', 'payment.receipt.post'],
    effective_scopes: [{ scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' }],
    session: {
      id: ids.other,
      version_no: 1,
      context: {
        company_id: ids.company,
        branch_id: ids.branch as string | null,
        counter_id: ids.counter as string | null,
        warehouse_id: null,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-payment-only',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useParams: () => ({ receiptId: ids.receipt }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const t = cashPaymentMessages['id-ID'],
  en = cashPaymentMessages['en-US'];
function detail(posted = false) {
  return {
    id: ids.receipt,
    branch_id: ids.branch,
    counter_id: ids.counter,
    customer_id: ids.other,
    document_no: 'PAY-01',
    status: posted ? 'POSTED' : 'DRAFT',
    version_no: posted ? 5 : 2,
    total_amount: '80.00',
    invoice: { id: ids.other, document_no: 'INV-01', version_no: 3 },
    method: { id: ids.other, code: 'CASH', name: 'Tunai', type: 'CASH' },
    draft_post_intent: {
      expected_version: 2,
      cash_tenders: [
        { payment_line_id: ids.other, tendered_amount: '100.00', change_amount: '20.00' },
      ],
      allocations: [{ payment_line_id: ids.other, sales_invoice_id: ids.other, amount: '80.00' }],
    },
    reference_no: null,
    verification_status: 'CASH_DIRECT_POST_SLICE',
    allocations: posted
      ? [{ sales_invoice_id: ids.other, payment_line_id: ids.other, amount: '80.00' }]
      : [],
    posting: posted ? { id: ids.other, tendered_amount: '100.00', change_amount: '20.00' } : null,
    permitted_actions: posted ? [] : ['post'],
    coverage: 'CASH_INVOICE_DRAFT_SLICE',
  };
}
function creation() {
  return { ...detail(), permitted_actions: [] };
}
function ok(data: unknown, status = 200) {
  return new Response(
    JSON.stringify({ data, meta: { request_id: ids.other, server_time: '2026-11-06T00:00:00Z' } }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function rejected(status: number) {
  return new Response(
    JSON.stringify({
      error: {
        code: status === 409 ? 'STATE_CONFLICT' : 'DEPENDENCY_UNAVAILABLE',
        message: 'private-SQL credential token=hidden',
        field_errors: [],
      },
      meta: { request_id: ids.other },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
const clients: QueryClient[] = [];
function mount(mode: 'create' | 'detail' = 'create', enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const tree = () => (
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <LanguageSwitch />
        {mode === 'create' ? (
          <CashPaymentCreate enabled={enabled} />
        ) : (
          <CashPaymentDetail id={ids.receipt} enabled={enabled} />
        )}
      </LocaleProvider>
    </QueryClientProvider>
  );
  const v = render(tree());
  return { ...v, redraw: () => v.rerender(tree()) };
}
function sendCreate() {
  for (const [field, value] of [
    ['invoice', 'INV-01'],
    ['method', 'CASH'],
    ['amount', '80'],
    ['tender', '100'],
  ] as const)
    fireEvent.change(screen.getByLabelText(t[field]), { target: { value } });
  fireEvent.submit(screen.getByRole('form', { name: t.form }));
}
function command(fetch: ReturnType<typeof vi.spyOn>, index: number) {
  const [url, o] = fetch.mock.calls[index]! as [string, RequestInit];
  return { url, body: String(o.body), headers: new Headers(o.headers) };
}
let binding: ReturnType<typeof bindAuthenticatedApiSession>;
beforeEach(() => {
  localStorage.clear();
  session.status = 'authenticated';
  session.accessToken = 'synthetic-payment-only';
  session.profile = profile();
  binding = bindAuthenticatedApiSession(session);
});
afterEach(() => {
  cleanup();
  for (const c of clients.splice(0)) c.clear();
  binding.dispose();
  vi.restoreAllMocks();
});
describe('PAY-01 cash draft UI — mock transport only', () => {
  it.each([
    ['80', '100', '20.00'],
    ['9007199254740993,01', '9007199254740993,02', '0.01'],
  ])('exact cash change for %s / %s', (a, t, c) =>
    expect(tenderInput(a, t)?.change_amount).toBe(c),
  );
  it.each([
    ['0', '1'],
    ['80', '79'],
    ['1e3', '1000'],
    ['1.001', '10'],
  ])('rejects invalid amount/tender %s / %s', (a, t) => expect(tenderInput(a, t)).toBeNull());
  it('rejects modified target, forged posting or unknown settlement data in responses', () => {
    expect(validateDetail(detail())).not.toBeNull();
    expect(validateDetail({ ...detail(), total_amount: '79.00' })).toBeNull();
    expect(
      validateDetail({
        ...detail(),
        posting: { id: ids.other, tendered_amount: '100.00', change_amount: '20.00' },
      }),
    ).toBeNull();
    expect(
      validateDetail({ ...detail(), method: { ...detail().method, type: 'BANK_TRANSFER' } }),
    ).toBeNull();
  });
  it('page and default components send no network, including a programmatic submit', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    const v = render(
      <LocaleProvider>
        <CreatePage />
      </LocaleProvider>,
    );
    fireEvent.submit(screen.getByRole('form', { name: t.form }));
    expect(fetch).not.toHaveBeenCalled();
    v.unmount();
    mount('detail', false);
    fireEvent.click(screen.getByRole('button', { name: t.refresh }));
    expect(fetch).not.toHaveBeenCalled();
  });
  it('creates only a draft using a configured human invoice/method code and scoped headers', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok(creation(), 201));
    mount();
    sendCreate();
    await screen.findByText(t.saved);
    const c = command(fetch, 0);
    expect(JSON.parse(c.body)).toEqual({
      invoice_document_no: 'INV-01',
      payment_method_code: 'CASH',
      amount: '80.00',
      tendered_amount: '100.00',
      change_amount: '20.00',
      reference_no: null,
    });
    expect(c.headers.get('x-company-id')).toBe(ids.company);
    expect(c.headers.get('idempotency-key')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: t.open })).toHaveAttribute(
      'href',
      `/payments/receipts/${ids.receipt}`,
    );
  });
  it('uncertain create retry retains exact key/body and prevents amount editing', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(rejected(503))
      .mockResolvedValueOnce(ok(creation(), 201));
    mount();
    sendCreate();
    await screen.findByText(new RegExp(t.unknown));
    expect(screen.getByLabelText(t.amount)).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t.amount), { target: { value: '99' } });
    fireEvent.submit(screen.getByRole('form', { name: t.form }));
    await screen.findByText(t.saved);
    expect(command(fetch, 1).body).toBe(command(fetch, 0).body);
    expect(command(fetch, 1).headers.get('idempotency-key')).toBe(
      command(fetch, 0).headers.get('idempotency-key'),
    );
  });
  it('double create submission uses one in-flight command', async () => {
    let resolve!: (r: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    mount();
    sendCreate();
    fireEvent.submit(screen.getByRole('form', { name: t.form }));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => resolve(ok(creation(), 201)));
    await screen.findByText(t.saved);
  });
  it('locale switch preserves fields without a mutation', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    mount();
    fireEvent.change(screen.getByLabelText(t.invoice), { target: { value: 'INV-01' } });
    fireEvent.change(screen.getByLabelText(t.amount), { target: { value: '80,5' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Bahasa' }), {
      target: { value: 'en-US' },
    });
    expect(screen.getByLabelText(en.invoice)).toHaveValue('INV-01');
    expect(screen.getByLabelText(en.amount)).toHaveValue('80,5');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('context drift hides old input and a late creation response cannot become visible success', async () => {
    let resolve!: (r: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    const v = mount();
    sendCreate();
    session.profile.session.context.counter_id = ids.other;
    v.redraw();
    await act(async () => resolve(ok(creation(), 201)));
    expect(screen.queryByText(t.saved)).not.toBeInTheDocument();
    expect(screen.getByText(t.held)).toBeInTheDocument();
    expect(screen.getByLabelText(t.invoice)).toHaveValue('');
  });
  it('permission loss disables creation without exposing inputs', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    session.profile.permissions = [];
    mount();
    fireEvent.submit(screen.getByRole('form', { name: t.form }));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText(t.amount)).toBeDisabled();
  });
  it('detail requires explicit confirmation and posts only the captured server intent', async () => {
    let posted = false;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, o) => {
      if (o?.method === 'POST') {
        posted = true;
        return ok({
          id: ids.receipt,
          branch_id: ids.branch,
          customer_id: ids.other,
          posting_id: ids.other,
          status: 'POSTED',
          version_no: 5,
          total_amount: '80.00',
          unallocated_amount: '0.00',
        });
      }
      return ok(detail(posted));
    });
    mount('detail');
    await screen.findByText('PAY-01');
    fireEvent.submit(screen.getByRole('form', { name: t.post }));
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('checkbox', { name: t.check }));
    fireEvent.submit(screen.getByRole('form', { name: t.post }));
    await screen.findByText(t.posted);
    const call = fetch.mock.calls.find(([, o]) => o?.method === 'POST')!;
    expect(JSON.parse(String(call[1]?.body))).toEqual(detail().draft_post_intent);
  });
  it('uncertain post retry cannot replace the captured version, payload or key', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok(detail()))
      .mockResolvedValueOnce(rejected(503))
      .mockResolvedValueOnce(rejected(503));
    mount('detail');
    await screen.findByText('PAY-01');
    fireEvent.click(screen.getByRole('checkbox', { name: t.check }));
    fireEvent.submit(screen.getByRole('form', { name: t.post }));
    await screen.findByText(new RegExp(t.unknown));
    fireEvent.submit(screen.getByRole('form', { name: t.post }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(command(fetch, 1).body).toBe(command(fetch, 2).body);
    expect(command(fetch, 1).headers.get('idempotency-key')).toBe(
      command(fetch, 2).headers.get('idempotency-key'),
    );
  });
  it('language change during detail read does not issue another fetch or lose confirmation', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok(detail()));
    mount('detail');
    await screen.findByText('PAY-01');
    fireEvent.click(screen.getByRole('checkbox', { name: t.check }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Bahasa' }), {
      target: { value: 'en-US' },
    });
    expect(screen.getByRole('checkbox', { name: en.check })).toBeChecked();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('create-only permission does not expose a read action or assume posting authority', async () => {
    session.profile.permissions = ['payment.receipt.create'];
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok(creation(), 201));
    mount();
    sendCreate();
    await screen.findByText(t.saved);
    expect(screen.queryByRole('link', { name: t.open })).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('read permission cannot post using stale action hints in a response', async () => {
    session.profile.permissions = ['payment.receipt.read'];
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok(detail()));
    mount('detail');
    await screen.findByText('PAY-01');
    expect(screen.getByRole('checkbox', { name: t.check })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: t.post }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('server/private raw errors are never rendered', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(rejected(422));
    mount();
    sendCreate();
    await screen.findByText(new RegExp(t.error));
    expect(document.body).not.toHaveTextContent('private-SQL');
    expect(document.body).not.toHaveTextContent('token=hidden');
  });
  it('read 403 exposes no stale receipt content or posting action', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(rejected(403));
    mount('detail');
    await screen.findByRole('alert');
    expect(screen.queryByText('PAY-01')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
