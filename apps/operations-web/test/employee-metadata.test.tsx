// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmployeeMetadataEditor,
  EmployeeMetadataPage,
} from '../app/admin/employees/employee-metadata-editor';
import type { EmployeeRecord } from '../app/admin/employees/employee-api';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-metadata-token',
  profile: {
    permissions: ['admin.employee.read', 'admin.employee.update'],
    user: { id: 'fa000000-0000-4000-8000-000000000001' },
    session: {
      id: 'fa000000-0000-4000-8000-000000000002',
      context: { company_id: 'fa000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const id = 'fa000000-0000-4000-8000-000000000004';
const employee: EmployeeRecord = {
  id,
  employee_no: 'E-ONE',
  full_name: 'Old synthetic',
  phone: 'BASE-PHONE',
  job_title: 'Base title',
  branch_id: null,
  branch_code: null,
  branch_name: null,
  employment_status: 'SYNTHETIC_STATUS',
  active: true,
  version_no: 1,
};
const success = (version = 2) =>
  new Response(
    JSON.stringify({
      data: { id, employee_no: 'E-ONE', version_no: version },
      meta: { request_id: 'synthetic-trace', server_time: '2026-11-02T00:00:00Z' },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
const failure = (code: string, status = 409) =>
  new Response(
    JSON.stringify({
      error: { code, message: 'private server detail' },
      meta: { request_id: 'synthetic-failure' },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
type Props = Parameters<typeof EmployeeMetadataEditor>[0];
function mount(extra: Partial<Props> = {}) {
  const props: Props = {
    employee,
    reload: vi.fn().mockResolvedValue(employee),
    onSaved: vi.fn(),
    ...extra,
  };
  const tree = (p: Props) => (
    <LocaleProvider>
      <LanguageSwitch />
      <EmployeeMetadataEditor {...p} />
    </LocaleProvider>
  );
  const view = render(tree(props));
  return {
    ...view,
    props,
    update: (next: Partial<Props>) => view.rerender(tree({ ...props, ...next })),
  };
}
describe('Employee metadata OCC/conflict/original intent UI (synthetic)', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['admin.employee.read', 'admin.employee.update'];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });
  it('sends a strong versioned PATCH once, preserving values and ID/EN while pending', async () => {
    let resolve: ((r: Response) => void) | undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((r) => {
          resolve = r;
        }),
    );
    const user = userEvent.setup(),
      view = mount();
    await user.clear(screen.getByLabelText('Nama lengkap'));
    await user.type(screen.getByLabelText('Nama lengkap'), 'New synthetic');
    await user.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    fireEvent.submit(screen.getByRole('form', { name: 'Edit profil karyawan' }));
    expect(screen.getByLabelText('Nama lengkap')).toBeDisabled();
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Full name')).toHaveValue('New synthetic');
    expect(screen.queryByRole('link', { name: 'Back to employees' })).not.toBeInTheDocument();
    await act(async () => resolve?.(success()));
    await screen.findByText('Changes saved at version 2');
    expect(view.props.onSaved).toHaveBeenCalledTimes(1);
    const request = fetch.mock.calls[0]![1]!;
    expect(request.method).toBe('PATCH');
    expect(new Headers(request.headers).get('If-Match')).toBe('"v1"');
    expect(JSON.parse(String(request.body))).toEqual({
      employee_no: 'E-ONE',
      full_name: 'New synthetic',
      phone: 'BASE-PHONE',
      job_title: 'Base title',
      expected_version: 1,
    });
    for (const label of ['Employment status', 'Branch ID', 'Password'])
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
  });
  it('preserves the proposal on version conflict, reloads manually and uses a new explicit intent/version', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(failure('VERSION_CONFLICT'))
      .mockResolvedValueOnce(success(3));
    const reload = vi.fn().mockResolvedValue({
      ...employee,
      version_no: 2,
      full_name: 'Other synthetic',
      phone: 'LATEST-PHONE',
    });
    const user = userEvent.setup();
    mount({ reload });
    await user.clear(screen.getByLabelText('Nama lengkap'));
    await user.type(screen.getByLabelText('Nama lengkap'), 'My proposal');
    await user.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    await screen.findByText(/Versi sudah berubah/);
    expect(screen.getByLabelText('Nama lengkap')).toHaveValue('My proposal');
    expect(screen.getByRole('button', { name: 'Simpan perubahan' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Muat versi terbaru' }));
    await screen.findByText(/Referensi diperbarui/);
    expect(screen.getByText('LATEST-PHONE')).toBeInTheDocument();
    expect(screen.getByLabelText('Nama lengkap')).toHaveValue('My proposal');
    expect(screen.queryByText(/Ada versi lebih baru/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    await screen.findByText('Perubahan tersimpan pada versi 3');
    const a = fetch.mock.calls[0]![1]!,
      b = fetch.mock.calls[1]![1]!;
    expect(new Headers(a.headers).get('Idempotency-Key')).not.toBe(
      new Headers(b.headers).get('Idempotency-Key'),
    );
    expect(new Headers(b.headers).get('If-Match')).toBe('"v2"');
    expect(JSON.parse(String(b.body)).expected_version).toBe(2);
  });
  it('keeps the exact original payload/key/version after uncertainty even when newer props arrive', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('private network detail'))
      .mockResolvedValueOnce(success());
    const user = userEvent.setup();
    const view = mount();
    await user.clear(screen.getByLabelText('Nama lengkap'));
    await user.type(screen.getByLabelText('Nama lengkap'), 'My proposal');
    await user.click(screen.getByRole('button', { name: 'Simpan perubahan' }));
    await screen.findByText(/Hasil belum pasti/);
    view.update({ employee: { ...employee, version_no: 3, full_name: 'Newer external' } });
    expect(screen.getByLabelText('Nama lengkap')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Muat versi terbaru' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Kirim ulang permintaan yang sama' }));
    await screen.findByText('Perubahan tersimpan pada versi 2');
    const a = fetch.mock.calls[0]![1]!,
      b = fetch.mock.calls[1]![1]!;
    expect(a.body).toBe(b.body);
    expect(new Headers(a.headers).get('If-Match')).toBe(new Headers(b.headers).get('If-Match'));
    expect(new Headers(a.headers).get('Idempotency-Key')).toBe(
      new Headers(b.headers).get('Idempotency-Key'),
    );
    expect(view.props.onSaved).toHaveBeenCalledWith({ id, employee_no: 'E-ONE', version_no: 2 });
    expect(screen.queryByText('private network detail')).not.toBeInTheDocument();
  });
  it('withholds mismatched reload data and hides the form immediately after read/update authority is lost', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const user = userEvent.setup();
    const view = mount({
      reload: vi.fn().mockResolvedValue({
        ...employee,
        id: 'fa000000-0000-4000-8000-000000000099',
        phone: 'OTHER-PRIVATE',
      }),
    });
    await user.clear(screen.getByLabelText('Nama lengkap'));
    await user.type(screen.getByLabelText('Nama lengkap'), 'Draft');
    await user.click(screen.getByRole('button', { name: 'Muat versi terbaru' }));
    await screen.findByText(/Referensi terbaru tidak sesuai/);
    expect(screen.queryByText('OTHER-PRIVATE')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nama lengkap')).toHaveValue('Draft');
    expect(screen.getByRole('button', { name: 'Simpan perubahan' })).toBeDisabled();
    session.profile.permissions = ['admin.employee.read'];
    view.update({});
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByText('BASE-PHONE')).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('enters the isolated edit route through a current read and performs no request without required authority', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          data: employee,
          meta: { request_id: 'entry', server_time: '2026-11-02T00:00:00Z' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <EmployeeMetadataPage id={id} />
        </LocaleProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole('form', { name: 'Edit profil karyawan' });
    expect(fetch).toHaveBeenCalledTimes(1);
    cleanup();
    session.profile.permissions = ['admin.employee.read'];
    render(
      <QueryClientProvider client={client}>
        <LocaleProvider>
          <EmployeeMetadataPage id={id} />
        </LocaleProvider>
      </QueryClientProvider>,
    );
    await screen.findByText('Izin atau scope karyawan tidak tersedia.');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
