// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { PaymentMethodNameEditor } from '../app/master/payment-methods/payment-method-name-editor';
import { nameCorrectionMessages } from '../app/master/payment-methods/payment-method-name-i18n';
import { correctPaymentMethodName } from '../app/master/payment-methods/payment-method-name-api';
import { LocaleProvider, LanguageSwitch } from '../app/lib/i18n';
import type { PaymentMethod } from '../app/master/payment-methods/payment-method-api';
import { PaymentMethodDetail } from '../app/master/payment-methods/payment-method-workspace';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
const detailSession = vi.hoisted(() => ({
  permissions: ['master.payment_method.read', 'master.payment_method.update'],
}));
vi.mock('../app/providers', () => ({
  useSession: () => ({
    status: 'authenticated',
    accessToken: 'synthetic-token',
    profile: {
      user: { id: 'df000000-0000-4000-8000-000000000003' },
      roles: [],
      permissions: detailSession.permissions,
      effective_scopes: [
        {
          scope_type: 'COMPANY',
          scope_id: 'df000000-0000-4000-8000-000000000002',
          effect: 'ALLOW',
        },
      ],
      session: {
        id: 'df000000-0000-4000-8000-000000000004',
        context: {
          company_id: 'df000000-0000-4000-8000-000000000002',
          branch_id: null,
          warehouse_id: null,
          counter_id: null,
        },
      },
    },
  }),
}));
const id = (n: number) => `df000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row: PaymentMethod = {
  id: id(1),
  company_id: id(2),
  code: 'CASH',
  name: 'Tunia toko',
  method_type: 'CASH',
  requires_reference: false,
  creates_receivable: false,
  creates_deposit: false,
  settlement_account_code: null,
  active: true,
  version_no: 7,
};
const t = nameCorrectionMessages['id-ID'],
  en = nameCorrectionMessages['en-US'];
function ok(data: unknown = { id: id(1), name: 'Tunai toko', version_no: 8 }) {
  return new Response(
    JSON.stringify({ data, meta: { request_id: id(3), server_time: '2026-11-07T00:00:00Z' } }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}
function fail(status: number, code = 'DEPENDENCY_UNAVAILABLE', approval = false) {
  return new Response(
    JSON.stringify({
      error: {
        code,
        message: 'private internal diagnostic',
        field_errors: approval
          ? [{ field: 'name', code: 'APPROVAL_REQUIRED', message: 'private policy' }]
          : [],
      },
      meta: { request_id: id(3) },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mount() {
  let props = {
    canReadApproval: false,
    record: row as PaymentMethod | null,
    enabled: true,
    allowed: true,
    busy: false,
    frame: 'original-authority',
    accessToken: 'synthetic-token' as string | null,
    companyId: id(2),
    onReload: vi.fn<() => Promise<unknown>>().mockResolvedValue(undefined),
  };
  const tree = () => (
    <LocaleProvider>
      <LanguageSwitch />
      <PaymentMethodNameEditor {...props} />
    </LocaleProvider>
  );
  const view = render(tree());
  return {
    props,
    redraw: (patch: Partial<typeof props>) => {
      props = { ...props, ...patch };
      view.rerender(tree());
    },
  };
}
function edit() {
  fireEvent.click(screen.getByRole('button', { name: t.edit }));
  fireEvent.change(screen.getByLabelText(t.name), { target: { value: 'Tunai toko' } });
  fireEvent.change(screen.getByLabelText(t.reason), { target: { value: 'Koreksi salah ketik' } });
  fireEvent.click(screen.getByRole('checkbox', { name: t.confirm }));
}
const submit = () => fireEvent.submit(screen.getByRole('form', { name: t.edit }));
beforeEach(() => {
  localStorage.clear();
  detailSession.permissions = ['master.payment_method.read', 'master.payment_method.update'];
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('Display name correction UI — mocked HTTP only, no browser/server', () => {
  for (const update of [true, false])
    it('binds editor to canonical detail with update permission = ' + update, async () => {
      if (!update) detailSession.permissions = ['master.payment_method.read'];
      let saved = false;
      const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
        if (options?.method === 'PATCH') {
          saved = true;
          return ok();
        }
        return new Response(
          JSON.stringify({
            data: saved ? { ...row, name: 'Tunai toko', version_no: 8 } : row,
            meta: {
              request_id: id(3),
              server_time: '2026-11-07T00:00:00Z',
              data_as_of: '2026-11-07T00:00:00Z',
              freshness_status: 'CURRENT',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      });
      const q = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      try {
        render(
          <QueryClientProvider client={q}>
            <LocaleProvider>
              <PaymentMethodDetail enabled id={row.id} />
            </LocaleProvider>
          </QueryClientProvider>,
        );
        await screen.findByRole('heading', { name: 'CASH — Tunia toko' });
        if (update) {
          edit();
          submit();
          await screen.findByText(t.saved);
          await screen.findByRole('heading', { name: 'CASH — Tunai toko' });
          expect(fetch.mock.calls.filter((c) => c[1]?.method === 'PATCH')).toHaveLength(1);
        } else {
          expect(screen.queryByRole('button', { name: t.edit })).not.toBeInTheDocument();
          expect(fetch.mock.calls.every((c) => c[1]?.method === 'GET')).toBe(true);
        }
      } finally {
        cleanup();
        q.clear();
      }
    });
  it('sends only name/comment/attestation/version with stable key and If-Match, then confirms receipt', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok()),
      f = mount();
    edit();
    submit();
    await screen.findByText(t.saved);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]![0])).toBe('/api/v1/payment-methods/' + row.id);
    const request = fetch.mock.calls[0]![1]!;
    expect(request.method).toBe('PATCH');
    expect(JSON.parse(String(request.body))).toEqual({
      name: 'Tunai toko',
      comment: 'Koreksi salah ketik',
      meaning_unchanged: true,
      expected_version: 7,
    });
    expect(new Headers(request.headers).get('if-match')).toBe('"v7"');
    expect(new Headers(request.headers).get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(f.props.onReload).toHaveBeenCalledTimes(1);
  });
  it('requires explicit unchanged-meaning confirmation and nonblank reason', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch'),
      f = mount();
    edit();
    fireEvent.click(screen.getByRole('checkbox', { name: t.confirm }));
    submit();
    expect(screen.getByText(t.invalid)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(f.props.onReload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: t.confirm }));
    fireEvent.change(screen.getByLabelText(t.reason), { target: { value: ' ' } });
    submit();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('retains original key/body/version after unknown outcome and never rereads before explicit retry', async () => {
    const fetch = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(fail(503))
        .mockResolvedValueOnce(ok()),
      f = mount();
    edit();
    submit();
    await screen.findByText(t.unknown);
    expect(screen.getByLabelText(t.name)).toBeDisabled();
    expect(screen.getByRole('button', { name: t.cancel })).toBeDisabled();
    expect(f.props.onReload).not.toHaveBeenCalled();
    f.redraw({ record: { ...row, version_no: 8 } });
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.saved);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]![1]).toEqual(fetch.mock.calls[0]![1]);
  });
  it('guards double submission while one original command is in flight', async () => {
    let resolve!: (r: Response) => void;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    mount();
    edit();
    submit();
    submit();
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => resolve(ok()));
    await screen.findByText(t.saved);
  });
  it('holds unknown intent on authority/context change, masks old draft, and never creates a replacement', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(fail(503)),
      f = mount();
    edit();
    submit();
    await screen.findByText(t.unknown);
    f.redraw({ frame: 'other-company', companyId: id(9), record: null });
    expect(screen.getByText(t.blocked)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Tunai toko')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    f.redraw({ frame: 'original-authority', companyId: id(2), record: row });
    expect(screen.getByRole('button', { name: t.retry })).toBeInTheDocument();
  });
  it('does not discard earlier unknown intent when its retry is now forbidden', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(fail(403, 'FORBIDDEN'));
    mount();
    edit();
    submit();
    await screen.findByText(t.unknown);
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.blocked);
    expect(screen.getByRole('button', { name: t.cancel })).toBeDisabled();
    expect(screen.getByLabelText(t.name)).toBeDisabled();
  });
  it('blocks approval-required correction, shows safe ID/EN feedback and preserves request tracing', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(fail(409, 'STATE_CONFLICT', true));
    mount();
    edit();
    submit();
    await screen.findByText(t.approval);
    expect(screen.getByRole('button', { name: t.save })).toBeDisabled();
    expect(screen.getByText(new RegExp(id(3)))).toBeInTheDocument();
    expect(screen.queryByText(/private internal/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en-US' } });
    expect(screen.getByText(en.approval)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('requires explicit refresh/review after OCC conflict; no automatic changed-version resubmit', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(fail(409, 'VERSION_CONFLICT')),
      f = mount();
    edit();
    submit();
    await screen.findByText(t.conflict);
    expect(screen.getByRole('button', { name: t.save })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: t.refresh }));
    await waitFor(() => expect(f.props.onReload).toHaveBeenCalledTimes(1));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('blocks submit when canonical record changes during editing', () => {
    const fetch = vi.spyOn(globalThis, 'fetch'),
      f = mount();
    edit();
    f.redraw({ record: { ...row, version_no: 9 } });
    submit();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByText(t.conflict)).toBeInTheDocument();
  });
  it('preserves input and confirmation when locale changes, without fetch', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    edit();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en-US' } });
    expect(screen.getByText(en.help)).toBeInTheDocument();
    expect(screen.getByLabelText(en.name)).toHaveValue('Tunai toko');
    expect(screen.getByLabelText(en.reason)).toHaveValue('Koreksi salah ketik');
    expect(screen.getByRole('checkbox', { name: en.confirm })).toBeChecked();
    expect(fetch).not.toHaveBeenCalled();
  });
  for (const state of ['disabled', 'denied', 'busy', 'missing'] as const)
    it('prevents mutation when ' + state, () => {
      const fetch = vi.spyOn(globalThis, 'fetch'),
        f = mount();
      f.redraw(
        state === 'disabled'
          ? { enabled: false }
          : state === 'denied'
            ? { allowed: false }
            : state === 'busy'
              ? { busy: true }
              : { record: null },
      );
      const button = screen.queryByRole('button', { name: t.edit });
      if (button) expect(button).toBeDisabled();
      expect(fetch).not.toHaveBeenCalled();
    });
  for (const invalid of [
    { id: id(9), name: 'Tunai toko', version_no: 8 },
    { id: id(1), name: 'Different meaning', version_no: 8 },
    { id: id(1), name: 'Tunai toko', version_no: 7 },
  ])
    it('treats malformed/mismatched receipt as uncertain ' + JSON.stringify(invalid), async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(ok(invalid));
      mount();
      edit();
      submit();
      await screen.findByText(t.unknown);
      expect(screen.getByRole('button', { name: t.retry })).toBeInTheDocument();
    });
  it('strict client DTO rejects behavior fields before any request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(
      correctPaymentMethodName(
        { accessToken: 'synthetic', companyId: row.company_id },
        row.id,
        id(10),
        {
          name: 'Tunai toko',
          comment: 'Correction',
          expected_version: 7,
          meaning_unchanged: true,
          active: false,
        } as never,
      ),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

const queuedReceipt = {
  method_id: row.id,
  subject_version_no: 7,
  approval_request_id: id(50),
  document_no: 'APR-SYNTHETIC',
  status: 'PENDING',
  version_no: 1,
};
async function heldCorrection() {
  edit();
  submit();
  await screen.findByText(t.approval);
}
describe('Explicit F0-B name proposal UI — fetch mocked, no server', () => {
  for (const canReadApproval of [false, true])
    it(
      'submits explicit proposal, never claims name activation; approval link permission = ' +
        canReadApproval,
      async () => {
        const fetch = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT', true))
            .mockResolvedValueOnce(ok(queuedReceipt)),
          f = mount();
        f.redraw({ canReadApproval });
        await heldCorrection();
        expect(fetch).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: t.propose }));
        await screen.findByText(t.queued);
        expect(screen.queryByText(t.saved)).not.toBeInTheDocument();
        expect(f.props.onReload).not.toHaveBeenCalled();
        expect(String(fetch.mock.calls[1]![0])).toBe(
          '/api/v1/payment-methods/' + row.id + '/name-correction-requests',
        );
        const request = fetch.mock.calls[1]![1]!;
        expect(request.method).toBe('POST');
        expect(JSON.parse(String(request.body))).toMatchObject({
          expected_version: 7,
          meaning_unchanged: true,
          supersedes_approval_request_id: null,
        });
        expect(new Headers(request.headers).get('idempotency-key')).not.toBe(
          new Headers(fetch.mock.calls[0]![1]!.headers).get('idempotency-key'),
        );
        if (canReadApproval)
          expect(screen.getByRole('link', { name: t.openApproval })).toHaveAttribute(
            'href',
            '/approvals/' + id(50),
          );
        else expect(screen.queryByRole('link')).not.toBeInTheDocument();
      },
    );
  it('retries unknown proposal with original POST/path/key/body/version and parent, never falling back to PATCH', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT', true))
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(ok(queuedReceipt));
    mount();
    await heldCorrection();
    fireEvent.change(screen.getByLabelText(t.supersedes), { target: { value: id(60) } });
    fireEvent.click(screen.getByRole('button', { name: t.propose }));
    await screen.findByText(t.unknown);
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.queued);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2]![0]).toEqual(fetch.mock.calls[1]![0]);
    expect(fetch.mock.calls[2]![1]).toEqual(fetch.mock.calls[1]![1]);
    expect(JSON.parse(String(fetch.mock.calls[2]![1]!.body)).supersedes_approval_request_id).toBe(
      id(60),
    );
  });
  it('lets operator correct an invalid supersedes ID without sending a replacement PATCH', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT', true))
      .mockResolvedValueOnce(ok(queuedReceipt));
    mount();
    await heldCorrection();
    fireEvent.change(screen.getByLabelText(t.supersedes), { target: { value: 'bad-parent' } });
    fireEvent.click(screen.getByRole('button', { name: t.propose }));
    expect(screen.getByText(t.invalid)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: t.save })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t.supersedes), { target: { value: id(60) } });
    fireEvent.click(screen.getByRole('button', { name: t.propose }));
    await screen.findByText(t.queued);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('missing or unsupported policy remains a failure, never a queued or saved claim', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT', true))
      .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT'));
    mount();
    await heldCorrection();
    fireEvent.click(screen.getByRole('button', { name: t.propose }));
    await screen.findByText(t.proposalError);
    expect(screen.queryByText(t.queued)).not.toBeInTheDocument();
    expect(screen.queryByText(t.saved)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('keeps malformed queued receipt unknown and retains proposal mode', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT', true))
      .mockResolvedValueOnce(ok({ ...queuedReceipt, subject_version_no: 8 }))
      .mockResolvedValueOnce(ok(queuedReceipt));
    mount();
    await heldCorrection();
    fireEvent.click(screen.getByRole('button', { name: t.propose }));
    await screen.findByText(t.unknown);
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await screen.findByText(t.queued);
    expect(fetch.mock.calls[2]![1]).toEqual(fetch.mock.calls[1]![1]);
  });
  it('masks queued receipt after authority boundary change', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(fail(409, 'STATE_CONFLICT', true))
      .mockResolvedValueOnce(ok(queuedReceipt));
    const f = mount();
    await heldCorrection();
    fireEvent.click(screen.getByRole('button', { name: t.propose }));
    await screen.findByText(t.queued);
    f.redraw({ frame: 'other-company', allowed: false });
    expect(screen.queryByText(/APR-SYNTHETIC/)).not.toBeInTheDocument();
    expect(screen.getByText(t.blocked)).toBeInTheDocument();
  });
});
