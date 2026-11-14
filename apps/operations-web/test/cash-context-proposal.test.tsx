// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { CashContextForm } from '../app/payments/configuration/cash-context/cash-context-form';
import Page from '../app/payments/configuration/cash-context/page';
import { cashContextMessages } from '../app/payments/configuration/cash-context/cash-context-i18n';
import {
  listCashMethods,
  listCashCounters,
  cashWindowBody,
  emptyCashWindow,
} from '../app/payments/configuration/cash-context/cash-context-api';
import { LocaleProvider, LanguageSwitch } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const ids = vi.hoisted(() => ({
  company: 'dc000000-0000-4000-8000-000000000001',
  user: 'dc000000-0000-4000-8000-000000000002',
  session: 'dc000000-0000-4000-8000-000000000003',
  branch: 'dc000000-0000-4000-8000-000000000004',
  counter: 'dc000000-0000-4000-8000-000000000005',
  warehouse: 'dc000000-0000-4000-8000-000000000006',
  method: 'dc000000-0000-4000-8000-000000000007',
  approval: 'dc000000-0000-4000-8000-000000000008',
  config: 'dc000000-0000-4000-8000-000000000009',
  other: 'dc000000-0000-4000-8000-000000000010',
}));
function profile() {
  return {
    user: { id: ids.user },
    permissions: [
      'master.payment_method.read',
      'master.payment_method.update',
      'admin.counter.read',
      'approval.request.read',
    ],
    roles: [],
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
        warehouse_id: ids.warehouse,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-cash-context-only',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
const t = cashContextMessages['id-ID'],
  en = cashContextMessages['en-US'];
const method = (version = 7) => ({
  id: ids.method,
  company_id: ids.company,
  code: 'CASH-1',
  name: 'Tunai',
  method_type: 'CASH' as const,
  active: true as const,
  version_no: version,
  requires_reference: false,
  creates_deposit: false,
  creates_receivable: false,
  settlement_account_code: 'PRIVATE-CODE',
});
const counter = () => ({
  id: ids.counter,
  code: 'C-01',
  name: 'Kasir satu',
  branch_id: ids.branch,
  default_warehouse_id: ids.warehouse,
  active: true as const,
  version_no: 3,
});
const receipt = () => ({
  configuration_id: ids.config,
  approval_request_id: ids.approval,
  document_no: 'APR-CASH-01',
  status: 'PENDING',
  version_no: 1,
});
function ok(data: unknown, next: string | null = null, status = 200) {
  return new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: ids.other,
        server_time: '2026-11-07T00:00:00Z',
        data_as_of: '2026-11-07T00:00:00Z',
        next_cursor: next,
      },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function fail(status = 503) {
  return new Response(
    JSON.stringify({
      error: {
        code:
          status === 403
            ? 'FORBIDDEN'
            : status === 409
              ? 'STATE_CONFLICT'
              : 'DEPENDENCY_UNAVAILABLE',
        message: 'private SQL credential=hidden',
        field_errors: [],
      },
      meta: { request_id: ids.other },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
async function standard(input: RequestInfo | URL, init?: RequestInit) {
  const u = String(input);
  if (init?.method === 'POST') return ok(receipt(), null, 201);
  if (u.includes('/payment-methods?')) return ok([method()]);
  if (u.includes('/counters?')) return ok([counter()]);
  if (u === '/api/v1/payment-methods/' + ids.method) return ok(method());
  if (u === '/api/v1/counters/' + ids.counter) return ok(counter());
  throw Error('Unexpected mocked endpoint ' + u);
}
const clients: QueryClient[] = [];
function mount(page = false) {
  const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(q);
  const tree = () => (
    <QueryClientProvider client={q}>
      <LocaleProvider>
        <LanguageSwitch />
        {page ? <Page /> : <CashContextForm enabled />}
      </LocaleProvider>
    </QueryClientProvider>
  );
  const v = render(tree());
  return { ...v, redraw: () => v.rerender(tree()) };
}
async function selectTargets() {
  fireEvent.click(screen.getByRole('button', { name: t.findMethod }));
  await screen.findByRole('option', { name: /CASH-1/ });
  fireEvent.change(screen.getByLabelText(t.method), { target: { value: ids.method + ':7' } });
  fireEvent.click(screen.getByRole('button', { name: t.findCounter }));
  await screen.findByRole('option', { name: /C-01/ });
  fireEvent.change(screen.getByLabelText(t.counter), { target: { value: ids.counter + ':3' } });
  fireEvent.change(screen.getByLabelText(t.from), { target: { value: '2026-11-07T08:00' } });
  fireEvent.click(screen.getByLabelText(t.noEnd));
}
function send() {
  fireEvent.submit(screen.getByRole('form', { name: t.form }));
}
type FetchCalls = { mock: { calls: readonly (readonly unknown[])[] } };
function posts(fetch: FetchCalls) {
  return fetch.mock.calls
    .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
    .map((c) => {
      const o = c[1] as RequestInit;
      return {
        url: String(c[0]),
        body: JSON.parse(String(o.body)),
        key: new Headers(o.headers).get('Idempotency-Key'),
      };
    });
}
function detailCalls(fetch: FetchCalls) {
  return fetch.mock.calls.filter((c) =>
    ['/api/v1/payment-methods/' + ids.method, '/api/v1/counters/' + ids.counter].includes(
      String(c[0]),
    ),
  );
}
beforeEach(() => {
  localStorage.clear();
  session.status = 'authenticated';
  session.profile = profile();
  bindAuthenticatedApiSession(session);
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((c) => c.clear());
  vi.restoreAllMocks();
});
describe('CASH context UI — mocked HTTP only, canonical metadata and versions', () => {
  // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
  it('route is enabled (SIP-06a)', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(() => undefined));
    mount(true);
    expect(screen.queryByText(t.inactive)).not.toBeInTheDocument();
  });
  it('reads canonical method/counter/version, then submits only the existing proposal contract', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(standard);
    mount();
    expect(fetch).not.toHaveBeenCalled();
    await selectTargets();
    send();
    await screen.findByText(t.saved);
    expect(detailCalls(fetch)).toHaveLength(2);
    expect(posts(fetch)).toHaveLength(1);
    expect(posts(fetch)[0]).toMatchObject({
      url: '/api/v1/payment-methods/' + ids.method + '/contexts/creation-requests',
      body: {
        counter_id: ids.counter,
        expected_method_version: 7,
        effective_from: '2026-11-07T08:00:00.000Z',
        effective_to: null,
      },
    });
    expect(posts(fetch)[0]!.body).not.toHaveProperty('active');
    expect(posts(fetch)[0]!.body).not.toHaveProperty('version_no');
    expect(posts(fetch)[0]!.body).not.toHaveProperty('company_id');
    expect(screen.getByRole('link', { name: t.open })).toHaveAttribute(
      'href',
      '/approvals/' + ids.approval,
    );
    expect(screen.queryByText('PRIVATE-CODE')).not.toBeInTheDocument();
  });
  it('preserves exact method version and requires explicit effective window', () => {
    expect(cashWindowBody(emptyCashWindow, method(), counter())).toBeNull();
    const body = cashWindowBody(
      { from: '2026-11-07T08:00', until: '', noEnd: true },
      method(),
      counter(),
    )!;
    expect(body.expected_method_version).toBe(7);
    expect(Object.isFrozen(body)).toBe(true);
    expect(
      cashWindowBody({ from: '2026-02-30T08:00', until: '', noEnd: true }, method(), counter()),
    ).toBeNull();
    expect(
      cashWindowBody(
        { from: '2026-11-07T08:00', until: '2026-11-07T07:59', noEnd: false },
        method(),
        counter(),
      ),
    ).toBeNull();
  });
  it('stale method version does not post or silently upgrade; explicit new choice can proceed', async () => {
    let version = 7;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) => {
      const u = String(i);
      if (u.includes('/payment-methods?')) return ok([method(version)]);
      if (u === '/api/v1/payment-methods/' + ids.method) return ok(method(8));
      return standard(i, o);
    });
    mount();
    await selectTargets();
    send();
    await screen.findByText(t.stale);
    expect(posts(fetch)).toHaveLength(0);
    expect(fetch.mock.calls.filter((c) => String(c[0]).includes('/payment-methods?'))).toHaveLength(
      1,
    );
    expect(screen.getByLabelText(t.method)).toHaveValue(ids.method + ':7');
    version = 8;
    fireEvent.click(screen.getByRole('button', { name: t.findMethod }));
    await screen.findByRole('option', { name: /Versi 8/ });
    fireEvent.change(screen.getByLabelText(t.method), { target: { value: ids.method + ':8' } });
    send();
    await screen.findByText(t.saved);
    expect(posts(fetch)[0]!.body.expected_method_version).toBe(8);
  });
  it('metadata network failure is known pre-POST failure, not uncertain business submission', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (i, o) =>
        String(i) === '/api/v1/payment-methods/' + ids.method
          ? Promise.reject(Error('metadata unavailable'))
          : standard(i, o),
      );
    mount();
    await selectTargets();
    send();
    await screen.findByText(t.readError);
    expect(posts(fetch)).toHaveLength(0);
    expect(screen.queryByText(t.unknown)).not.toBeInTheDocument();
    expect(screen.getByLabelText(t.from)).not.toBeDisabled();
  });
  it('missing canonical method version never falls back to one', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (i, o) =>
        String(i) === '/api/v1/payment-methods/' + ids.method
          ? ok({ ...method(), version_no: undefined })
          : standard(i, o),
      );
    mount();
    await selectTargets();
    send();
    await screen.findByText(t.readError);
    expect(posts(fetch)).toHaveLength(0);
  });
  for (const failure of ['network', '503', 'invalid201'])
    it(
      'unknown ' + failure + ' retries original path/version/body/key without new reads',
      async () => {
        let count = 0;
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) => {
          if (o?.method === 'POST' && count++ === 0) {
            if (failure === 'network') throw Error('unknown');
            return failure === '503' ? fail() : ok({ ...receipt(), status: 'APPROVED' }, null, 201);
          }
          return standard(i, o);
        });
        mount();
        await selectTargets();
        send();
        await screen.findByText(t.unknown);
        const first = posts(fetch)[0]!;
        expect(detailCalls(fetch)).toHaveLength(2);
        fireEvent.change(screen.getByLabelText(t.method), { target: { value: ids.other + ':99' } });
        fireEvent.click(screen.getByRole('button', { name: t.retry }));
        await screen.findByText(t.saved);
        expect(posts(fetch)[1]).toEqual(first);
        expect(detailCalls(fetch)).toHaveLength(2);
      },
    );
  it('double submit during metadata validation produces only one proposal', async () => {
    let resolve: (r: Response) => void = () => {};
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) =>
      String(i) === '/api/v1/payment-methods/' + ids.method
        ? new Promise<Response>((r) => {
            resolve = r;
          })
        : standard(i, o),
    );
    mount();
    await selectTargets();
    send();
    send();
    await waitFor(() => expect(detailCalls(fetch)).toHaveLength(2));
    expect(posts(fetch)).toHaveLength(0);
    await act(async () => resolve(ok(method())));
    await screen.findByText(t.saved);
    expect(posts(fetch)).toHaveLength(1);
  });
  for (const permission of [
    'master.payment_method.read',
    'master.payment_method.update',
    'admin.counter.read',
  ])
    it('requires existing permission ' + permission, () => {
      const fetch = vi.spyOn(globalThis, 'fetch');
      session.profile.permissions = session.profile.permissions.filter((p) => p !== permission);
      mount();
      fireEvent.click(screen.getByRole('button', { name: t.findMethod }));
      send();
      expect(fetch).not.toHaveBeenCalled();
      expect(screen.getByText(t.forbidden)).toBeInTheDocument();
    });
  it('requires company authority and honors branch/warehouse/counter DENY without requesting data', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    session.profile.effective_scopes = [
      { scope_type: 'BRANCH', scope_id: ids.branch, effect: 'ALLOW' },
    ];
    const v = mount();
    send();
    expect(fetch).not.toHaveBeenCalled();
    for (const [type, id] of [
      ['BRANCH', ids.branch],
      ['WAREHOUSE', ids.warehouse],
      ['COUNTER', ids.counter],
    ] as const) {
      session.profile = profile();
      session.profile.effective_scopes.push({ scope_type: type, scope_id: id, effect: 'DENY' });
      v.redraw();
      send();
      expect(fetch).not.toHaveBeenCalled();
    }
  });
  it('metadata 403 closes controls despite stale profile permission, without raw error', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(fail(403));
    mount();
    fireEvent.click(screen.getByRole('button', { name: t.findMethod }));
    await screen.findByText(t.forbidden);
    send();
    expect(posts(fetch)).toHaveLength(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.submit })).toBeDisabled();
  });
  it('retains unknown intent but blocks after authoritative 403', async () => {
    let n = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) => {
      if (o?.method === 'POST') {
        if (n++ === 0) throw Error('unknown');
        return fail(403);
      }
      return standard(i, o);
    });
    mount();
    await selectTargets();
    send();
    await screen.findByText(t.unknown);
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.forbidden);
    expect(posts(fetch)[1]).toEqual(posts(fetch)[0]);
    expect(screen.queryByRole('button', { name: t.retry })).not.toBeInTheDocument();
    send();
    expect(posts(fetch)).toHaveLength(2);
  });
  it('context change holds unknown intent and returning keeps its original version/key', async () => {
    let n = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) => {
      if (o?.method === 'POST' && n++ === 0) throw Error('unknown');
      return standard(i, o);
    });
    const v = mount();
    await selectTargets();
    send();
    await screen.findByText(t.unknown);
    const first = posts(fetch)[0];
    const next = profile();
    next.session.context.branch_id = ids.other;
    session.profile = next;
    v.redraw();
    expect(screen.getByText(t.held)).toBeInTheDocument();
    expect(screen.getByLabelText(t.method)).toHaveValue('');
    send();
    expect(posts(fetch)).toHaveLength(1);
    session.profile = profile();
    v.redraw();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.saved);
    expect(posts(fetch)[1]).toEqual(first);
  });
  it('late metadata response after context change never starts a proposal', async () => {
    let resolve: (r: Response) => void = () => {};
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) =>
      String(i) === '/api/v1/payment-methods/' + ids.method
        ? new Promise<Response>((r) => {
            resolve = r;
          })
        : standard(i, o),
    );
    const v = mount();
    await selectTargets();
    send();
    await waitFor(() => expect(detailCalls(fetch)).toHaveLength(2));
    session.profile = { ...profile(), session: { ...profile().session, id: ids.other } };
    v.redraw();
    await act(async () => resolve(ok(method())));
    expect(posts(fetch)).toHaveLength(0);
    expect(screen.queryByText(t.saved)).not.toBeInTheDocument();
  });
  it('language change retains selection/window and makes no extra read or mutation', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(standard);
    mount();
    await selectTargets();
    const calls = fetch.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Bahasa'), { target: { value: 'en-US' } });
    expect(screen.getByLabelText(en.method)).toHaveValue(ids.method + ':7');
    expect(screen.getByLabelText(en.counter)).toHaveValue(ids.counter + ':3');
    expect(screen.getByLabelText(en.from)).toHaveValue('2026-11-07T08:00');
    expect(fetch).toHaveBeenCalledTimes(calls);
  });
  it('method/counter pagination is bounded and preserves selected version off-page', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (i, o) => {
      const u = String(i);
      if (u.includes('/payment-methods?'))
        return u.includes('cursor=next')
          ? ok([{ ...method(), id: ids.other, code: 'CASH-2' }])
          : ok([method()], 'next');
      return standard(i, o);
    });
    mount();
    await selectTargets();
    fireEvent.click(screen.getByRole('button', { name: t.nextMethod }));
    await screen.findByRole('option', { name: /CASH-2/ });
    expect(screen.getByLabelText(t.method)).toHaveValue(ids.method + ':7');
    expect(fetch.mock.calls.filter((c) => String(c[0]).includes('/payment-methods?'))).toHaveLength(
      2,
    );
  });
  it('does not offer unsupported CASH flags and cannot submit a guessed target', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (i, o) =>
        String(i).includes('/payment-methods?')
          ? ok([{ ...method(), creates_deposit: true }])
          : standard(i, o),
      );
    mount();
    fireEvent.click(screen.getByRole('button', { name: t.findMethod }));
    const option = await screen.findByRole('option', { name: /CASH-1/ });
    expect(option).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t.method), { target: { value: ids.method + ':7' } });
    send();
    expect(posts(fetch)).toHaveLength(0);
    expect(screen.getByText(t.validation)).toBeInTheDocument();
  });
  it('approval-read permission controls only the link, never implies activation', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(standard);
    session.profile.permissions = session.profile.permissions.filter(
      (p) => p !== 'approval.request.read',
    );
    mount();
    await selectTargets();
    send();
    await screen.findByText(t.saved);
    expect(screen.getByText(t.original)).toBeInTheDocument();
    expect(screen.getByText(t.noRead)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: t.open })).not.toBeInTheDocument();
    expect(posts(fetch)[0]!.body).not.toHaveProperty('direct_post_enabled');
  });
  it('rejects cross-company method, wrong-branch counter, missing version and duplicate rows', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([{ ...method(), company_id: ids.other }]))
      .mockResolvedValueOnce(ok([{ ...counter(), branch_id: ids.other }]))
      .mockResolvedValueOnce(ok([{ ...method(), version_no: undefined }]))
      .mockResolvedValueOnce(ok([method(), method()]));
    const b = { accessToken: session.accessToken, companyId: ids.company };
    await expect(listCashMethods(b, '', null)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(listCashCounters(b, ids.branch, '', null)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(listCashMethods(b, '', null)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(listCashMethods(b, '', null)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});
