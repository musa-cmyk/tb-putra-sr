// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CashSessionOpenForm } from '../app/cash/sessions/cash-session-open-form';
import CashSessionOpeningPage from '../app/cash/sessions/new/page';
import {
  cashOpeningScope,
  openingAmount,
  openingReceipt,
} from '../app/cash/sessions/cash-session-api';
import { cashOpeningMessages } from '../app/cash/sessions/cash-session-i18n';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const fixture = vi.hoisted(() => ({
  user: 'ca000000-0000-4000-8000-000000000001',
  company: 'ca000000-0000-4000-8000-000000000002',
  branch: 'ca000000-0000-4000-8000-000000000003',
  counter: 'ca000000-0000-4000-8000-000000000004',
  other: 'ca000000-0000-4000-8000-000000000005',
}));
function profile() {
  return {
    user: { id: fixture.user },
    permissions: ['cash.session.open'],
    effective_scopes: [{ scope_type: 'COMPANY', scope_id: fixture.company, effect: 'ALLOW' }],
    session: {
      id: 'ca000000-0000-4000-8000-000000000006',
      version_no: 1,
      context: {
        company_id: fixture.company,
        branch_id: fixture.branch as string | null,
        counter_id: fixture.counter as string | null,
        warehouse_id: null,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-cash-ui',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));

const t = cashOpeningMessages['id-ID'];
const en = cashOpeningMessages['en-US'];
const trace = 'ca000000-0000-4000-8000-000000000007';
const receipt = (amount = '0.00') => ({
  id: 'ca000000-0000-4000-8000-000000000008',
  branch_id: fixture.branch,
  counter_id: fixture.counter,
  cashier_id: fixture.user,
  document_no: 'SYNTHETIC-CASH-01',
  status: 'OPEN',
  version_no: 1,
  opened_at: '2026-11-05T00:00:00.000Z',
  opening_amount: amount,
  expected_amount_cache: amount,
  actual_amount_cache: null,
  variance_amount_cache: null,
  closed_at: null,
  closed_by: null,
  reopen_count: 0,
});
function ok(data: unknown = receipt()) {
  return new Response(
    JSON.stringify({ data, meta: { request_id: trace, server_time: '2026-11-05T00:00:00Z' } }),
    { status: 201, headers: { 'content-type': 'application/json' } },
  );
}
function rejected(status: number, approval = false, requestId = trace) {
  return new Response(
    JSON.stringify({
      error: {
        code:
          status === 403 ? 'FORBIDDEN' : status === 409 ? 'STATE_CONFLICT' : 'VALIDATION_FAILED',
        message: 'private-server-secret SQL https://private.invalid/?token=secret',
        field_errors: approval
          ? [
              {
                field: 'opening_amount',
                code: 'APPROVAL_REQUIRED',
                message: 'private-policy-secret',
              },
            ]
          : [],
      },
      meta: { request_id: requestId },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mount(enabled = true) {
  const ui = (
    <LocaleProvider>
      <LanguageSwitch />
      <CashSessionOpenForm enabled={enabled} />
    </LocaleProvider>
  );
  const view = render(ui);
  return {
    ...view,
    redraw: () =>
      view.rerender(
        <LocaleProvider>
          <LanguageSwitch />
          <CashSessionOpenForm enabled={enabled} />
        </LocaleProvider>,
      ),
  };
}
function send(amount?: string) {
  if (amount !== undefined)
    fireEvent.change(screen.getByLabelText(t.amount), { target: { value: amount } });
  fireEvent.submit(screen.getByRole('form', { name: t.form }));
}
function command(fetch: ReturnType<typeof vi.spyOn>, n: number) {
  const [url, options] = fetch.mock.calls[n]! as [string, RequestInit];
  return { url, body: String(options.body), headers: new Headers(options.headers) };
}

describe('CSH02-OPEN-01/02 decimal and receipt boundary (synthetic)', () => {
  it.each([
    ['0', '0.00'],
    ['0,5', '0.50'],
    [' 12.34 ', '12.34'],
    ['99999999999999999.99', '99999999999999999.99'],
  ])('normalizes explicit %s without monetary floating point', (raw, expected) =>
    expect(openingAmount(raw)).toBe(expected),
  );
  it.each(['', ' ', '-1', '01', '1e3', '1,000', '1.234,50', '0.001', '100000000000000000', 'NaN'])(
    'rejects invalid amount %j',
    (raw) => expect(openingAmount(raw)).toBeNull(),
  );
  it('rejects cross-owner/counter, modified money, malformed or current-state receipts', () => {
    const origin = {
      user: fixture.user,
      branch: fixture.branch,
      counter: fixture.counter,
      amount: '0.00',
    };
    expect(openingReceipt(receipt(), origin)).toEqual(receipt());
    for (const change of [
      { cashier_id: fixture.other },
      { branch_id: fixture.other },
      { counter_id: fixture.other },
      { opening_amount: '1.00' },
      { expected_amount_cache: '1.00' },
      { status: 'CLOSED' },
      { version_no: 2 },
      { actual_amount_cache: '0.00' },
      { opened_at: 'not-a-date' },
      { document_no: '' },
      { extra: 'private' },
    ])
      expect(openingReceipt({ ...receipt(), ...change }, origin)).toBeNull();
  });
  it('matches company/branch/counter ALLOW with DENY precedence, never warehouse-only', () => {
    const ctx = profile().session.context;
    for (const [scope_type, scope_id] of [
      ['COMPANY', fixture.company],
      ['BRANCH', fixture.branch],
      ['COUNTER', fixture.counter],
    ]) {
      expect(
        cashOpeningScope(ctx, [{ scope_type: scope_type!, scope_id: scope_id!, effect: 'ALLOW' }]),
      ).toBe(true);
      expect(
        cashOpeningScope(ctx, [
          { scope_type: 'COMPANY', scope_id: fixture.company, effect: 'ALLOW' },
          { scope_type: scope_type!, scope_id: scope_id!, effect: 'DENY' },
        ]),
      ).toBe(false);
    }
    expect(
      cashOpeningScope(ctx, [
        { scope_type: 'WAREHOUSE', scope_id: fixture.other, effect: 'ALLOW' },
      ]),
    ).toBe(false);
    expect(cashOpeningScope(ctx, [])).toBe(false);
  });
});

vi.mock('../app/lib/place-names', () => ({
  usePlaceNames: () => ({
    branch: () => 'Toko Pusat',
    counter: () => 'Kasir 1',
  }),
}));

describe('CSH-01 / CSH02-OPEN / BR14 inactive opening UI (mock API)', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.status = 'authenticated';
    session.accessToken = 'synthetic-cash-ui';
    session.profile = profile();
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });

  // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
  it('enables the page; the bare component stays inactive even on programmatic submit', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    const view = render(
      <LocaleProvider>
        <CashSessionOpeningPage />
      </LocaleProvider>,
    );
    expect(screen.queryByText(t.inactive)).not.toBeInTheDocument();
    view.unmount();
    fetch.mockClear();
    render(
      <LocaleProvider>
        <CashSessionOpenForm />
      </LocaleProvider>,
    );
    send('0');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('requires a typed amount, accepts Rp0 and sends only canonical fields with scoped headers', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    mount();
    expect(screen.getByLabelText(t.amount)).toHaveValue('');
    send();
    expect(screen.getByText(t.invalid)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    send('0');
    await screen.findByText(`${t.success}: SYNTHETIC-CASH-01`);
    expect(fetch).toHaveBeenCalledTimes(1);
    const req = command(fetch, 0);
    expect(req.url).toBe('/api/v1/cash-sessions');
    expect(JSON.parse(req.body)).toEqual({ counter_id: fixture.counter, opening_amount: '0.00' });
    expect(req.headers.get('X-Company-Id')).toBe(fixture.company);
    expect(req.headers.get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/);
    expect(screen.getByText(t.receiptHelp)).toBeInTheDocument();
    send();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('cash-opening')).toBeNull();
  });
  it('locks input and prevents duplicate submissions while pending, preserving amount across ID/EN', async () => {
    let finish!: (result: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    mount();
    send('99999999999999999.99');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    send();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText(en.amount)).toHaveValue('99999999999999999.99');
    expect(screen.getByLabelText(en.amount)).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => finish(ok(receipt('99999999999999999.99'))));
    await screen.findByText(`${en.success}: SYNTHETIC-CASH-01`);
  });
  it('retries an uncertain network outcome only manually with the same frozen intent and payload', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('private-network-secret'))
      .mockResolvedValueOnce(ok(receipt('12.50')));
    mount();
    send('12,5');
    await screen.findByText(t.unknown);
    expect(screen.getByLabelText(t.amount)).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(`${t.success}: SYNTHETIC-CASH-01`);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(command(fetch, 1).body).toBe(command(fetch, 0).body);
    expect(command(fetch, 1).headers.get('Idempotency-Key')).toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
    expect(screen.queryByText(/private-network-secret/)).not.toBeInTheDocument();
  });
  it('does not clear an earlier unknown intent when the next response denies permission', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('lost'))
      .mockResolvedValueOnce(rejected(403))
      .mockResolvedValueOnce(ok());
    mount();
    send('0');
    await screen.findByText(t.unknown);
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: t.retry })).toBeEnabled());
    expect(screen.getByText(t.unknown)).toBeInTheDocument();
    expect(screen.getByLabelText(t.amount)).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(`${t.success}: SYNTHETIC-CASH-01`);
    expect(
      new Set([0, 1, 2].map((n) => command(fetch, n).headers.get('Idempotency-Key'))).size,
    ).toBe(1);
  });
  it('explains approval is held without fabricating a request or claiming an active session', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(rejected(409, true));
    mount();
    send('0');
    await screen.findByText(t.approval);
    expect(screen.getByLabelText(t.amount)).toBeEnabled();
    expect(screen.queryByText(`${t.success}: SYNTHETIC-CASH-01`)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/private-policy-secret|private-server-secret/),
    ).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('keeps a failed server outcome unresolved and prevents editing even through synthetic events', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => rejected(503));
    mount();
    send('20');
    await screen.findByText(t.unknown);
    fireEvent.change(screen.getByLabelText(t.amount), { target: { value: '99' } });
    expect(screen.getByLabelText(t.amount)).toHaveValue('20');
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(command(fetch, 1).body).opening_amount).toBe('20.00');
    expect(command(fetch, 1).headers.get('Idempotency-Key')).toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
  });
  it('clears an unsubmitted drawer amount when selecting another counter', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network'));
    const view = mount();
    fireEvent.change(screen.getByLabelText(t.amount), { target: { value: '25' } });
    session.profile = {
      ...profile(),
      session: {
        ...profile().session,
        context: { ...profile().session.context, counter_id: fixture.other },
      },
    };
    view.redraw();
    expect(screen.getByLabelText(t.amount)).toHaveValue('');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('retains identical normalized intent after a definitive validation rejection, changing key only for a changed payload', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => rejected(422));
    mount();
    send('12');
    await screen.findByText(t.error);
    send('12.00');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await screen.findByText(t.error);
    send('13');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    await screen.findByText(t.error);
    expect(command(fetch, 1).headers.get('Idempotency-Key')).toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
    expect(command(fetch, 2).headers.get('Idempotency-Key')).not.toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
    expect(JSON.parse(command(fetch, 2).body).opening_amount).toBe('13.00');
  });
  it.each([403, 404])(
    'presents safe current-authority/context feedback for HTTP%s',
    async (status) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        rejected(status, false, 'secret-token-in-trace'),
      );
      mount();
      send('0');
      await screen.findByText(status === 403 ? t.forbidden : t.missing);
      expect(
        screen.queryByText(/private-server-secret|secret-token-in-trace/),
      ).not.toBeInTheDocument();
    },
  );
  it('treats an ambiguous 409 as unresolved, keeping the original command locked', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => rejected(409));
    mount();
    send('0');
    await screen.findByText(t.conflict);
    expect(screen.getByText(t.unknown)).toBeInTheDocument();
    expect(screen.getByLabelText(t.amount)).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(command(fetch, 1).headers.get('Idempotency-Key')).toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
  });
  it('withholds malformed success and retries the same intent rather than inventing a new opening', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(ok({ ...receipt(), counter_id: fixture.other }))
      .mockResolvedValueOnce(ok());
    mount();
    send('0');
    await screen.findByText(t.unknown);
    expect(screen.queryByText(/SYNTHETIC-CASH-01/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(`${t.success}: SYNTHETIC-CASH-01`);
    expect(command(fetch, 1).body).toBe(command(fetch, 0).body);
    expect(command(fetch, 1).headers.get('Idempotency-Key')).toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
  });
  it('ignores a late success in a different counter and recovers the same intent on return', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce(ok());
    const view = mount();
    send('0');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    session.profile = {
      ...profile(),
      session: {
        ...profile().session,
        context: { ...profile().session.context, counter_id: fixture.other },
      },
    };
    view.redraw();
    await act(async () => finish(ok()));
    expect(screen.getByText(t.changed)).toBeInTheDocument();
    expect(screen.queryByText(/SYNTHETIC-CASH-01/)).not.toBeInTheDocument();
    send();
    expect(fetch).toHaveBeenCalledTimes(1);
    session.profile = profile();
    view.redraw();
    await userEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(`${t.success}: SYNTHETIC-CASH-01`);
    expect(command(fetch, 1).headers.get('Idempotency-Key')).toBe(
      command(fetch, 0).headers.get('Idempotency-Key'),
    );
  });
  it('hides completion after permission revocation, preserving the unresolved intent for restored authority', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const view = mount();
    send('0');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    session.profile = { ...profile(), permissions: [] };
    view.redraw();
    await act(async () => finish(ok()));
    expect(screen.queryByText(/SYNTHETIC-CASH-01/)).not.toBeInTheDocument();
    expect(screen.getByLabelText(t.amount)).toBeDisabled();
    session.profile = profile();
    view.redraw();
    expect(screen.getByText(t.unknown)).toBeInTheDocument();
  });
  it('discards a prior principal display and ignores its late result after actor/company change', async () => {
    let finish!: (response: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const view = mount();
    send('0');
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    session.profile = { ...profile(), user: { id: fixture.other } };
    view.redraw();
    await act(async () => finish(ok()));
    expect(screen.getByLabelText(t.amount)).toHaveValue('');
    expect(screen.queryByText(/SYNTHETIC-CASH-01/)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each(['permission', 'branch', 'counter', 'deny', 'warehouse'])(
    'does not send under invalid %s authority/context',
    (kind) => {
      const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected network'));
      if (kind === 'permission') session.profile.permissions = [];
      if (kind === 'branch') session.profile.session.context.branch_id = null;
      if (kind === 'counter') session.profile.session.context.counter_id = null;
      if (kind === 'deny')
        session.profile.effective_scopes.push({
          scope_type: 'COUNTER',
          scope_id: fixture.counter,
          effect: 'DENY',
        });
      if (kind === 'warehouse')
        session.profile.effective_scopes = [
          { scope_type: 'WAREHOUSE', scope_id: fixture.other, effect: 'ALLOW' },
        ];
      mount();
      send('0');
      expect(fetch).not.toHaveBeenCalled();
      expect(screen.getByLabelText(t.amount)).toBeDisabled();
    },
  );
});
