// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ReceiptNumberingForm } from '../app/payments/configuration/receipt-numbering/receipt-numbering-form';
import Page from '../app/payments/configuration/receipt-numbering/page';
import {
  emptySequenceDraft,
  sequenceDraftBody,
  queuedSchema,
} from '../app/payments/configuration/receipt-numbering/receipt-numbering-api';
import { numberingMessages } from '../app/payments/configuration/receipt-numbering/receipt-numbering-i18n';
import { LocaleProvider, LanguageSwitch } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const ids = vi.hoisted(() => ({
  company: 'da000000-0000-4000-8000-000000000001',
  user: 'da000000-0000-4000-8000-000000000002',
  session: 'da000000-0000-4000-8000-000000000003',
  branch: 'da000000-0000-4000-8000-000000000004',
  counter: 'da000000-0000-4000-8000-000000000005',
  config: 'da000000-0000-4000-8000-000000000006',
  approval: 'da000000-0000-4000-8000-000000000007',
  other: 'da000000-0000-4000-8000-000000000008',
}));
function profile() {
  return {
    user: { id: ids.user },
    permissions: ['admin.document_sequence.create', 'approval.request.read'],
    effective_scopes: [
      { scope_type: 'COMPANY', scope_id: ids.company, effect: 'ALLOW' as 'ALLOW' | 'DENY' },
    ],
    session: {
      id: ids.session,
      version_no: 1,
      context: {
        company_id: ids.company,
        branch_id: ids.branch as string | null,
        warehouse_id: null,
        counter_id: ids.counter,
      },
    },
  };
}
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-numbering-only',
  profile: {} as ReturnType<typeof profile>,
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
const t = numberingMessages['id-ID'],
  en = numberingMessages['en-US'];
