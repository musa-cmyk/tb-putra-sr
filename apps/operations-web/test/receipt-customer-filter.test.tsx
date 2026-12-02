// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { CashReceiptList } from '../app/payments/receipts/cash-receipt-list';
import { receiptListMessages } from '../app/payments/receipts/cash-receipt-list-i18n';
import {
  listReceiptCustomers,
  customerLookupScope,
} from '../app/payments/receipts/receipt-customer-api';
import {
  emptyFilters,
  receiptFilters,
  listCashReceipts,
} from '../app/payments/receipts/cash-receipt-list-api';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const ids = vi.hoisted(() => ({
  company: 'd9000000-0000-4000-8000-000000000001',
  user: 'd9000000-0000-4000-8000-000000000002',
  session: 'd9000000-0000-4000-8000-000000000003',
  branch: 'd9000000-0000-4000-8000-000000000004',
  counter: 'd9000000-0000-4000-8000-000000000005',
  customer: 'd9000000-0000-4000-8000-000000000006',
  other: 'd9000000-0000-4000-8000-000000000007',
}));
function profile() {
  return {
    user: { id: ids.user },
    permissions: ['payment.receipt.read', 'payment.receipt.create', 'master.customer.read'],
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
        warehouse_id: null as string | null,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-customer-filter-only',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
const t = receiptListMessages['id-ID'],
  en = receiptListMessages['en-US'];
function customer(n = 1, active = true) {
  return {
    id: n === 1 ? ids.customer : ids.other,
    company_id: ids.company,
    customer_no: 'CUS-' + n,
    name: n === 1 ? 'Toko Satu' : 'Toko Dua',
    active,
    version_no: 2,
    phone: 'private-contact',
    tax_number: 'MASKED',
    identity_number: 'MASKED',
  };
}
function receipt(name = 'PAY-01', customer_id = ids.customer) {
  return {
    id: ids.other,
    branch_id: ids.branch,
    counter_id: ids.counter,
    customer_id,
    document_no: name,
    invoice_document_no: 'INV-01',
    method_code: 'CASH',
    method_name: 'Tunai',
    received_at: '2026-11-07T00:00:00Z',
    status: 'DRAFT',
    version_no: 1,
    total_amount: '80.00',
    payment_kind: 'CASH',
  };
}
function ok(data: unknown[], next: string | null = null, receipts = false) {
  return new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: ids.other,
        server_time: '2026-11-07T00:00:00Z',
        page_size: 25,
        next_cursor: next,
        ...(receipts
          ? {
              data_as_of: '2026-11-07T00:00:00Z',
              coverage: 'INVOICE_RECEIPT_SLICE',
              consistency: 'LIVE_KEYSET_READ',
            }
          : {}),
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
function failed(status = 503) {
  return new Response(
    JSON.stringify({
      error: {
        code: status === 403 ? 'FORBIDDEN' : 'DEPENDENCY_UNAVAILABLE',
        message: 'private SQL credential=hidden',
      },
      meta: { request_id: ids.other },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
const clients: QueryClient[] = [];
function mount(enabled = true) {
  const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(q);
  const tree = () => (
    <QueryClientProvider client={q}>
      <LocaleProvider>
        <LanguageSwitch />
        <CashReceiptList enabled={enabled} />
      </LocaleProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, redraw: () => view.rerender(tree()), client: q };
}
const urls = (fetch: { mock: { calls: readonly (readonly unknown[])[] } }, part: string) =>
  fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.includes(part));
function findCustomer(value = '') {
  fireEvent.change(screen.getByLabelText(t.customerSearch), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: t.findCustomer }));
}
function choose(id = ids.customer) {
  fireEvent.change(screen.getByLabelText(t.customerSelect), { target: { value: id } });
}
function apply() {
  fireEvent.submit(screen.getByRole('form', { name: t.filter }));
}
beforeEach(() => {
  localStorage.clear();
  session.profile = profile();
  session.status = 'authenticated';
  bindAuthenticatedApiSession(session);
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((q) => q.clear());
  vi.restoreAllMocks();
});
describe('PAY-01 customer filter source — mocked HTTP/jsdom, no real browser or DB', () => {
  it('does not query customers until explicit search and never runs when feature is off', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([], null, true));
    const view = mount(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText(t.customerSearch)).toBeDisabled();
    view.unmount();
    mount();
    await screen.findByText(t.empty);
    expect(urls(fetch, '/customers')).toHaveLength(0);
  });
  it('selects a canonical customer and sends only its selected UUID', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('/customers?') ? ok([customer()]) : ok([], null, true),
      );
    mount();
    findCustomer('CUS-1');
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
    choose();
    apply();
    await waitFor(() =>
      expect(urls(fetch, '/payment-receipts?').at(-1)).toContain('customer_id=' + ids.customer),
    );
    expect(urls(fetch, '/customers?')[0]).toContain('page_size=25&search=CUS-1');
    expect(urls(fetch, '/customers?')[0]).not.toContain('active=true');
    expect(urls(fetch, '/payment-receipts?').at(-1)).not.toContain('Toko');
    expect(screen.queryByText('private-contact')).not.toBeInTheDocument();
  });
  it('customer pagination is explicit/bounded, retains selection beyond page one and resets on new search', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input);
      if (!u.includes('/customers?')) return ok([], null, true);
      return u.includes('cursor=customers2') ? ok([customer(2)]) : ok([customer()], 'customers2');
    });
    mount();
    findCustomer();
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
    choose();
    fireEvent.click(screen.getByRole('button', { name: t.customerNext }));
    await screen.findByRole('option', { name: 'CUS-2 — Toko Dua' });
    expect(screen.getByLabelText(t.customerSelect)).toHaveValue(ids.customer);
    expect(screen.getByRole('option', { name: 'CUS-1 — Toko Satu' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.customerPrevious }));
    await waitFor(() => expect(urls(fetch, '/customers?')).toHaveLength(3));
    findCustomer('new');
    await waitFor(() => expect(urls(fetch, '/customers?').at(-1)).toContain('search=new'));
    expect(urls(fetch, '/customers?').at(-1)).not.toContain('cursor=');
    expect(urls(fetch, '/customers?')).toHaveLength(4);
  });
  it('applying or clearing customer resets receipt cursor while preserving the other filters', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input);
      if (u.includes('/customers?')) return ok([customer()]);
      if (u.includes('cursor=receipts2')) return ok([receipt('PAY-02')], null, true);
      return ok([receipt()], 'receipts2', true);
    });
    mount();
    await screen.findByText('PAY-01');
    fireEvent.change(screen.getByLabelText(t.method_code), { target: { value: 'CASH' } });
    apply();
    await waitFor(() =>
      expect(urls(fetch, '/payment-receipts?').at(-1)).toContain('method_code=CASH'),
    );
    findCustomer();
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('PAY-02');
    choose();
    apply();
    await screen.findByText('PAY-01');
    const last = urls(fetch, '/payment-receipts?').at(-1)!;
    expect(last).toContain('customer_id=' + ids.customer);
    expect(last).toContain('method_code=CASH');
    expect(last).not.toContain('cursor=');
    fireEvent.click(screen.getByRole('button', { name: t.customerClear }));
    apply();
    await waitFor(() =>
      expect(urls(fetch, '/payment-receipts?').at(-1)).not.toContain('customer_id='),
    );
    expect(urls(fetch, '/payment-receipts?').at(-1)).toContain('method_code=CASH');
  });
  it('searches inactive customers for historical receipts without altering their state', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('/customers?') ? ok([customer(1, false)]) : ok([], null, true),
      );
    mount();
    findCustomer();
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu (Nonaktif)' });
    choose();
    apply();
    await waitFor(() =>
      expect(urls(fetch, '/payment-receipts?').at(-1)).toContain('customer_id=' + ids.customer),
    );
    for (const [, options] of fetch.mock.calls) expect(options?.method ?? 'GET').toBe('GET');
  });
  for (const permission of ['master.customer.read', 'payment.receipt.read'])
    it('does not query customers without ' + permission, () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([], null, true));
      session.profile.permissions = session.profile.permissions.filter((p) => p !== permission);
      mount();
      expect(screen.getByLabelText(t.customerSearch)).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: t.findCustomer }));
      expect(urls(fetch, '/customers?')).toHaveLength(0);
    });
  for (const scope of ['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'])
    it('explicit ' + scope + ' DENY disables company lookup', () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([], null, true));
      session.profile.session.context.warehouse_id = ids.other;
      session.profile.effective_scopes.push({
        scope_type: scope,
        scope_id:
          scope === 'COMPANY'
            ? ids.company
            : scope === 'BRANCH'
              ? ids.branch
              : scope === 'COUNTER'
                ? ids.counter
                : ids.other,
        effect: 'DENY',
      });
      mount();
      expect(screen.getByLabelText(t.customerSearch)).toBeDisabled();
      expect(urls(fetch, '/customers?')).toHaveLength(0);
    });
  it('requires company authority and normalizes UUID aliases for explicit DENY', () => {
    const ctx = profile().session.context;
    expect(
      customerLookupScope(ctx, [{ scope_type: 'BRANCH', scope_id: ids.branch, effect: 'ALLOW' }]),
    ).toBe(false);
    expect(
      customerLookupScope(ctx, [
        { scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' },
        {
          scope_type: 'COUNTER',
          scope_id: '{' + ids.counter.replaceAll('-', '').toUpperCase() + '}',
          effect: 'DENY',
        },
      ]),
    ).toBe(false);
  });
  it('bounds manual searches and switches options on the next explicit search', async () => {
    let resolve: (v: Response) => void = () => {};
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input);
      if (!u.includes('/customers?')) return ok([], null, true);
      if (u.includes('search=old'))
        return new Promise<Response>((r) => {
          resolve = r;
        });
      return ok([customer(2)]);
    });
    mount();
    findCustomer('old');
    await waitFor(() => expect(urls(fetch, '/customers?')).toHaveLength(1));
    fireEvent.change(screen.getByLabelText(t.customerSearch), { target: { value: 'new' } }); // explicit search waits for current page, no uncontrolled parallel requests
    expect(screen.getByRole('button', { name: t.findCustomer })).toBeDisabled();
    await act(async () => resolve(ok([customer()])));
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
    fireEvent.click(screen.getByRole('button', { name: t.findCustomer }));
    await screen.findByRole('option', { name: 'CUS-2 — Toko Dua' });
    expect(screen.queryByRole('option', { name: 'CUS-1 — Toko Satu' })).not.toBeInTheDocument();
  });
  it('permission change hides late customer response', async () => {
    let resolve: (v: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/customers?')
        ? new Promise<Response>((r) => {
            resolve = r;
          })
        : ok([], null, true),
    );
    const view = mount();
    findCustomer('old');
    session.profile = { ...profile(), permissions: ['payment.receipt.read'] };
    view.redraw();
    await act(async () => resolve(ok([customer()])));
    expect(screen.queryByRole('option', { name: 'CUS-1 — Toko Satu' })).not.toBeInTheDocument();
    expect(screen.getByLabelText(t.customerSearch)).toHaveValue('');
    expect(screen.getByLabelText(t.customerSearch)).toBeDisabled();
  });
  it('language change preserves search, selection, receipt filters and does not refetch', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('/customers?') ? ok([customer()]) : ok([], null, true),
      );
    mount();
    findCustomer('CUS-1');
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
    choose();
    fireEvent.change(screen.getByLabelText(t.method_code), { target: { value: 'CASH' } });
    const count = fetch.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Bahasa'), { target: { value: 'en-US' } });
    expect(screen.getByLabelText(en.customerSearch)).toHaveValue('CUS-1');
    expect(screen.getByLabelText(en.customerSelect)).toHaveValue(ids.customer);
    expect(screen.getByLabelText(en.method_code)).toHaveValue('CASH');
    expect(fetch).toHaveBeenCalledTimes(count);
  });
  it('lookup failure is visible, has manual retry, and never exposes raw error text', async () => {
    let calls = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (!String(input).includes('/customers?')) return ok([], null, true);
      return calls++ === 0 ? failed() : ok([customer()]);
    });
    mount();
    findCustomer('CUS-1');
    await screen.findByText(new RegExp(t.customerError));
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
    expect(urls(fetch, '/customers?')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: t.customerRetry }));
    await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
    expect(urls(fetch, '/customers?')).toHaveLength(2);
  });
  it('empty search result is not confused with service failure; Enter runs lookup not receipt submission', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('/customers?') ? ok([]) : ok([], null, true),
      );
    mount();
    await screen.findByText(t.empty);
    fireEvent.change(screen.getByLabelText(t.customerSearch), { target: { value: 'none' } });
    fireEvent.keyDown(screen.getByLabelText(t.customerSearch), { key: 'Enter' });
    await screen.findByText(t.customerEmpty);
    expect(urls(fetch, '/payment-receipts?')).toHaveLength(1);
    expect(screen.getByRole('button', { name: t.customerNext })).toBeDisabled();
  });
  it('validates selected ID and does not weaken numeric or timestamp filters', () => {
    expect(receiptFilters({ ...emptyFilters, customer_id: 'raw-name' })).toBeNull();
    expect(
      receiptFilters({
        ...emptyFilters,
        customer_id: ids.customer.toUpperCase(),
        method_code: 'CASH',
      }),
    ).toEqual({ customer_id: ids.customer, method_code: 'CASH' });
  });
  for (const bad of ['cross-company', 'duplicate', 'missing-cursor', 'same-cursor'])
    it('rejects ' + bad + ' customer response', async () => {
      let response: Response;
      if (bad === 'missing-cursor')
        response = new Response(JSON.stringify({ data: [], meta: {} }), { status: 200 });
      else
        response = ok(
          bad === 'cross-company'
            ? [{ ...customer(), company_id: ids.other }]
            : bad === 'duplicate'
              ? [customer(), customer()]
              : [customer()],
          bad === 'same-cursor' ? 'cursor' : null,
        );
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
      await expect(
        listReceiptCustomers(
          { accessToken: session.accessToken, companyId: ids.company },
          '',
          bad === 'same-cursor' ? 'cursor' : null,
        ),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });
  it('projects customer data to safe lookup fields and rejects other-customer receipts', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([customer()]))
      .mockResolvedValueOnce(ok([receipt('WRONG', ids.other)], null, true));
    const data = await listReceiptCustomers(
      { accessToken: session.accessToken, companyId: ids.company },
      '',
      null,
    );
    expect(data.items).toEqual([
      { id: ids.customer, customer_no: 'CUS-1', name: 'Toko Satu', active: true },
    ]);
    await expect(
      listCashReceipts(
        { accessToken: session.accessToken, companyId: ids.company },
        { customer_id: ids.customer },
        null,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  for (const boundary of ['session', 'company'])
    it('boundary ' + boundary + ' change clears selection and late options', async () => {
      let resolve: (v: Response) => void = () => {};
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const u = String(input);
        if (!u.includes('/customers?')) return ok([], null, true);
        if (u.includes('search=late'))
          return new Promise<Response>((r) => {
            resolve = r;
          });
        return ok([customer()]);
      });
      const view = mount();
      findCustomer('first');
      await screen.findByRole('option', { name: 'CUS-1 — Toko Satu' });
      choose();
      expect(screen.getByLabelText(t.customerSelect)).toHaveValue(ids.customer);
      findCustomer('late');
      await waitFor(() => expect(urls(fetch, '/customers?')).toHaveLength(2));
      const next = profile();
      if (boundary === 'session') next.session.id = ids.other;
      else {
        next.session.context.company_id = ids.other;
        next.effective_scopes[0]!.scope_id = ids.other;
      }
      session.profile = next;
      view.redraw();
      await act(async () => resolve(ok([customer()])));
      expect(screen.getByLabelText(t.customerSelect)).toHaveValue('');
      expect(screen.getByLabelText(t.customerSearch)).toHaveValue('');
      expect(screen.queryByRole('option', { name: 'CUS-1 — Toko Satu' })).not.toBeInTheDocument();
    });
});
