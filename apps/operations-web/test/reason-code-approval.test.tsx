// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReasonCodeCreateForm } from '../app/admin/reason-codes/reason-code-create-form';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-proposal-token',
  profile: {
    permissions: ['admin.reason_code.read', 'admin.reason_code.create', 'approval.request.read'],
    user: { id: 'eb000000-0000-4000-8000-000000000001' },
    session: {
      id: 'eb000000-0000-4000-8000-000000000002',
      context: { company_id: 'eb000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
const queued = {
  approval_request_id: 'eb000000-0000-4000-8000-000000000004',
  reason_code_id: 'eb000000-0000-4000-8000-000000000005',
  document_no: 'APR-SYNTHETIC',
  status: 'PENDING',
  version_no: 1,
};
const response = () =>
  new Response(JSON.stringify({ data: queued, meta: { request_id: 'synthetic-trace' } }), {
    status: 201,
    headers: { 'content-type': 'application/json' },
  });
const error = (approval = false) =>
  new Response(
    JSON.stringify({
      error: {
        code: 'STATE_CONFLICT',
        message: 'private policy detail',
        field_errors: approval
          ? [{ field: 'code', code: 'APPROVAL_REQUIRED', message: 'private condition' }]
          : [],
      },
      meta: { request_id: 'synthetic-trace' },
    }),
    { status: 409, headers: { 'content-type': 'application/json' } },
  );
function mount() {
  const onCreated = vi.fn();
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
  await user.type(screen.getByLabelText('Dipakai untuk (modul)'), 'SYNTHETIC_MODULE');
  await user.type(screen.getByLabelText('Kode'), 'SYNTHETIC_CODE');
  await user.type(screen.getByLabelText('Nama'), 'Synthetic reason');
  await user.selectOptions(screen.getByLabelText('Catatan wajib'), 'yes');
  await user.selectOptions(screen.getByLabelText('Lampiran wajib'), 'no');
}
describe('F0-B reason creation proposal UI, synthetic fetch', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = [
      'admin.reason_code.read',
      'admin.reason_code.create',
      'approval.request.read',
    ];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });
  it('continues a known policy hold into an explicit immutable proposal and links canonical approval without claiming an active code', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error(true))
      .mockResolvedValueOnce(response());
    const user = userEvent.setup();
    const view = mount();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText(/Pembuatan ditahan/);
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Ajukan persetujuan' }));
    await screen.findByText('Pengajuan diterima: APR-SYNTHETIC');
    expect(String(fetch.mock.calls[1]![0])).toMatch(/\/reason-codes\/creation-requests$/);
    const sent = JSON.parse(String(fetch.mock.calls[1]![1]!.body));
    expect(sent).toMatchObject({
      module: 'SYNTHETIC_MODULE',
      code: 'SYNTHETIC_CODE',
      requires_note: true,
      requires_attachment: false,
      supersedes_approval_request_id: null,
    });
    expect(sent).not.toHaveProperty('reason_code_id');
    expect(sent).not.toHaveProperty('approver');
    expect(sent).not.toHaveProperty('effective_from');
    expect(view.onCreated).not.toHaveBeenCalled();
    expect(screen.queryByText(/Kode alasan tersimpan:/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka persetujuan' })).toHaveAttribute(
      'href',
      `/approvals/${queued.approval_request_id}`,
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByText('Approval request accepted: APR-SYNTHETIC')).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('retains proposal endpoint/key/payload and predecessor on an uncertain retry, including form Enter submission', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('synthetic uncertain result'))
      .mockResolvedValueOnce(response());
    const user = userEvent.setup();
    mount();
    await fill(user);
    await user.type(
      screen.getByLabelText('ID pengajuan lama (opsional)'),
      queued.approval_request_id,
    );
    await user.click(screen.getByRole('button', { name: 'Ajukan persetujuan' }));
    await screen.findByText(/Hasil belum diketahui/);
    expect(screen.getByLabelText('ID pengajuan lama (opsional)')).toBeDisabled();
    fireEvent.submit(screen.getByRole('form', { name: 'Pendaftaran kode alasan' }));
    await screen.findByText(/Pengajuan diterima:/);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [path] of fetch.mock.calls) expect(String(path)).toMatch(/\/creation-requests$/);
    expect(fetch.mock.calls[0]![1]!.body).toBe(fetch.mock.calls[1]![1]!.body);
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get('Idempotency-Key')).toBe(
      new Headers(fetch.mock.calls[1]![1]!.headers).get('Idempotency-Key'),
    );
    expect(JSON.parse(String(fetch.mock.calls[1]![1]!.body)).supersedes_approval_request_id).toBe(
      queued.approval_request_id,
    );
  });
  it('does not fall back to direct creation for missing approval configuration or grant approval read access implicitly', async () => {
    session.profile.permissions = ['admin.reason_code.read', 'admin.reason_code.create'];
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error())
      .mockResolvedValueOnce(response());
    const user = userEvent.setup();
    mount();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Ajukan persetujuan' }));
    await screen.findByText(/Pengajuan belum dapat diterima/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('private policy detail')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nama')).toHaveValue('Synthetic reason');
    await user.click(screen.getByRole('button', { name: 'Ajukan persetujuan' }));
    await screen.findByText(/Pengajuan diterima:/);
    expect(fetch.mock.calls.every(([p]) => String(p).endsWith('/creation-requests'))).toBe(true);
    expect(screen.queryByRole('link', { name: 'Buka persetujuan' })).not.toBeInTheDocument();
  });
  it('never drops resubmission lineage into direct creation and keeps pending mode locked', async () => {
    let finish: ((r: Response) => void) | undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((r) => {
          finish = r;
        }),
    );
    const user = userEvent.setup();
    mount();
    await fill(user);
    await user.type(
      screen.getByLabelText('ID pengajuan lama (opsional)'),
      queued.approval_request_id,
    );
    await user.click(screen.getByRole('button', { name: 'Simpan kode alasan' }));
    await screen.findByText(/Pengajuan belum dapat diterima/);
    expect(fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Ajukan persetujuan' }));
    fireEvent.submit(screen.getByRole('form', { name: 'Pendaftaran kode alasan' }));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish?.(response());
    });
    await screen.findByText(/Pengajuan diterima:/);
  });
});
