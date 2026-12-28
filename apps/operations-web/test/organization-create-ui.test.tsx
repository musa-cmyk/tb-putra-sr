import type * as ApiModule from '../app/lib/api';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationCreateForm } from '../app/admin/organization/organization-create-form';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import { ApiError } from '../app/lib/api';
import type { OrganizationKind } from '../app/admin/organization/organization-api';
const api = vi.hoisted(() => ({ post: vi.fn(), list: vi.fn() }));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: api.post,
}));
vi.mock('../app/admin/organization/organization-api', () => ({ listOrganization: api.list }));
const id = (n: number) => `ec000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = { accessToken: 'synthetic-only', companyId: id(1) };
const queued = {
  approval_request_id: id(2),
  organization_id: id(3),
  document_no: 'SYNTHETIC-APR-1',
  status: 'PENDING',
  version_no: 1,
};
const permissions = [
  'admin.branch.create',
  'admin.warehouse.create',
  'admin.counter.create',
  'admin.branch.read',
  'admin.warehouse.read',
  'approval.request.read',
];
const blocked = vi.fn();
let client: QueryClient;
function Language() {
  const { setLocale } = useLocale();
  return <button onClick={() => setLocale('en-US')}>English</button>;
}
function tree(kind: OrganizationKind = 'branch', allowed = permissions, identity = 'A') {
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <Language />
        <OrganizationCreateForm
          key={`${identity}:${kind}`}
          context={context}
          identity={identity}
          kind={kind}
          permissions={allowed}
          onBlockingChange={blocked}
        />
      </LocaleProvider>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  localStorage.clear();
  blocked.mockReset();
  api.post.mockReset().mockResolvedValue({ data: queued });
  api.list.mockReset().mockImplementation(async (_c, k, filters) => ({
    items:
      k === 'branch'
        ? [
            { id: id(30), code: 'B1', name: 'Synthetic branch' },
            { id: id(32), code: 'B2', name: 'Other branch' },
          ]
        : [
            {
              id: filters.branch_id === id(30) ? id(31) : id(33),
              code: 'W1',
              name: 'Synthetic warehouse',
            },
          ],
    nextCursor: null,
    dataAsOf: '2026-11-02T00:00:00Z',
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => {
  cleanup();
  client.clear();
});
async function common() {
  const u = userEvent.setup();
  await u.type(screen.getByLabelText('Kode lokasi'), 'NEW');
  await u.type(screen.getByLabelText('Nama lokasi'), 'Lokasi sintetis');
  const address = screen.queryByLabelText('Alamat lokasi');
  if (address) fireEvent.change(address, { target: { value: 'Alamat sintetis' } });
  return u;
}
describe('PRD-ADM-007/008 organization proposal UI with mocked API only', () => {
  it('queues branch proposal and labels the original receipt without claiming an active location', async () => {
    render(tree());
    const u = await common();
    fireEvent.change(screen.getByLabelText('Alamat lokasi'), {
      target: { value: 'Alamat sintetis' },
    });
    await u.click(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' }));
    expect(await screen.findByText(/Pengajuan tersimpan: SYNTHETIC-APR-1/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka persetujuan' })).toHaveAttribute(
      'href',
      `/approvals/${id(2)}`,
    );
    expect(api.post).toHaveBeenCalledWith(
      '/api/v1/branches',
      expect.objectContaining({
        companyId: id(1),
        method: 'POST',
        idempotent: true,
        body: {
          code: 'NEW',
          name: 'Lokasi sintetis',
          address_json: { line1: 'Alamat sintetis' },
          supersedes_approval_request_id: null,
        },
      }),
    );
    expect(api.list).not.toHaveBeenCalled();
    expect(blocked).toHaveBeenLastCalledWith(false);
  });
  it('preserves exact intent/key and form through uncertain results and locale changes, with no automatic retry', async () => {
    api.post.mockRejectedValueOnce(new TypeError('Synthetic network failure'));
    render(tree());
    const u = await common();
    await u.click(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' }));
    await screen.findByText(/Hasil belum diketahui/);
    const original = api.post.mock.calls[0];
    expect(screen.getByLabelText('Kode lokasi')).toBeDisabled();
    expect(api.post).toHaveBeenCalledTimes(1);
    await u.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByLabelText('Location name')).toHaveValue('Lokasi sintetis');
    await u.click(screen.getByRole('button', { name: 'Retry the same request' }));
    await screen.findByText(/Request recorded:/);
    expect(api.post.mock.calls[1]).toEqual(original);
    expect(api.post.mock.calls[1]![1].body).toBe(original![1].body);
  });
  it('uses bounded parent pages and retains selected branch across search before submitting explicit warehouse issue flag', async () => {
    api.list.mockImplementation(async (_c, k, f) => ({
      items: f.cursor
        ? [{ id: id(34), code: 'B3', name: 'Page two' }]
        : [{ id: id(30), code: 'B1', name: 'Page one' }],
      nextCursor: f.cursor ? null : 'page2',
      dataAsOf: null,
    }));
    render(tree('warehouse'));
    const u = await common();
    await screen.findByRole('option', { name: 'B1 — Page one' });
    await u.selectOptions(screen.getByLabelText('Cabang induk'), id(30));
    await u.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await screen.findByRole('option', { name: 'B3 — Page two' });
    expect(screen.getByLabelText('Cabang induk')).toHaveValue(id(30));
    await u.type(screen.getByLabelText('Cari kode atau nama induk (Cabang induk)'), 'Page');
    await u.keyboard('{Enter}');
    expect(api.post).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(context, 'branch', {
        search: 'Page',
        active: 'true',
      }),
    );
    await u.selectOptions(screen.getByLabelText('Izinkan pengeluaran penjualan'), 'no');
    await u.click(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' }));
    await screen.findByText(/Pengajuan tersimpan:/);
    expect(api.post.mock.calls[0]![1].body).toMatchObject({
      branch_id: id(30),
      allow_sales_issue: false,
    });
    expect(api.list).toHaveBeenCalledWith(
      context,
      'branch',
      expect.objectContaining({ active: 'true', cursor: 'page2' }),
    );
  });
  it('binds counter warehouse choices to the selected branch and clears stale warehouse when branch changes', async () => {
    render(tree('counter'));
    const u = await common();
    await screen.findByRole('option', { name: 'B1 — Synthetic branch' });
    await u.selectOptions(screen.getByLabelText('Cabang induk'), id(30));
    await screen.findByRole('option', { name: 'W1 — Synthetic warehouse' });
    await u.selectOptions(screen.getByLabelText('Gudang default'), id(31));
    await u.selectOptions(screen.getByLabelText('Cabang induk'), id(32));
    await waitFor(() => expect(screen.getByLabelText('Gudang default')).toHaveValue(''));
    await screen.findByRole('option', { name: 'W1 — Synthetic warehouse' });
    await u.selectOptions(screen.getByLabelText('Gudang default'), id(33));
    await u.click(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' }));
    await screen.findByText(/Pengajuan tersimpan:/);
    expect(api.post.mock.calls[0]![1].body).toEqual({
      code: 'NEW',
      name: 'Lokasi sintetis',
      branch_id: id(32),
      default_warehouse_id: id(33),
      supersedes_approval_request_id: null,
    });
    expect(api.list).toHaveBeenCalledWith(
      context,
      'warehouse',
      expect.objectContaining({ branch_id: id(32), active: 'true' }),
    );
  });
  it('blocks unavailable parent permissions and revoked authority, without showing server raw messages', async () => {
    const view = render(tree('counter', ['admin.counter.create']));
    expect(screen.getByText(/Akses baca cabang/)).toBeInTheDocument();
    expect(api.list).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' })).toBeDisabled();
    view.rerender(tree('branch', permissions, 'B'));
    const u = await common();
    api.post.mockRejectedValueOnce(
      new ApiError('FORBIDDEN', 'RAW_SECRET_NOT_FOR_UI', 'req-safe', 403),
    );
    await u.click(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' }));
    await screen.findByText(/Kewenangan berubah/);
    expect(screen.queryByText('RAW_SECRET_NOT_FOR_UI')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' })).toBeDisabled();
  });
  it('treats an invalid success receipt as uncertain and preserves the linked predecessor request', async () => {
    api.post.mockResolvedValueOnce({ data: { ...queued, status: 'APPROVED' } });
    render(tree());
    const u = await common();
    await u.type(screen.getByLabelText('ID pengajuan sebelumnya (opsional)'), id(80));
    await u.click(screen.getByRole('button', { name: 'Ajukan untuk persetujuan' }));
    await screen.findByText(/Hasil belum diketahui/);
    expect(api.post.mock.calls[0]![1].body.supersedes_approval_request_id).toBe(id(80));
    await u.click(screen.getByRole('button', { name: 'Ulangi pengajuan yang sama' }));
    await screen.findByText(/Pengajuan tersimpan:/);
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0]);
  });
});
