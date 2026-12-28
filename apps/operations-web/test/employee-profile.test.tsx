// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeesPage from '../app/admin/employees/page';
import { EmployeeCreateForm } from '../app/admin/employees/employee-create-form';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-employee-profile',
  profile: {
    permissions: ['admin.employee.read', 'admin.employee.create'],
    user: { id: 'ee000000-0000-4000-8000-000000000001' },
    session: {
      id: 'ee000000-0000-4000-8000-000000000002',
      context: { company_id: 'ee000000-0000-4000-8000-000000000003' },
    },
  },
}));
// UI-TIDY-01: the branch is picked by name from the places the account may use.
const branchId = 'c1000000-0000-4000-8000-000000000001';
vi.mock('../app/lib/place-names', () => ({
  usePlaceNames: () => ({
    branches: [{ id: 'c1000000-0000-4000-8000-000000000001', name: 'Cabang Uji' }],
    counters: [],
    people: [],
    nameOf: () => undefined,
  }),
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const id = 'ee000000-0000-4000-8000-000000000004';
const created = { id, employee_no: 'EMP-SYNTHETIC', version_no: 1 };
const record = {
  ...created,
  full_name: 'Synthetic person',
  employment_status: 'SYNTHETIC_STATUS',
  branch_id: null,
  branch_code: null,
  branch_name: null,
  phone: 'synthetic-contact',
  job_title: 'Synthetic title',
  active: true,
};
function success(data: unknown, status = 200, next: string | null = null) {
  return new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: 'synthetic-trace',
        server_time: '2026-11-02T00:00:00Z',
        next_cursor: next,
      },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}
function approval() {
  return new Response(
    JSON.stringify({
      error: {
        code: 'STATE_CONFLICT',
        message: 'private internal policy details',
        field_errors: [
          { field: 'employee_no', code: 'APPROVAL_REQUIRED', message: 'private condition' },
        ],
      },
      meta: { request_id: 'synthetic-policy-trace' },
    }),
    { status: 409, headers: { 'content-type': 'application/json' } },
  );
}
function mountForm(onCreated = vi.fn()) {
  return {
    ...render(
      <QueryClientProvider client={new QueryClient()}>
        <LocaleProvider>
          <LanguageSwitch />
          <EmployeeCreateForm onCreated={onCreated} />
        </LocaleProvider>
      </QueryClientProvider>,
    ),
    onCreated,
  };
}
async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Nomor karyawan'), 'EMP-SYNTHETIC');
  await user.type(screen.getByLabelText('Nama lengkap'), 'Synthetic person');
  await user.type(screen.getByLabelText('Status kepegawaian'), 'SYNTHETIC_STATUS');
}
describe('PRD-ADM-007 / Master-Admin §11 employee product UI (synthetic)', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['admin.employee.read', 'admin.employee.create'];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });
  it('preserves profile inputs and one request while pending and switching locale; no login fields are sent', async () => {
    let finish: ((r: Response) => void) | undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    const view = mountForm();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan profil' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    fireEvent.submit(screen.getByRole('form', { name: 'Pendaftaran profil karyawan' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Full name')).toHaveValue('Synthetic person');
    expect(screen.getByLabelText('Full name')).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish?.(success(created, 201));
    });
    await screen.findByText(/Profile saved: EMP-SYNTHETIC/);
    expect(view.onCreated).toHaveBeenCalledWith(created);
    const request = fetch.mock.calls[0]![1]!;
    expect(request.method).toBe('POST');
    expect(new Headers(request.headers).get('Idempotency-Key')).toBeTruthy();
    expect(JSON.parse(String(request.body))).toEqual({
      employee_no: 'EMP-SYNTHETIC',
      full_name: 'Synthetic person',
      employment_status: 'SYNTHETIC_STATUS',
      branch_id: null,
      phone: null,
      job_title: null,
    });
    expect(screen.queryByLabelText(/password|username|role/i)).not.toBeInTheDocument();
  });
  it('picks the branch by name and sends its ID', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(success(created, 201));
    const user = userEvent.setup();
    mountForm();
    await fill(user);
    await user.selectOptions(screen.getByLabelText(/^Cabang/), 'Cabang Uji');
    await user.click(screen.getByRole('button', { name: 'Simpan profil' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toMatchObject({
      branch_id: branchId,
    });
  });
  it('retries an uncertain outcome only explicitly with the same immutable payload and key', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('private network details'))
      .mockResolvedValueOnce(success(created, 201));
    const user = userEvent.setup();
    mountForm();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan profil' }));
    await screen.findByText(/Hasil belum pasti/);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Nama lengkap')).toBeDisabled();
    await user.type(screen.getByLabelText('Nama lengkap'), 'changed');
    expect(screen.getByLabelText('Nama lengkap')).toHaveValue('Synthetic person');
    await user.click(screen.getByRole('button', { name: 'Kirim ulang permintaan yang sama' }));
    await screen.findByText(/Profil tersimpan: EMP-SYNTHETIC/);
    expect(fetch).toHaveBeenCalledTimes(2);
    const a = fetch.mock.calls[0]![1]!,
      b = fetch.mock.calls[1]![1]!;
    expect(a.body).toBe(b.body);
    expect(new Headers(a.headers).get('Idempotency-Key')).toBe(
      new Headers(b.headers).get('Idempotency-Key'),
    );
    expect(screen.queryByText('private network details')).not.toBeInTheDocument();
  });
  it('holds a configured approval failure with safe guidance and request tracing, without retry', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(approval());
    const user = userEvent.setup();
    mountForm();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Simpan profil' }));
    await screen.findByText(/Kebijakan yang berlaku memerlukan approval/);
    expect(screen.getByText('Request ID: synthetic-policy-trace')).toBeInTheDocument();
    expect(screen.queryByText('private internal policy details')).not.toBeInTheDocument();
    expect(screen.queryByText('private condition')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Nama lengkap')).toHaveValue('Synthetic person');
  });
  it('reads/paginates/details only within its authority frame; read-only users cannot create', async () => {
    session.profile.permissions = ['admin.employee.read'];
    const calls: URL[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://localhost');
      calls.push(url);
      return url.pathname.endsWith(`/${id}`)
        ? success(record)
        : success(
            [{ ...record, employee_no: url.searchParams.has('cursor') ? 'E-SECOND' : 'E-FIRST' }],
            200,
            url.searchParams.has('cursor') ? null : 'opaque-next',
          );
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Tree = () => (
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <EmployeesPage />
        </LocaleProvider>
      </QueryClientProvider>
    );
    const user = userEvent.setup();
    const view = render(<Tree />);
    await screen.findByText('E-FIRST');
    expect(
      screen.queryByRole('form', { name: 'Pendaftaran profil karyawan' }),
    ).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Cari nomor atau nama'), 'EMP');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(calls.at(-1)?.searchParams.get('search')).toBe('EMP'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Halaman berikutnya' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await screen.findByText('E-SECOND');
    expect(calls.at(-1)?.searchParams.get('search')).toBe('EMP');
    await user.click(screen.getByRole('button', { name: 'Lihat profil: E-SECOND' }));
    await screen.findByText('synthetic-contact');
    session.profile.permissions = [];
    view.rerender(<Tree />);
    expect(screen.queryByText('synthetic-contact')).not.toBeInTheDocument();
    expect(screen.queryByText('E-SECOND')).not.toBeInTheDocument();
    expect(calls.every((c) => c.pathname.includes('/employees'))).toBe(true);
  });
});
