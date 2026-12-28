// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import {
  BankReferenceList,
  BankReferenceDetail,
} from '../app/master/banks/bank-reference-workspace';
import ListPage from '../app/master/banks/page';
import DetailPage from '../app/master/banks/[bankId]/page';
import { bankReferenceMessages } from '../app/master/banks/bank-reference-i18n';
import {
  bankContextAllowed,
  emptyBankFilters,
  bankFilters,
  listBankReferences,
  readBankReference,
} from '../app/master/banks/bank-reference-api';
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
    permissions: ['master.bank.read'],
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
  useParams: () => ({ bankId: ids.method }),
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
const t = bankReferenceMessages['id-ID'],
  en = bankReferenceMessages['en-US'];
const row = (code = 'BANK-1') => ({
  id: ids.method,
  company_id: ids.company,
  code,
  name: 'Bank Referensi',
  branch_id: ids.branch,
  branch_code: 'BR-1',
  branch_name: 'Cabang Uji',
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
          <BankReferenceList enabled />
        ) : mode === 'detail' ? (
          <BankReferenceDetail enabled id={id} />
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

describe('Bank reference list/detail UI — jsdom/fetch mock only', () => {
  for (const mode of ['listPage', 'detailPage'] as const)
    // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
    it('enables real ' + mode + ' (SIP-06a)', () => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(
        () => new Promise<Response>(() => undefined),
      );
      mount(mode);
      expect(screen.queryByText(t.inactiveFeature)).not.toBeInTheDocument();
    });
  it('renders safe reference columns, canonical branch and accessible detail link with GET only', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([row()]));
    mount();
    await screen.findByText('BANK-1');
    expect(screen.getByRole('table')).toHaveAccessibleName(t.title);
    expect(screen.getByText('BR-1 — Cabang Uji')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t.detail + ': BANK-1' })).toHaveAttribute(
      'href',
      '/master/banks/' + ids.method,
    );
    expect(screen.getByLabelText(t.boundary)).toBeInTheDocument();
    expect(fetch.mock.calls.every((c) => c[1]?.method === 'GET' && c[1]?.body === undefined)).toBe(
      true,
    );
  });
  it('detail preserves inactive/global status without claiming verification or settlement eligibility', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ok({ ...row(), active: false, branch_id: null, branch_code: null, branch_name: null }),
    );
    mount('detail');
    await screen.findByRole('heading', { name: 'BANK-1 — Bank Referensi' });
    expect(screen.getByText(t.global)).toBeInTheDocument();
    expect(screen.getByText(t.inactive)).toBeInTheDocument();
    expect(screen.getByLabelText(t.boundary)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save|simpan|aktifkan/i })).not.toBeInTheDocument();
  });
  it('keeps filters across next/previous and resets cursor on new search/clear', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const q = new URL(String(url), 'http://synthetic.test').searchParams;
      return ok(
        [
          {
            ...row(q.has('cursor') ? 'BANK-2' : 'BANK-1'),
            ...(q.get('active') === 'false' ? { active: false } : {}),
          },
        ],
        q.has('cursor') ? null : 'next-page',
      );
    });
    mount();
    await screen.findByText('BANK-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'Bank' } });
    fireEvent.change(screen.getByLabelText(t.activeFilter), { target: { value: 'false' } });
    apply();
    await waitFor(() => expect(urls(fetch).at(-1)).toContain('active=false'));
    await waitFor(() => expect(screen.getByRole('button', { name: t.next })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText('BANK-2');
    expect(urls(fetch).at(-1)).toContain('cursor=next-page');
    expect(urls(fetch).at(-1)).toContain('search=Bank');
    fireEvent.click(screen.getByRole('button', { name: t.previous }));
    await screen.findByText('BANK-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'Other' } });
    apply();
    await waitFor(() => expect(urls(fetch).at(-1)).toContain('search=Other'));
    expect(urls(fetch).at(-1)).not.toContain('cursor=');
    fireEvent.click(screen.getByRole('button', { name: t.clear }));
    await waitFor(() => expect(urls(fetch).at(-1)).not.toMatch(/search=|active=|cursor=/));
  });
  it('late previous-filter response cannot replace newer results', async () => {
    let resolve!: (r: Response) => void;
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok([row()]))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValueOnce(ok([row('NEW')]));
    mount();
    await screen.findByText('BANK-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'old' } });
    apply();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'new' } });
    apply();
    await screen.findByText('NEW');
    await act(async () => resolve(ok([row('OLD')])));
    expect(screen.queryByText('OLD')).not.toBeInTheDocument();
  });
  it('late detail from previous ID never replaces the current bank', async () => {
    let resolve!: (r: Response) => void;
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValueOnce(ok({ ...row('NEW'), id: ids.other }));
    const f = mount('detail');
    f.redraw(ids.other);
    await screen.findByRole('heading', { name: 'NEW — Bank Referensi' });
    await act(async () => resolve(ok(row('OLD'))));
    expect(screen.queryByText(/OLD —/)).not.toBeInTheDocument();
  });
  it('known403 hides data and locks retry despite stale local permission', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(row())).mockResolvedValueOnce(fail(403));
    mount('detail');
    await screen.findByRole('heading');
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.forbidden);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.retry })).toBeDisabled();
  });
  it('permission revoke masks old list and makes no replacement request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([row()])),
      f = mount();
    await screen.findByText('BANK-1');
    session.profile.permissions = [];
    f.redraw();
    await screen.findByText(t.forbidden);
    expect(screen.queryByText('BANK-1')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('server failure stays distinct from empty and retries the same filter/cursor with safe trace', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(ok([]));
    mount();
    await screen.findByText(t.unavailable);
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
    expect(screen.queryByText(t.empty)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.empty);
    expect(fetch.mock.calls[1]![0]).toEqual(fetch.mock.calls[0]![0]);
    expect(screen.getByRole('button', { name: t.next })).toBeDisabled();
  });
  it('invalid cursor recovery preserves applied filters and returns to the first page', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) =>
        new URL(String(url), 'http://synthetic.test').searchParams.has('cursor')
          ? fail(422)
          : ok([row()], 'cursor'),
      );
    mount();
    await screen.findByText('BANK-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'Bank' } });
    apply();
    await waitFor(() => expect(urls(fetch).at(-1)).toContain('search=Bank'));
    await waitFor(() => expect(screen.getByRole('button', { name: t.next })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: t.next }));
    await screen.findByText(t.unavailable);
    fireEvent.click(screen.getByRole('button', { name: t.first }));
    await screen.findByText('BANK-1');
    expect(urls(fetch).at(-1)).toContain('search=Bank');
    expect(urls(fetch).at(-1)).not.toContain('cursor=');
  });
  it('scoped404 is not an invented detail; malformed link never reads', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(fail(404)),
      f = mount('detail');
    await screen.findByText(t.missing);
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    f.redraw('not-a-uuid');
    await screen.findByText(t.invalidLink);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('locale changes keep inputs/results/IDs and do not refetch or translate stored names', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok([row()]));
    mount();
    await screen.findByText('BANK-1');
    fireEvent.change(screen.getByLabelText(t.search), { target: { value: 'typed draft' } });
    const locale = screen
      .getAllByRole('combobox')
      .find((v) => (v as HTMLSelectElement).querySelector('option[value="en-US"]'))!;
    fireEvent.change(locale, { target: { value: 'en-US' } });
    expect(screen.getByRole('table')).toHaveAccessibleName(en.title);
    expect(screen.getByLabelText(en.search)).toHaveValue('typed draft');
    expect(screen.getByText('Bank Referensi')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  for (const invalid of ['company', 'branch', 'private-field', 'duplicate', 'metadata'] as const)
    it('withholds ' + invalid + ' invalid response rather than rendering unsafe data', async () => {
      const data =
        invalid === 'duplicate'
          ? [row(), row()]
          : [
              {
                ...row(),
                ...(invalid === 'company'
                  ? { company_id: ids.other }
                  : invalid === 'branch'
                    ? { branch_name: null }
                    : invalid === 'private-field'
                      ? { account_no_masked: 'full-secret', account_name: 'private-holder' }
                      : {}),
              },
            ];
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        invalid === 'metadata'
          ? new Response(JSON.stringify({ data, meta: { request_id: ids.other } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          : ok(data),
      );
      mount();
      await screen.findByText(t.unavailable);
      expect(screen.queryByText('BANK-1')).not.toBeInTheDocument();
      expect(screen.queryByText('full-secret')).not.toBeInTheDocument();
    });
  it('enforces row scope, UUID aliases and global-versus-branch visibility without new grants', async () => {
    const company = { scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' },
      branch = { scope_type: 'BRANCH', scope_id: ids.branch, effect: 'ALLOW' };
    expect(bankContextAllowed([branch], { company_id: ids.company, branch_id: ids.branch })).toBe(
      true,
    );
    expect(bankContextAllowed([branch], { company_id: ids.company, branch_id: null })).toBe(false);
    expect(
      bankContextAllowed(
        [company, { ...branch, effect: 'DENY', scope_id: ids.branch.toUpperCase() }],
        { company_id: ids.company, branch_id: ids.branch },
      ),
    ).toBe(false);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      ok([{ ...row(), branch_id: null, branch_code: null, branch_name: null }]),
    );
    await expect(
      listBankReferences(
        { accessToken: session.accessToken, companyId: ids.company, scopes: [branch] },
        {},
        null,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('client helpers reject wrong detail ID/company and unsupported filters without default data', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok({ ...row(), id: ids.other })),
      b = {
        accessToken: session.accessToken,
        companyId: ids.company,
        scopes: profile().effective_scopes,
      };
    await expect(readBankReference(b, ids.method)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
    await expect(listBankReferences(b, { account_name: 'private' }, null)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(bankFilters({ ...emptyBankFilters, active: 'guess' })).toBeNull();
    expect(bankFilters({ ...emptyBankFilters, search: 'x'.repeat(161) })).toBeNull();
  });
});
