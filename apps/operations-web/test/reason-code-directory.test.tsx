// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ReasonCodesPage from '../app/admin/reason-codes/page';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-reason-token',
  profile: {
    permissions: ['admin.reason_code.read'],
    user: { id: 'ec000000-0000-4000-8000-000000000001' },
    session: {
      id: 'ec000000-0000-4000-8000-000000000002',
      context: { company_id: 'ec000000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => <LanguageSwitch /> }));
const row = {
  id: 'ec000000-0000-4000-8000-000000000004',
  module: 'SYNTHETIC_MODULE',
  code: 'SYNTHETIC',
  name: 'Synthetic reason',
  requires_note: true,
  requires_attachment: false,
  active: true,
  version_no: 3,
};
const response = (data: unknown, next: string | null = null) =>
  new Response(
    JSON.stringify({
      data,
      meta: {
        request_id: 'synthetic-trace',
        server_time: '2026-11-02T18:00:00Z',
        data_as_of: '2026-11-02T18:00:00Z',
        next_cursor: next,
      },
    }),
    { headers: { 'content-type': 'application/json' } },
  );
const error = (status: number, code: string) =>
  new Response(
    JSON.stringify({
      error: { code, message: 'private internal synthetic detail' },
      meta: { request_id: 'synthetic-trace' },
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );
function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const children = (
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <ReasonCodesPage />
      </LocaleProvider>
    </QueryClientProvider>
  );
  return { ...render(children), refresh: () => children, client };
}
describe('PRD-ADM-001/007/008 reason directory product UI (synthetic)', () => {
  let binding: ReturnType<typeof bindAuthenticatedApiSession>;
  beforeEach(() => {
    localStorage.clear();
    session.profile.permissions = ['admin.reason_code.read'];
    binding = bindAuthenticatedApiSession(session);
  });
  afterEach(() => {
    cleanup();
    binding.dispose();
    vi.restoreAllMocks();
  });
  it('searches and pages with preserved filters, shows canonical flags and switches locale without losing input or making a write', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://synthetic.invalid');
      if (url.pathname.endsWith(`/${row.id}`)) return response(row);
      if (url.searchParams.has('cursor'))
        return response([
          {
            ...row,
            id: 'ec000000-0000-4000-8000-000000000005',
            code: 'SECOND',
            name: 'Second reason',
          },
        ]);
      return response([row], 'next-synthetic');
    });
    const user = userEvent.setup();
    mount();
    await screen.findByText(row.name);
    fireEvent.change(screen.getByLabelText('Cari kode atau nama'), { target: { value: 'needle' } });
    fireEvent.change(screen.getByLabelText('Modul (kode canonical)'), {
      target: { value: row.module },
    });
    await user.selectOptions(screen.getByLabelText('Aktif'), 'true');
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() =>
      expect(fetch.mock.calls.some(([u]) => String(u).includes('search=needle'))).toBe(true),
    );
    const count = fetch.mock.calls.length;
    await user.selectOptions(screen.getByRole('combobox', { name: 'Bahasa' }), 'en-US');
    expect(screen.getByLabelText('Search code or name')).toHaveValue('needle');
    expect(screen.getByLabelText('Module (canonical code)')).toHaveValue(row.module);
    expect(fetch).toHaveBeenCalledTimes(count);
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Second reason');
    const url = new URL(String(fetch.mock.calls.at(-1)![0]), 'http://synthetic.invalid');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      search: 'needle',
      module: row.module,
      active: 'true',
      cursor: 'next-synthetic',
    });
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await screen.findByText(row.name);
    await user.click(
      screen.getByRole('button', { name: `View details: ${row.module}/${row.code}` }),
    );
    await screen.findByRole('heading', { name: `${row.module}/${row.code} — ${row.name}` });
    expect(screen.getByText('Note required')).toBeVisible();
    expect(screen.getByText('Attachment required')).toBeVisible();
    expect(screen.getByText('Yes')).toBeVisible();
    expect(screen.getByText('No')).toBeVisible();
    expect(screen.queryByRole('button', { name: /save|approve|simpan/i })).not.toBeInTheDocument();
    for (const [, init] of fetch.mock.calls) expect(init?.method ?? 'GET').toBe('GET');
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByLabelText('Search code or name')).toHaveValue('');
    expect(
      screen.queryByRole('heading', { name: `${row.module}/${row.code} — ${row.name}` }),
    ).not.toBeInTheDocument();
  });
  it('ignores an old-filter response and hides cached data when current authority is lost', async () => {
    let finishOld: ((r: Response) => void) | undefined;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'http://synthetic.invalid');
      if (url.searchParams.get('module') === 'OLD')
        return new Promise<Response>((resolve) => {
          finishOld = resolve;
        });
      return response([
        { ...row, name: url.searchParams.get('module') === 'NEW' ? 'New filter reason' : row.name },
      ]);
    });
    const user = userEvent.setup();
    const view = mount();
    await screen.findByText(row.name);
    fireEvent.change(screen.getByLabelText('Modul (kode canonical)'), { target: { value: 'OLD' } });
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await waitFor(() => expect(finishOld).toBeTypeOf('function'));
    fireEvent.change(screen.getByLabelText('Modul (kode canonical)'), { target: { value: 'NEW' } });
    await user.click(screen.getByRole('button', { name: 'Terapkan filter' }));
    await screen.findByText('New filter reason');
    await act(async () => {
      finishOld?.(response([{ ...row, name: 'Old late reason' }]));
    });
    expect(screen.queryByText('Old late reason')).not.toBeInTheDocument();
    expect(screen.getByText('New filter reason')).toBeVisible();
    const count = fetch.mock.calls.length;
    session.profile.permissions = [];
    view.rerender(
      <QueryClientProvider client={view.client}>
        <LocaleProvider>
          <ReasonCodesPage />
        </LocaleProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByText('New filter reason')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(count);
  });
  it('distinguishes safe error from empty, retries only explicitly and handles scoped detail 404 without raw server text', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(error(503, 'DEPENDENCY_UNAVAILABLE'))
      .mockResolvedValueOnce(response([row]))
      .mockResolvedValueOnce(error(404, 'RESOURCE_NOT_FOUND'));
    const user = userEvent.setup();
    mount();
    await screen.findByText('Kode alasan belum dapat dimuat. Coba lagi.');
    expect(screen.queryByText('Tidak ada kode alasan yang cocok.')).not.toBeInTheDocument();
    expect(screen.queryByText('private internal synthetic detail')).not.toBeInTheDocument();
    expect(screen.getByText('Request ID: synthetic-trace')).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
    await screen.findByText(row.name);
    await user.click(
      screen.getByRole('button', { name: `Lihat rincian: ${row.module}/${row.code}` }),
    );
    await screen.findByText('Kode alasan tidak ditemukan atau tidak tersedia dalam cakupan Anda.');
    expect(screen.queryByText('Catatan wajib')).not.toBeInTheDocument();
    expect(screen.queryByText('private internal synthetic detail')).not.toBeInTheDocument();
  });
  it('does not request any definitions without the current read permission', () => {
    session.profile.permissions = [];
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Cari kode atau nama')).not.toBeInTheDocument();
  });
});
