// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import {
  PaymentMethodList,
  PaymentMethodDetail,
} from '../app/master/payment-methods/payment-method-workspace';
import ListPage from '../app/master/payment-methods/page';
import DetailPage from '../app/master/payment-methods/[methodId]/page';
import { paymentMethodMessages } from '../app/master/payment-methods/payment-method-i18n';
import {
  emptyMethodFilters,
  methodFilters,
  listPaymentMethods,
  readPaymentMethod,
} from '../app/master/payment-methods/payment-method-api';
import { LocaleProvider, LanguageSwitch } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const ids = vi.hoisted(() => ({
  company: 'dd000000-0000-4000-8000-000000000001',
  user: 'dd000000-0000-4000-8000-000000000002',
  session: 'dd000000-0000-4000-8000-000000000003',
  branch: 'dd000000-0000-4000-8000-000000000004',
  counter: 'dd000000-0000-4000-8000-000000000005',
  warehouse: 'dd000000-0000-4000-8000-000000000006',
  method: 'dd000000-0000-4000-8000-000000000007',
  other: 'dd000000-0000-4000-8000-000000000008',
}));
function profile() {
  return {
    user: { id: ids.user },
    roles: [],
    permissions: ['master.payment_method.read'],
    effective_scopes: [
      { scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' as 'ALLOW' | 'DENY' },
    ],
    session: {
      id: ids.session,
      version_no: 1,
      context: {
        company_id: ids.company,
        branch_id: ids.branch,
        warehouse_id: ids.warehouse,
        counter_id: ids.counter,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-master-read-only',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useParams: () => ({ methodId: ids.method }),
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
const t = paymentMethodMessages['id-ID'],
  en = paymentMethodMessages['en-US'];
const row = (code = 'CASH-1') => ({
  id: ids.method,
  company_id: ids.company,
  code,
  name: 'Tunai toko',
  method_type: 'CASH',
  requires_reference: false,
  creates_receivable: false,
  creates_deposit: false,
  settlement_account_code: null,
  active: true,
  version_no: 7,
});
function ok(data: unknown, next: string | null = null, freshness = 'CURRENT') {
  return new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: ids.other,
        server_time: '2026-11-07T00:00:00Z',
        data_as_of: '2026-11-07T00:00:00Z',
        freshness_status: freshness,
        next_cursor: next,
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
function fail(status = 503) {
  return new Response(
    JSON.stringify({
      error: {
        code:
          status === 403
            ? 'FORBIDDEN'
            : status === 404
              ? 'RESOURCE_NOT_FOUND'
              : status === 422
                ? 'VALIDATION_FAILED'
                : 'DEPENDENCY_UNAVAILABLE',
        message: 'private SQL credential=hidden',
        field_errors: [],
      },
      meta: { request_id: ids.other },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
const clients: QueryClient[] = [];
function mount(
  mode: 'list' | 'detail' | 'listPage' | 'detailPage' = 'list',
  initialId = ids.method,
) {
  const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(q);
  let id = initialId;
  const tree = () => (
    <QueryClientProvider client={q}>
      <LocaleProvider>
        <LanguageSwitch />
        {mode === 'list' ? (
          <PaymentMethodList enabled />
        ) : mode === 'detail' ? (
          <PaymentMethodDetail enabled id={id} />
        ) : mode === 'listPage' ? (
          <ListPage />
        ) : (
          <DetailPage />
        )}
      </LocaleProvider>
    </QueryClientProvider>
  );
  const v = render(tree());
  return {
    ...v,
    redraw: (newId?: string) => {
      if (newId !== undefined) id = newId;
      v.rerender(tree());
    },
  };
}
function apply() {
  fireEvent.submit(screen.getByRole('form', { name: t.filter }));
}
type FetchCalls = { mock: { calls: readonly (readonly unknown[])[] } };
const urls = (f: FetchCalls) => f.mock.calls.map((c) => String(c[0]));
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
describe('Canonical Master Payment Methods UI — mocked HTTP/jsdom only', () => {
  for (const mode of ['listPage', 'detailPage'] as const)
    // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
    it('enables real ' + mode + ' (SIP-06a)', () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        () => new Promise<Response>(() => undefined),
      );
      mount(mode);
      expect(screen.queryByText(t.inactiveFeature)).not.toBeInTheDocument();
    });
  it('renders canonical list/status/version and accessible detail link; never mutates', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([row()]));
    mount();
    await screen.findByText('CASH-1');
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveAccessibleName(t.title);
    expect(screen.getByRole('link', { name: t.detail + ': CASH-1' })).toHaveAttribute(
      'href',
      '/master/payment-methods/' + ids.method,
    );
    expect(screen.getByText(t.boundary)).toBeInTheDocument();
    for (const c of fetch.mock.calls) expect(c[1]?.method ?? 'GET').toBe('GET');
    expect(urls(fetch)[0]).toContain('/api/v1/payment-methods?page_size=25');
    expect(
      screen.queryByRole('button', { name: /activate|aktifkan|edit|tambah/i }),
    ).not.toBeInTheDocument();
  });
  it('detail displays inactive/flags/null/code/version without treating them as availability', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ok(
        {
          ...row(),
          active: false,
          method_type: 'DEPOSIT',
          requires_reference: true,
          creates_deposit: true,
          version_no: 11,
        },
        null,
        'STALE',
      ),
    );
    mount('detail');
    await screen.findByRole('heading', { name: 'CASH-1 — Tunai toko' });
    const field = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling;
    expect(field(t.version)).toHaveTextContent('11');
    expect(field(t.status)).toHaveTextContent(t.inactive);
    expect(field(t.account)).toHaveTextContent(t.unset);
    expect(field(t.reference)).toHaveTextContent(t.yes);
    expect(field(t.deposit)).toHaveTextContent(t.yes);
    expect(field(t.receivable)).toHaveTextContent(t.no);
    expect(screen.getByText(t.stale)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t.back })).toHaveAttribute(
      'href',
      '/master/payment-methods',
    );
  });
  it('filters and next/previous preserve applied state, then new filter/clear resets cursor', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const u = String(input);
      return ok(
        [
          {
            ...row(u.includes('cursor=two') ? 'PAGE-2' : 'PAGE-1'),
            active: u.includes('active=false') ? false : true,
            method_type: u.includes('method_type=DEPOSIT') ? 'DEPOSIT' : 'CASH',
          },
        ],
        u.includes('cursor=two') ? null : 'two',
      );
    });
    mount();
    await screen.findByText('PAGE-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'cash' } });
    fireEvent.change(screen.getByLabelText(t.activeFilter), { target: { value: 'false' } });
    fireEvent.change(screen.getByLabelText(t.typeFilter), { target: { value: 'DEPOSIT' } });
    apply();
    await waitFor(() => expect(urls(fetch).at(-1)).toContain('search=cash'));
    await screen.findByText('PAGE-1');
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('PAGE-2');
    expect(urls(fetch).at(-1)).toContain('active=false');
    expect(urls(fetch).at(-1)).toContain('method_type=DEPOSIT');
    fireEvent.click(screen.getByRole('button', { name: t.previous }));
    await screen.findByText('PAGE-1');
    expect(urls(fetch).at(-1)).not.toContain('cursor=');
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('PAGE-2');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'new' } });
    apply();
    await screen.findByText('PAGE-1');
    expect(urls(fetch).at(-1)).not.toContain('cursor=');
    fireEvent.click(screen.getByRole('button', { name: t.clear }));
    await waitFor(() => expect(urls(fetch).at(-1)).not.toContain('search='));
    expect(screen.getByLabelText(t.activeFilter)).toHaveValue('');
  });
  it('late old-filter response cannot replace current list', async () => {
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
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'current' } });
    apply();
    await screen.findByText('CURRENT');
    await act(async () => resolve(ok([row('OLD')])));
    expect(screen.queryByText('OLD')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('late detail for a previous ID does not replace the new record', async () => {
    let resolve: (r: Response) => void = () => {};
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue(ok({ ...row('NEW'), id: ids.other }));
    const v = mount('detail');
    v.redraw(ids.other);
    await screen.findByRole('heading', { name: 'NEW — Tunai toko' });
    await act(async () => resolve(ok(row('OLD'))));
    expect(screen.queryByRole('heading', { name: 'OLD — Tunai toko' })).not.toBeInTheDocument();
  });
  for (const boundary of ['company', 'session'])
    it(
      'clears old filters/data and hides late response after ' + boundary + ' change',
      async () => {
        let resolve: (r: Response) => void = () => {};
        const fetch = vi
          .spyOn(globalThis, 'fetch')
          .mockImplementationOnce(
            () =>
              new Promise((r) => {
                resolve = r;
              }),
          )
          .mockResolvedValue(ok([]));
        const v = mount();
        fireEvent.change(screen.getByLabelText(t.search), {
          target: { value: 'old-private-filter' },
        });
        const p = profile();
        if (boundary === 'company') {
          p.session.context.company_id = ids.other;
          p.effective_scopes[0]!.scope_id = ids.other;
        } else p.session.id = ids.other;
        session.profile = p;
        v.redraw();
        await screen.findByText(t.empty);
        await act(async () => resolve(ok([row('OLD')])));
        expect(screen.queryByText('OLD')).not.toBeInTheDocument();
        expect(screen.getByLabelText(t.search)).toHaveValue('');
        expect(urls(fetch).at(-1)).not.toContain('old-private');
      },
    );
  it('profile permission revoke hides data and cannot query another view', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([row()]));
    const v = mount();
    await screen.findByText('CASH-1');
    session.profile = { ...profile(), permissions: [] };
    v.redraw();
    expect(screen.queryByText('CASH-1')).not.toBeInTheDocument();
    expect(screen.getByText(t.forbidden)).toBeInTheDocument();
    apply();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('actual 403 on refetch removes old data and locks further reads with stale profile', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([row()]))
      .mockResolvedValue(fail(403));
    mount();
    await screen.findByText('CASH-1');
    apply();
    await screen.findByText(t.forbidden);
    expect(screen.queryByText('CASH-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.retry })).toBeDisabled();
    expect(screen.getByRole('button', { name: t.apply })).toBeDisabled();
    apply();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('service failure hides stale data, preserves filter/cursor and retries the same read', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([row()], 'two'))
      .mockResolvedValueOnce(fail())
      .mockResolvedValue(ok([row('RECOVERED')]));
    mount();
    await screen.findByText('CASH-1');
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText(t.unavailable);
    expect(screen.queryByText('CASH-1')).not.toBeInTheDocument();
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
    expect(screen.getByText(new RegExp('request_id=' + ids.other))).toBeInTheDocument();
    const attempted = urls(fetch).at(-1);
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText('RECOVERED');
    expect(urls(fetch).at(-1)).toBe(attempted);
  });
  it('invalid cursor recovery returns to first page without dropping filters', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('cursor=two') ? fail(422) : ok([row()], 'two'),
      );
    mount();
    await screen.findByText('CASH-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'term' } });
    apply();
    await waitFor(() => expect(urls(fetch).at(-1)).toContain('search=term'));
    await screen.findByText('CASH-1');
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText(t.unavailable);
    fireEvent.click(screen.getByRole('button', { name: t.first }));
    await screen.findByText('CASH-1');
    expect(urls(fetch).at(-1)).toContain('search=term');
    expect(urls(fetch).at(-1)).not.toContain('cursor=');
  });
  it('detail scoped 404 is an error with no fabricated record and can be retried', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(404))
      .mockResolvedValue(ok(row()));
    mount('detail');
    await screen.findByText(t.missing);
    expect(screen.queryByRole('heading', { name: /CASH-1/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByRole('heading', { name: 'CASH-1 — Tunai toko' });
    expect(urls(fetch)[0]).toBe(urls(fetch)[1]);
  });
  it('invalid detail link never reaches the reader', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount('detail', 'not-a-uuid');
    expect(screen.getByText(t.invalidLink)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('language switch preserves filters/data and never translates stored values or refetches', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([row()]));
    mount();
    await screen.findByText('CASH-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'typed' } });
    fireEvent.change(screen.getByLabelText(t.activeFilter), { target: { value: 'false' } });
    fireEvent.change(screen.getByLabelText('Bahasa'), { target: { value: 'en-US' } });
    expect(screen.getByLabelText(en.search)).toHaveValue('typed');
    expect(screen.getByLabelText(en.activeFilter)).toHaveValue('false');
    expect(screen.getByText('Tunai toko')).toBeInTheDocument();
    expect(within(screen.getByRole('table')).getByText(en.types.CASH)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('requires company authority and all current-context DENY checks', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    session.profile.effective_scopes = [
      { scope_type: 'BRANCH', scope_id: ids.branch, effect: 'ALLOW' },
    ];
    const v = mount();
    expect(fetch).not.toHaveBeenCalled();
    for (const [type, id] of [
      ['COMPANY', ids.company],
      ['BRANCH', ids.branch],
      ['WAREHOUSE', ids.warehouse],
      ['COUNTER', ids.counter],
    ] as const) {
      session.profile = profile();
      session.profile.effective_scopes.push({ scope_type: type, scope_id: id, effect: 'DENY' });
      v.redraw();
      expect(screen.getByLabelText(t.search)).toBeDisabled();
      expect(fetch).not.toHaveBeenCalled();
    }
  });
  it('genuine empty page is distinct from errors and has no next page', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([]));
    mount();
    await screen.findByText(t.empty);
    expect(screen.queryByText(t.unavailable)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.next })).toBeDisabled();
  });
  it('filter validation keeps machine values and rejects unsupported input without coercion', () => {
    expect(methodFilters({ ...emptyMethodFilters, search: 'x'.repeat(161) })).toBeNull();
    expect(methodFilters({ ...emptyMethodFilters, active: 'guess' })).toBeNull();
    expect(methodFilters({ ...emptyMethodFilters, method_type: 'BANK' })).toBeNull();
    expect(
      methodFilters({
        ...emptyMethodFilters,
        search: ' CASH ',
        active: 'false',
        method_type: 'BANK_TRANSFER',
      }),
    ).toEqual({ search: 'CASH', active: 'false', method_type: 'BANK_TRANSFER' });
  });
  for (const variant of ['company', 'version', 'type', 'extra', 'duplicate', 'cursor'])
    it('rejects invalid list response ' + variant, async () => {
      const rows =
        variant === 'duplicate'
          ? [row(), row()]
          : [
              {
                ...row(),
                ...(variant === 'company'
                  ? { company_id: ids.other }
                  : variant === 'version'
                    ? { version_no: undefined }
                    : variant === 'type'
                      ? { method_type: 'UNKNOWN' }
                      : variant === 'extra'
                        ? { credential: 'not-allowed' }
                        : {}),
              },
            ];
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        ok(rows, variant === 'cursor' ? 'same' : null),
      );
      await expect(
        listPaymentMethods(
          { accessToken: session.accessToken, companyId: ids.company },
          {},
          variant === 'cursor' ? 'same' : null,
        ),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });
  it('rejects wrong detail ID/company and filter-mismatched list instead of showing data', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok({ ...row(), id: ids.other }))
      .mockResolvedValueOnce(ok({ ...row(), company_id: ids.other }))
      .mockResolvedValueOnce(ok([row()]));
    const b = { accessToken: session.accessToken, companyId: ids.company };
    await expect(readPaymentMethod(b, ids.method)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(readPaymentMethod(b, ids.method)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(listPaymentMethods(b, { active: 'false' }, null)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
  it('requires metadata timestamp/freshness/cursor; missing data never becomes empty success', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: [], meta: { request_id: ids.other } }), { status: 200 }),
    );
    await expect(
      listPaymentMethods({ accessToken: session.accessToken, companyId: ids.company }, {}, null),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
});