const draft = () => ({
  document: 'PAYMENT_RECEIPT' as const,
  template: 'PAY-{BR}-{PERIOD}-{SEQ}',
  period: 'YYYYMM',
  from: '2026-11-07T08:00',
  until: '',
  noEnd: true,
});
const queued = () => ({
  configuration_id: ids.config,
  approval_request_id: ids.approval,
  document_no: 'APR-01',
  status: 'PENDING',
  version_no: 1,
});
function ok(data: unknown = queued()) {
  return new Response(
    JSON.stringify({ data, meta: { request_id: ids.other, server_time: '2026-11-07T00:00:00Z' } }),
    { status: 201, headers: { 'content-type': 'application/json' } },
  );
}
function fail(status: number) {
  return new Response(
    JSON.stringify({
      error: {
        code:
          status === 409
            ? 'STATE_CONFLICT'
            : status === 403
              ? 'FORBIDDEN'
              : status === 422
                ? 'VALIDATION_FAILED'
                : 'DEPENDENCY_UNAVAILABLE',
        message: 'private SQL token=hidden',
        field_errors: [],
      },
      meta: { request_id: ids.other },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mount(page = false) {
  const tree = () => (
    <LocaleProvider>
      <LanguageSwitch />
      {page ? <Page /> : <ReceiptNumberingForm enabled />}
    </LocaleProvider>
  );
  const v = render(tree());
  return { ...v, redraw: () => v.rerender(tree()) };
}
function fill() {
  const d = draft();
  for (const [label, value] of [
    [t.template, d.template],
    [t.from, d.from],
  ] as const)
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.change(screen.getByLabelText(t.period), { target: { value: d.period } });
  fireEvent.click(screen.getByLabelText(t.noEnd));
}
function send() {
  fireEvent.submit(screen.getByRole('form', { name: t.form }));
}
type FetchCalls = { mock: { calls: readonly (readonly unknown[])[] } };
function command(fetch: FetchCalls, index: number) {
  const [url, raw] = fetch.mock.calls[index]!;
  const options = raw as RequestInit;
  return {
    url: String(url),
    key: new Headers(options.headers).get('Idempotency-Key'),
    body: JSON.parse(String(options.body)),
    method: options.method,
  };
}
beforeEach(() => {
  localStorage.clear();
  session.profile = profile();
  session.status = 'authenticated';
  bindAuthenticatedApiSession(session);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('Receipt numbering proposal — source/pure + mocked HTTP/jsdom only', () => {
  it('requires explicit template/period/dates, preserves text and uses UTC without default policy', () => {
    expect(sequenceDraftBody({ ...emptySequenceDraft }, ids.branch)).toBeNull();
    const body = sequenceDraftBody(draft(), ids.branch)!;
    expect(body).toEqual({
      branch_id: ids.branch,
      prefix_template: draft().template,
      period_pattern: 'YYYYMM',
      effective_from: '2026-11-07T08:00:00.000Z',
      effective_to: null,
    });
    expect(Object.isFrozen(body)).toBe(true);
    expect(
      sequenceDraftBody({ ...draft(), template: ' {SEQ} ', period: 'NONE' }, ids.branch)
        ?.prefix_template,
    ).toBe(' {SEQ} ');
  });
  for (const delta of [
    { period: '' },
    { template: '{UNSUPPORTED}-{SEQ}' },
    { template: 'literal' },
    { template: '{SEQ}-{SEQ:4}' },
    { template: 'X-{SEQ:20}' },
    { template: '{SEQ}', period: 'YYYY' },
    { template: 'X'.repeat(65) + '{SEQ}' },
    { from: '2026-02-30T00:00' },
    { noEnd: false, until: '' },
    { noEnd: false, until: '2026-11-07T07:59' },
  ])
    it('rejects invalid explicit configuration ' + JSON.stringify(delta), () => {
      expect(sequenceDraftBody({ ...draft(), ...delta }, ids.branch)).toBeNull();
    });
  // SETUP-01: {SEQ:n} is allowed and non-receipt documents carry an explicit document_type.
  it('accepts {SEQ:4} and sends document_type only for non-receipt documents', () => {
    expect(
      sequenceDraftBody({ ...draft(), template: 'KW/{BR}/{PERIOD}/{SEQ:4}' }, ids.branch),
    ).not.toHaveProperty('document_type');
    expect(
      sequenceDraftBody(
        { ...draft(), document: 'CASH_SESSION', template: 'KAS/{BR}/{PERIOD}/{SEQ:4}' },
        ids.branch,
      ),
    ).toMatchObject({
      document_type: 'CASH_SESSION',
      prefix_template: 'KAS/{BR}/{PERIOD}/{SEQ:4}',
    });
  });
  it('accepts explicit end and exact boundary while server retains final authority', () => {
    expect(
      sequenceDraftBody({ ...draft(), noEnd: false, until: '2026-11-07T08:01' }, ids.branch)
        ?.effective_to,
    ).toBe('2026-11-07T08:01:00.000Z');
    expect(sequenceDraftBody(draft(), 'not-a-branch')).toBeNull();
    expect(queuedSchema.safeParse({ ...queued(), status: 'APPROVED' }).success).toBe(false);
  });
  // SIP-06a (Owner 2026-11-14): the real route is enabled; the bare component still defaults off.
  it('real route is enabled and sends nothing before the form is filled', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount(true);
    expect(screen.queryByText(t.inactive)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('submits branch-scoped proposal only and links to original approval receipt', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    mount();
    fill();
    send();
    await screen.findByText(t.saved);
    const c = command(fetch, 0);
    expect(c.url).toBe('/api/v1/document-sequences/creation-requests');
    expect(c.method).toBe('POST');
    expect(c.body).toEqual(sequenceDraftBody(draft(), ids.branch));
    expect(c.key).toBeTruthy();
    expect(c.body).not.toHaveProperty('active');
    expect(c.body).not.toHaveProperty('approver');
    expect(c.body).not.toHaveProperty('company_id');
    expect(screen.getByRole('link', { name: t.open })).toHaveAttribute(
      'href',
      '/approvals/' + ids.approval,
    );
    expect(screen.getByText(t.original)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('initial validation preserves input and does not submit an incomplete proposal', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    fireEvent.change(screen.getByLabelText(t.template), { target: { value: 'PAY-{SEQ}' } });
    send();
    expect(screen.getByText(t.validation)).toBeInTheDocument();
    expect(screen.getByLabelText(t.template)).toHaveValue('PAY-{SEQ}');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('prevents double submit while the request is pending', async () => {
    let resolve: (r: Response) => void = () => {};
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    mount();
    fill();
    send();
    send();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: t.submit })).toBeDisabled();
    await act(async () => resolve(ok()));
    await screen.findByText(t.saved);
  });
  for (const mode of ['network', '503', 'invalid-201'])
    it('keeps immutable original key/payload after ' + mode, async () => {
      const fetch = vi.spyOn(globalThis, 'fetch');
      if (mode === 'network') fetch.mockRejectedValueOnce(Error('transport unknown'));
      else
        fetch.mockResolvedValueOnce(
          mode === '503' ? fail(503) : ok({ ...queued(), status: 'APPROVED' }),
        );
      fetch.mockResolvedValue(ok());
      mount();
      fill();
      send();
      await screen.findByText(t.unknown);
      const first = command(fetch, 0);
      expect(screen.getByLabelText(t.template)).toBeDisabled();
      fireEvent.change(screen.getByLabelText(t.template), { target: { value: 'MUTATED-{SEQ}' } });
      fireEvent.click(screen.getByRole('button', { name: t.retry }));
      await screen.findByText(t.saved);
      expect(command(fetch, 1)).toEqual(first);
    });
  it('does not discard original unknown intent after a later definite failure', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(Error('unknown'))
      .mockResolvedValueOnce(fail(409))
      .mockResolvedValue(ok());
    mount();
    fill();
    send();
    await screen.findByText(t.unknown);
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await screen.findByText(t.unknown);
    expect(screen.getByLabelText(t.template)).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.saved);
    expect(command(fetch, 2)).toEqual(command(fetch, 0));
  });
  it('known conflict can be corrected as a new intent with new key; no raw message', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(409))
      .mockResolvedValue(ok());
    mount();
    fill();
    send();
    await screen.findByText(new RegExp(t.conflict));
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t.template), {
      target: { value: 'FIX-{BR}-{PERIOD}-{SEQ}' },
    });
    send();
    await screen.findByText(t.saved);
    expect(command(fetch, 1).key).not.toBe(command(fetch, 0).key);
    expect(command(fetch, 1).body.prefix_template).toBe('FIX-{BR}-{PERIOD}-{SEQ}');
  });
  it('missing maker permission, missing branch or DENY prevents sending', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    session.profile.permissions = [];
    const view = mount();
    send();
    expect(fetch).not.toHaveBeenCalled();
    session.profile = profile();
    session.profile.session.context.branch_id = null;
    view.redraw();
    send();
    expect(fetch).not.toHaveBeenCalled();
    session.profile = profile();
    session.profile.effective_scopes.push({
      scope_type: 'BRANCH',
      scope_id: ids.branch,
      effect: 'DENY',
    });
    view.redraw();
    send();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('authoritative 403 blocks another request even if profile permission is stale', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(fail(403));
    mount();
    fill();
    send();
    await waitFor(() => expect(screen.getByRole('button', { name: t.submit })).toBeDisabled());
    await screen.findAllByText(t.forbidden);
    send();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText(new RegExp('request_id=' + ids.other))).toBeInTheDocument();
    expect(screen.queryByText(/private SQL/)).not.toBeInTheDocument();
  });
  it('late success after scope/permission drift is withheld and same intent remains retryable', async () => {
    let resolve: (r: Response) => void = () => {};
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      )
      .mockResolvedValue(ok());
    const view = mount();
    fill();
    send();
    const initial = command(fetch, 0);
    session.profile = { ...profile(), permissions: ['admin.document_sequence.create'] };
    view.redraw();
    await act(async () => resolve(ok()));
    await screen.findByText(t.unknown);
    expect(screen.queryByText(t.saved)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.saved);
    expect(command(fetch, 1)).toEqual(initial);
    expect(screen.queryByRole('link', { name: t.open })).not.toBeInTheDocument();
    expect(screen.getByText(t.noRead)).toBeInTheDocument();
  });
  it('context change holds unresolved command; returning uses its original branch/key', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(Error('unknown'))
      .mockResolvedValue(ok());
    const view = mount();
    fill();
    send();
    await screen.findByText(t.unknown);
    const first = command(fetch, 0);
    const next = profile();
    next.session.context.branch_id = ids.other;
    session.profile = next;
    view.redraw();
    expect(screen.getByText(t.held)).toBeInTheDocument();
    expect(screen.getByLabelText(t.template)).toHaveValue('');
    send();
    expect(fetch).toHaveBeenCalledTimes(1);
    session.profile = profile();
    view.redraw();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.saved);
    expect(command(fetch, 1)).toEqual(first);
  });
  it('new session hides and holds the unresolved request instead of sending a replacement', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unknown'));
    const view = mount();
    fill();
    send();
    await screen.findByText(t.unknown);
    session.profile = { ...profile(), session: { ...profile().session, id: ids.other } };
    view.redraw();
    expect(screen.getByText(t.held)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.retry })).not.toBeInTheDocument();
    send();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('language switch preserves explicit draft and does not request data', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    fill();
    fireEvent.change(screen.getByLabelText('Bahasa'), { target: { value: 'en-US' } });
    expect(screen.getByLabelText(en.template)).toHaveValue(draft().template);
    expect(screen.getByLabelText(en.period)).toHaveValue('YYYYMM');
    expect(screen.getByLabelText(en.noEnd)).toBeChecked();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('known successful submission stays an original receipt after context change, then a blank reset is allowed', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok());
    const view = mount();
    fill();
    send();
    await screen.findByText(t.saved);
    const next = profile();
    next.session.context.branch_id = ids.other;
    session.profile = next;
    view.redraw();
    expect(screen.queryByText('APR-01')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: t.reset }));
    expect(screen.getByLabelText(t.template)).toHaveValue('');
    expect(screen.getByLabelText(t.period)).toHaveValue('');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('enables the page because backend modules follow SIP-06a registration', () => {
    // SIP-06a (Owner 2026-11-14): payment modules are registered behind the sales activation.
    const app = readFileSync('apps/api/src/app.module.ts', 'utf8');
    expect(app).toMatch(/PaymentConfigurationModule/);
    const page = readFileSync(
      'apps/operations-web/app/payments/configuration/receipt-numbering/page.tsx',
      'utf8',
    );
    expect(page).toMatch(/<ReceiptNumberingForm enabled \/>/);
  });
});
