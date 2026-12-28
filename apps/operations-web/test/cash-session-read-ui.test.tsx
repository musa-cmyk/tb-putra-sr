// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { cloneElement, isValidElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CashSessionDetail,
  CashSessionList,
} from '../app/cash/sessions/cash-session-read-workspace';
import CashSessionsPage from '../app/cash/sessions/page';
import CashSessionDetailPage from '../app/cash/sessions/[sessionId]/page';
import { cashReadMessages } from '../app/cash/sessions/cash-session-read-i18n';
import {
  cashPagePath,
  emptyCashFilters,
  readCashDetail,
  readCashPage,
} from '../app/cash/sessions/cash-session-read';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const ids = vi.hoisted(() => ({
  user: 'cb000000-0000-4000-8000-000000000001',
  company: 'cb000000-0000-4000-8000-000000000002',
  branch: 'cb000000-0000-4000-8000-000000000003',
  counter: 'cb000000-0000-4000-8000-000000000004',
  session: 'cb000000-0000-4000-8000-000000000005',
  other: 'cb000000-0000-4000-8000-000000000006',
  trace: 'cb000000-0000-4000-8000-000000000007',
}));
function profile() {
  return {
    user: { id: ids.user },
    permissions: ['cash.session.read'],
    effective_scopes: [{ scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' }],
    session: {
      id: ids.other,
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
  accessToken: 'synthetic-cash-reader',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useParams: () => ({ sessionId: ids.session }),
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));

const t = cashReadMessages['id-ID'],
  en = cashReadMessages['en-US'];
const header = (change: Record<string, unknown> = {}) => ({
  id: ids.session,
  branch_id: ids.branch,
  counter_id: ids.counter,
  cashier_id: ids.user,
  document_no: 'CASH-SYNTHETIC-01',
  status: 'OPEN',
  version_no: 1,
  opened_at: '2026-11-05T00:00:00.000000Z',
  opening_amount: '99999999999999999.99',
  expected_amount_cache: '-9007199254740993.01',
  actual_amount_cache: null,
  variance_amount_cache: null,
  closed_at: null,
  closed_by: null,
  reopen_count: 0,
  ...change,
});
const meta = (change: Record<string, unknown> = {}) => ({
  request_id: ids.trace,
  server_time: '2026-11-05T00:00:00Z',
  data_as_of: '2026-11-05T00:00:00Z',
  freshness_status: 'CURRENT',
  coverage: 'HEADER_ONLY',
  reconciliation_status: 'UNAVAILABLE',
  ...change,
});
function response(data: unknown, metadata: unknown) {
  return new Response(JSON.stringify({ data, meta: metadata }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}
function page(
  rows = [header()],
  cursor: string | null = null,
  change: Record<string, unknown> = {},
) {
  return response(rows, meta({ page_size: rows.length, next_cursor: cursor, ...change }));
}
function failure(status: number, invalidCursor = false) {
  return new Response(
    JSON.stringify({
      error: {
        code: status === 403 ? 'FORBIDDEN' : 'VALIDATION_FAILED',
        message: 'PRIVATE-SQL token=SECRET',
        field_errors: invalidCursor
          ? [{ field: 'cursor', code: 'INVALID_CURSOR', message: 'PRIVATE-BINDING' }]
          : [],
      },
      meta: { request_id: ids.trace },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function authority() {
  return {
    accessToken: session.accessToken,
    companyId: ids.company,
    scopes: session.profile.effective_scopes as Array<{
      scope_type: string;
      scope_id: string;
      effect: 'ALLOW' | 'DENY';
    }>,
  };
}

// The names come from their own lookup (tested in place-names.test.tsx), so this file keeps counting
// only the cash requests.
vi.mock('../app/lib/place-names', () => {
  const branches = [{ id: 'cb000000-0000-4000-8000-000000000003', name: 'Toko Pusat' }];
  const counters = [{ id: 'cb000000-0000-4000-8000-000000000004', name: 'Kasir 1' }];
  const people = [{ id: 'cb000000-0000-4000-8000-000000000001', name: 'kasir' }];
  const find = (rows: Array<{ id: string; name: string }>) => (id?: string | null) =>
    rows.find((row) => row.id === id)?.name;
  return {
    usePlaceNames: () => ({
      branches,
      counters,
      people,
      branch: find(branches),
      counter: find(counters),
      person: find(people),
    }),
  };
});

describe('CSH-01/03 header-only cash reader, synthetic API', () => {
  let client: QueryClient;
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.status = 'authenticated';
    session.accessToken = 'synthetic-cash-reader';
    session.profile = profile();
    binding = bindAuthenticatedApiSession(session);
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });
  afterEach(() => {
    cleanup();
    client.clear();
    binding.dispose();
    vi.restoreAllMocks();
  });
  function mount(node: React.ReactNode = <CashSessionList enabled />) {
    const wrap = (children: React.ReactNode) => (
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <LanguageSwitch />
          {isValidElement(children) ? cloneElement(children) : children}
        </LocaleProvider>
      </QueryClientProvider>
    );
    const view = render(wrap(node));
    return { ...view, redraw: (next: React.ReactNode = node) => view.rerender(wrap(next)) };
  }
  const apply = () => fireEvent.submit(screen.getByRole('form', { name: t.filterForm }));
  function filter(label: string, value: string) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }

  // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
  it('enables both source routes; default workspaces stay inactive without fetching', () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const view = mount(<CashSessionsPage />);
    expect(screen.queryByText(t.inactive)).not.toBeInTheDocument();
    view.redraw(<CashSessionDetailPage />);
    expect(screen.queryByText(t.inactive)).not.toBeInTheDocument();
    fetch.mockClear();
    view.redraw(
      <>
        <CashSessionList />
        <CashSessionDetail id={ids.session} />
      </>,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it('CASH-OPEN-01 shows "Buka kas" on the Kas page only to accounts that may open cash', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => undefined));
    const view = mount(<CashSessionsPage />);
    expect(screen.queryByRole('link', { name: 'Buka kas' })).not.toBeInTheDocument();
    session.profile = { ...profile(), permissions: ['cash.session.read', 'cash.session.open'] };
    view.redraw(<CashSessionsPage />);
    expect(screen.getByRole('link', { name: 'Buka kas' })).toHaveAttribute(
      'href',
      '/cash/sessions/new',
    );
  });
  it('loads only a scoped bounded GET, labels coverage and links to canonical detail without modifying cash', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => page());
    mount();
    await screen.findByText('CASH-SYNTHETIC-01');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/v1/cash-sessions?page_size=25');
    expect(request!.method).toBe('GET');
    expect(request!.body).toBeUndefined();
    expect(new Headers(request!.headers).get('X-Company-Id')).toBe(ids.company);
    expect(new Headers(request!.headers).has('Idempotency-Key')).toBe(false);
    expect(screen.getByLabelText(t.coverage)).toBeInTheDocument();
    expect(screen.getByTitle('99999999999999999.99')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: `${t.detail}: CASH-SYNTHETIC-01` })).toHaveAttribute(
      'href',
      `/cash/sessions/${ids.session}`,
    );
    expect(
      screen.queryByRole('button', { name: /buka kas|close|reopen|serah terima/i }),
    ).not.toBeInTheDocument();
  });
  it('retains applied filters across next/previous and resets cursor when filters change', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const query = new URL(String(url), 'https://synthetic.invalid').searchParams;
      return page(
        [
          header({
            document_no: query.has('cursor') ? 'CASH-PAGE-2' : 'CASH-SYNTHETIC-01',
            status: query.get('status') || 'OPEN',
          }),
        ],
        query.has('cursor') ? null : 'cursor-one',
      );
    });
    mount();
    await screen.findByText('CASH-SYNTHETIC-01');
    filter(t.branch, ids.branch);
    filter(t.counter, ids.counter);
    filter(t.cashier, ids.user);
    fireEvent.change(screen.getByLabelText(t.status), { target: { value: 'OPEN' } });
    apply();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await screen.findByText('CASH-SYNTHETIC-01');
    await userEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('CASH-PAGE-2');
    const q = new URL(String(fetch.mock.calls[2]![0]), 'https://synthetic.invalid').searchParams;
    expect(Object.fromEntries(q)).toEqual({
      page_size: '25',
      branch_id: ids.branch,
      counter_id: ids.counter,
      cashier_id: ids.user,
      status: 'OPEN',
      cursor: 'cursor-one',
    });
    await userEvent.click(screen.getByRole('button', { name: t.previous }));
    await screen.findByText('CASH-SYNTHETIC-01');
    expect(String(fetch.mock.calls.at(-1)![0])).not.toContain('cursor=');
    await userEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('CASH-PAGE-2');
    fireEvent.change(screen.getByLabelText(t.status), { target: { value: 'CLOSED' } });
    apply();
    await screen.findByText('CASH-SYNTHETIC-01');
    expect(String(fetch.mock.calls.at(-1)![0])).toContain('status=CLOSED');
    expect(String(fetch.mock.calls.at(-1)![0])).not.toContain('cursor=');
    expect(screen.getByText(`${t.page} 1`)).toBeInTheDocument();
  });
  it('CASH-NAME-01 shows and filters by name, never by a typed ID', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => page());
    mount();
    const row = (await screen.findByText('CASH-SYNTHETIC-01')).closest('tr')!;
    expect(row).toHaveTextContent('Toko Pusat');
    expect(row).toHaveTextContent('Kasir 1');
    expect(row.textContent).not.toContain(ids.branch);
    expect(row.textContent).not.toContain(ids.counter);
    expect(screen.getByLabelText(t.branch).tagName).toBe('SELECT');
    filter(t.counter, ids.counter);
    filter(t.branch, ids.branch);
    // Another branch means another counter, so the old counter is not kept.
    expect(screen.getByLabelText(t.counter)).toHaveValue('');
  });
  it('does not let a late response replace newer applied filters', async () => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementation(async () =>
        page([header({ status: 'CLOSED', document_no: 'LATEST-CLOSED' })]),
      );
    mount();
    await waitFor(() => expect(screen.getByText(t.loading)).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(t.status), { target: { value: 'CLOSED' } });
    apply();
    await screen.findByText('LATEST-CLOSED');
    await act(async () => finish(page()));
    expect(screen.getByText('LATEST-CLOSED')).toBeInTheDocument();
    expect(screen.queryByText('CASH-SYNTHETIC-01')).not.toBeInTheDocument();
  });
  it('shows loading separately from a known empty result', async () => {
    let finish!: (response: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    mount();
    expect(screen.getByText(t.loading)).toBeInTheDocument();
    expect(screen.queryByText(t.empty)).not.toBeInTheDocument();
    await act(async () => finish(page([])));
    await screen.findByText(t.empty);
    expect(screen.queryByText(t.loading)).not.toBeInTheDocument();
  });
  it('offers a manual retry after failure without raw server text or automatic retries', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(failure(503))
      .mockImplementation(async () => page());
    mount();
    await screen.findByText(new RegExp(t.unavailable));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/PRIVATE-SQL|SECRET/)).not.toBeInTheDocument();
    expect(screen.queryByText(t.empty)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText('CASH-SYNTHETIC-01');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('withholds previously shown headers when refresh is denied', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(page()).mockResolvedValueOnce(failure(403));
    mount();
    await screen.findByText('CASH-SYNTHETIC-01');
    await userEvent.click(screen.getByRole('button', { name: t.refresh }));
    await screen.findByText(new RegExp(t.forbidden));
    expect(screen.queryByText('CASH-SYNTHETIC-01')).not.toBeInTheDocument();
  });
  it('invalidates old authority results and makes no new request after permission is revoked', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const view = mount();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    session.profile = { ...profile(), permissions: [] };
    view.redraw();
    await act(async () => finish(page()));
    expect(screen.getByText(t.forbidden)).toBeInTheDocument();
    expect(screen.queryByText('CASH-SYNTHETIC-01')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('separates query data after user/context changes even when the old request completes late', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockImplementation(async () => page([header({ document_no: 'NEW-CONTEXT' })]));
    const view = mount();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    session.profile = {
      ...profile(),
      user: { id: ids.other },
      session: { ...profile().session, version_no: 2 },
    };
    view.redraw();
    await screen.findByText('NEW-CONTEXT');
    await act(async () => finish(page()));
    expect(screen.queryByText('CASH-SYNTHETIC-01')).not.toBeInTheDocument();
    expect(screen.getByText('NEW-CONTEXT')).toBeInTheDocument();
  });
  it('returns to page one on invalid cursor and rejects a repeated cursor cycle', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => page([header()], 'cursor-one'))
      .mockResolvedValueOnce(failure(422, true))
      .mockImplementationOnce(async () => page([header()], 'cursor-one'))
      .mockImplementation(async () => page([header({ document_no: 'SECOND' })], 'cursor-one'));
    mount();
    await screen.findByText('CASH-SYNTHETIC-01');
    await userEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText(new RegExp(t.cursorChanged));
    await userEvent.click(screen.getByRole('button', { name: t.first }));
    await screen.findByText('CASH-SYNTHETIC-01');
    expect(String(fetch.mock.calls[2]![0])).not.toContain('cursor=');
    await userEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('SECOND');
    expect(screen.getByRole('button', { name: t.next })).toBeDisabled();
  });
  it('preserves filter draft, selection and results on locale change without another request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => page());
    mount();
    await screen.findByText('CASH-SYNTHETIC-01');
    filter(t.counter, ids.counter);
    fireEvent.change(screen.getByLabelText(t.status), { target: { value: 'REOPENED' } });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText(en.counter)).toHaveValue(ids.counter);
    expect(screen.getByLabelText(en.status)).toHaveValue('REOPENED');
    expect(screen.getByLabelText(en.coverage)).toBeInTheDocument();
    expect(screen.getByText('CASH-SYNTHETIC-01')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('reads historical detail with exact signed cache, nulls distinct from zero and no fake ledger arrays', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(response(header({ status: 'CLOSED', version_no: 3 }), meta()));
    session.profile.session.context.counter_id = ids.other;
    mount(<CashSessionDetail enabled id={ids.session} />);
    await screen.findByRole('heading', { name: 'CASH-SYNTHETIC-01' });
    expect(fetch.mock.calls[0]![0]).toBe(`/api/v1/cash-sessions/${ids.session}`);
    expect(screen.getByTitle('-9007199254740993.01')).toBeInTheDocument();
    // UI-TIDY-01: a fact that is not recorded is left out, so it can never read as zero.
    expect(screen.queryByText(t.notRecorded)).not.toBeInTheDocument();
    expect(screen.queryByText(t.actual)).not.toBeInTheDocument();
    expect(screen.queryByText('0.00')).not.toBeInTheDocument();
    expect(screen.getByText(t.statuses.CLOSED)).toBeInTheDocument();
    expect(screen.getByLabelText(t.coverage)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: t.back })).toHaveAttribute('href', '/cash/sessions');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByText(en.expected)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('rejects invalid detail ID locally and reports scoped404 without showing private error text', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(failure(404));
    const view = mount(<CashSessionDetail enabled id="../../private" />);
    expect(screen.getByText(t.invalidId)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    view.redraw(<CashSessionDetail enabled id={ids.session} />);
    await screen.findByText(new RegExp(t.missing));
    expect(screen.queryByText(/PRIVATE-SQL|SECRET/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'CASH-SYNTHETIC-01' })).not.toBeInTheDocument();
  });
  it('ignores a late detail result for another selected ID', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(
        response(header({ id: ids.other, document_no: 'LATEST-DETAIL' }), meta()),
      );
    const view = mount(<CashSessionDetail enabled id={ids.session} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    view.redraw(<CashSessionDetail enabled id={ids.other} />);
    await screen.findByRole('heading', { name: 'LATEST-DETAIL' });
    await act(async () => finish(response(header(), meta())));
    expect(screen.queryByRole('heading', { name: 'CASH-SYNTHETIC-01' })).not.toBeInTheDocument();
  });
  it('does not read with only open permission or a warehouse-only scope', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    session.profile.permissions = ['cash.session.open'];
    const view = mount();
    expect(fetch).not.toHaveBeenCalled();
    session.profile = {
      ...profile(),
      effective_scopes: [{ scope_type: 'WAREHOUSE', scope_id: ids.other, effect: 'ALLOW' }],
    };
    view.redraw();
    expect(screen.getByText(t.forbidden)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ['missing cursor', { next_cursor: undefined }],
    ['wrong count', { page_size: 0 }],
    ['unverified coverage', { coverage: 'FULL' }],
    ['unverified reconciliation', { reconciliation_status: 'COMPLETE' }],
    ['stale metadata', { freshness_status: 'STALE' }],
    ['missing capture', { data_as_of: undefined }],
  ])('withholds list data on %s', async (_label, change) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(page([header()], null, change));
    mount();
    await screen.findByText(new RegExp(t.invalidResponse));
    expect(screen.queryByText('CASH-SYNTHETIC-01')).not.toBeInTheDocument();
    expect(screen.queryByText(t.empty)).not.toBeInTheDocument();
  });
  it('withholds the entire list on DENY, duplicate IDs or partial invalid rows', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    for (const rows of [
      [header(), header()],
      [header(), header({ id: ids.other, opening_amount: null })],
    ]) {
      fetch.mockResolvedValueOnce(page(rows));
      await expect(readCashPage(authority(), emptyCashFilters)).rejects.toMatchObject({
        code: 'INVALID_RESPONSE',
      });
    }
    session.profile.effective_scopes.push({
      scope_type: 'COUNTER',
      scope_id: ids.counter,
      effect: 'DENY',
    });
    fetch.mockResolvedValueOnce(page());
    await expect(readCashPage(authority(), emptyCashFilters)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
  it('rejects mismatched filters and detail identity before exposing rows', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        String(url).includes('?') ? page() : response(header({ id: ids.other }), meta()),
      );
    await expect(
      readCashPage(authority(), { ...emptyCashFilters, status: 'CLOSED' }),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(readCashDetail(authority(), ids.session)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('encodes opaque cursors without adding query fields, never attempts an invalid ID/filter', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const url = new URL(
      cashPagePath(emptyCashFilters, 'opaque&company_id=other#fragment'),
      'https://synthetic.invalid',
    );
    expect(url.searchParams.get('cursor')).toBe('opaque&company_id=other#fragment');
    expect(url.searchParams.has('company_id')).toBe(false);
    expect(url.hash).toBe('');
    expect(() => cashPagePath({ ...emptyCashFilters, status: 'UNKNOWN' })).toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
