// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReasonCodeCreateForm } from '../app/admin/reason-codes/reason-code-create-form';
import ReasonCodesPage from '../app/admin/reason-codes/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-create-token',
  profile: {
    permissions: ['admin.reason_code.read', 'admin.reason_code.create'],
    user: { id: 'ea000000-0000-4000-8000-000000000001' },
    session: {
      id: 'ea000000-0000-4000-8000-000000000002',
      idle_expires_at: '2026-11-03T00:00:00Z',
      context: { company_id: 'ea000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const body = {
  module: 'SYNTHETIC_MODULE',
  code: 'SYNTHETIC_CODE',
  name: 'Synthetic reason',
  requires_note: true,
  requires_attachment: false,
};
const receipt = {
  id: 'ea000000-0000-4000-8000-000000000004',
  module: body.module,
  code: body.code,
  version_no: 1,
};
const response = (data: unknown, status = 201) =>
  new Response(
    JSON.stringify({
      data,
      meta: { request_id: 'synthetic-trace', server_time: '2026-11-02T18:00:00Z' },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
function failure(code: string, status = 409) {
  return new Response(
    JSON.stringify({
      error: {
        code: 'STATE_CONFLICT',
        message: 'private internal details',
        field_errors: [{ field: 'code', code, message: 'private condition' }],
      },
      meta: { request_id: 'synthetic-trace' },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function mount(onCreated = vi.fn()) {
  return {
    ...render(
      <LocaleProvider>
        <LanguageSwitch />
        <ReasonCodeCreateForm onCreated={onCreated} />
      </LocaleProvider>,
    ),
    onCreated,
  };
}
async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByText('Tambah kode alasan baru', { selector: 'summary *' }));
  const form = within(screen.getByRole('form', { name: 'Pendaftaran kode alasan' }));
  await user.type(form.getByLabelText('Dipakai untuk (modul)'), body.module);
  await user.type(form.getByLabelText('Kode'), body.code);
  await user.type(form.getByLabelText('Nama'), body.name);
  await user.selectOptions(form.getByLabelText('Catatan wajib'), 'yes');
  await user.selectOptions(form.getByLabelText('Lampiran wajib'), 'no');
}
describe('PRD-ADM canonical new reason definition UI (synthetic)', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['admin.reason_code.read', 'admin.reason_code.create'];
    session.profile.session.idle_expires_at = '2026-11-03T00:00:00Z';
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });
  it('requires both choices explicitly, sends one immutable intent while pending and preserves it across locale changes', async () => {
    let finish: ((r: Response) => void) | undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((r) => {
          finish = r;
        }),
    );
    const user = userEvent.setup();
    const view = mount();
    fireEvent.submit(screen.getByRole('form', { name: 'Pendaftaran kode alasan' }));
    expect(fetch).not.toHaveBeenCalled();
    await screen.findByRole('alert');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.submit(screen.getByRole('form', { name: 'Pendaftaran kode alasan' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Name')).toHaveValue(body.name);
    expect(screen.getByLabelText('Name')).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual(body);
    await act(async () => {
      finish?.(response(receipt));
    });
    await screen.findByText(/Reason code saved:/);
    expect(view.onCreated).toHaveBeenCalledWith(receipt);
  });
  it('preserves an unknown intent through session-expiry refresh in the product page, with the exact key/body on explicit retry', async () => {
    let posts = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (init?.method !== 'POST')
        return String(input).includes(`/${receipt.id}`)
          ? response({ ...receipt, ...body, active: true }, 200)
          : response([], 200);
      if (++posts === 1) throw new TypeError('synthetic uncertain transport');
      return response(receipt);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const tree = () => (
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <ReasonCodesPage />
        </LocaleProvider>
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    const view = render(tree());
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText(/Hasil belum diketahui/);
    session.profile.session.idle_expires_at = '2026-11-04T00:00:00Z';
    view.rerender(tree());
    expect(screen.getByText(/Hasil belum diketahui/)).toBeVisible();
    expect(
      within(screen.getByRole('form', { name: 'Pendaftaran kode alasan' })).getByLabelText('Nama'),
    ).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Ulangi intent yang sama' }));
    await screen.findByText(/Kode alasan tersimpan:/);
    await screen.findByRole('heading', { name: `${body.name}` });
    const requests = fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(requests).toHaveLength(2);
    expect(requests[0]![1]!.body).toBe(requests[1]![1]!.body);
    expect(new Headers(requests[0]![1]!.headers).get('Idempotency-Key')).toBe(
      new Headers(requests[1]![1]!.headers).get('Idempotency-Key'),
    );
  });
  it('withholds approval/duplicate results safely and keeps a committed receipt successful even when refreshing the view throws', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(failure('APPROVAL_REQUIRED'))
      .mockResolvedValueOnce(failure('NOT_AVAILABLE'))
      .mockResolvedValueOnce(response(receipt));
    const user = userEvent.setup();
    mount(
      vi.fn(() => {
        throw new Error('synthetic refresh failure');
      }),
    );
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText(/Pembuatan ditahan oleh aturan/);
    expect(screen.queryByText('private internal details')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText('Kombinasi modul dan kode tidak tersedia.');
    expect(screen.getByLabelText('Nama')).toHaveValue(body.name);
    const keys = fetch.mock.calls.map(([, init]) =>
      new Headers(init?.headers).get('Idempotency-Key'),
    );
    expect(keys[0]).not.toBe(keys[1]);
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText(/Kode alasan tersimpan:/);
    await screen.findByText(/Kode tersimpan; tampilan belum/);
    expect(screen.queryByText(/Hasil belum diketahui/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Buat kode alasan lain' }));
    expect(screen.getByLabelText('Nama')).toHaveValue('');
    expect(screen.getByLabelText('Catatan wajib')).toHaveValue('');
  });
  it('hides the creation form without authority and hides draft fields after a current permission denial', async () => {
    session.profile.permissions = ['admin.reason_code.read'];
    const fetch = vi.spyOn(globalThis, 'fetch');
    const view = mount();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    session.profile.permissions = ['admin.reason_code.read', 'admin.reason_code.create'];
    view.rerender(
      <LocaleProvider>
        <ReasonCodeCreateForm onCreated={vi.fn()} />
      </LocaleProvider>,
    );
    const user = userEvent.setup();
    await fill(user);
    fetch.mockResolvedValueOnce(failure('FORBIDDEN', 403));
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText('Akses tidak tersedia untuk konteks ini.');
    expect(screen.queryByDisplayValue(body.name)).not.toBeInTheDocument();
  });
});
