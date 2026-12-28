import type * as ApiModule from '../app/lib/api';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationDeactivateForm } from '../app/admin/organization/organization-deactivate-form';
import { ApiError } from '../app/lib/api';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import type { OrganizationRecord } from '../app/admin/organization/organization-api';
const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../app/lib/api', async (original) => ({
  ...(await original<typeof ApiModule>()),
  apiRequest: api.post,
}));
const id = (n: number) => `ef000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row: OrganizationRecord = {
  id: id(1),
  code: 'B1',
  name: 'Lokasi sintetis',
  active: true,
  version_no: 1,
  branch_id: null,
  branch_code: null,
  branch_name: null,
  default_warehouse_id: null,
  warehouse_code: null,
  warehouse_name: null,
  allow_sales_issue: null,
};
const context = { accessToken: 'synthetic-only', companyId: id(2) },
  perms = ['admin.branch.deactivate', 'approval.request.read'];
const queued = {
  approval_request_id: id(3),
  organization_id: row.id,
  document_no: 'SYNTHETIC-DEACT-1',
  status: 'PENDING',
  version_no: 1,
};
const blocking = vi.fn(),
  reload = vi.fn();
function Language() {
  const { setLocale } = useLocale();
  return <button onClick={() => setLocale('en-US')}>English</button>;
}
function tree(record = row, permissions = perms) {
  return (
    <LocaleProvider>
      <Language />
      <OrganizationDeactivateForm
        context={context}
        kind="branch"
        record={record}
        permissions={permissions}
        onBlockingChange={blocking}
        onReload={reload}
      />
    </LocaleProvider>
  );
}
beforeEach(() => {
  localStorage.clear();
  api.post.mockReset().mockResolvedValue({ data: queued });
  blocking.mockReset();
  reload.mockReset().mockResolvedValue({ ...row, version_no: 2 });
});
afterEach(cleanup);
async function input() {
  const u = userEvent.setup();
  await u.type(screen.getByLabelText('Alasan penonaktifan'), 'Lokasi tidak digunakan');
  await u.click(screen.getByRole('checkbox'));
  return u;
}
describe('Organization deactivation UI with mocked API, no browser/database acceptance', () => {
  it('requires explicit confirmation and sends canonical versioned proposal without declaring inactive', async () => {
    render(tree());
    expect(screen.getByRole('button', { name: 'Ajukan penonaktifan' })).toBeDisabled();
    const u = await input();
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    await screen.findByText(/Pengajuan penonaktifan tersimpan:/);
    expect(api.post).toHaveBeenCalledWith(
      `/api/v1/branches/${row.id}/deactivate`,
      expect.objectContaining({
        method: 'POST',
        expectedVersion: 1,
        idempotent: true,
        body: { comment: 'Lokasi tidak digunakan', expected_version: 1 },
      }),
    );
    expect(screen.getByRole('link', { name: 'Buka persetujuan' })).toHaveAttribute(
      'href',
      `/approvals/${id(3)}`,
    );
    expect(screen.getByText(/Ini tanda terima awal/)).toBeInTheDocument();
    expect(screen.queryByText(/Lokasi sudah nonaktif/)).not.toBeInTheDocument();
  });
  it('freezes exact original intent through an uncertain result, version drift and language changes', async () => {
    api.post.mockRejectedValueOnce(new TypeError('Synthetic lost response'));
    const v = render(tree());
    const u = await input();
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    await screen.findByText(/Hasil belum diketahui/);
    const original = api.post.mock.calls[0];
    expect(screen.getByLabelText('Alasan penonaktifan')).toBeDisabled();
    expect(api.post).toHaveBeenCalledTimes(1);
    v.rerender(tree({ ...row, version_no: 2 }));
    await u.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByLabelText('Reason for deactivation')).toHaveValue('Lokasi tidak digunakan');
    await u.click(screen.getByRole('button', { name: 'Retry the original request' }));
    await screen.findByText(/Deactivation request recorded:/);
    expect(api.post.mock.calls[1]).toEqual(original);
    expect(api.post.mock.calls[1]![1].body).toBe(original![1].body);
  });
  it('shows incomplete obligation evidence as blocked, without presenting missing data as zero or leaking raw messages', async () => {
    api.post.mockRejectedValueOnce(
      new ApiError('DEPENDENCY_UNAVAILABLE', 'RAW_INTERNAL_DETAIL', 'safe-id', 503, [
        { field: 'dependencies', code: 'DEACTIVATION_UNKNOWN', message: 'RAW_INTERNAL_DETAIL' },
      ]),
    );
    render(tree());
    const u = await input();
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    await screen.findByText(/pembuktian kewajiban belum lengkap/);
    expect(screen.getByLabelText('Alasan penonaktifan')).toHaveValue('Lokasi tidak digunakan');
    expect(screen.queryByRole('button', { name: 'Ulangi pengajuan asli' })).not.toBeInTheDocument();
    expect(screen.queryByText('RAW_INTERNAL_DETAIL')).not.toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(1);
  });
  it('preserves reason on conflict and requires current version plus fresh confirmation for a new intent', async () => {
    api.post.mockRejectedValueOnce(
      new ApiError('VERSION_CONFLICT', 'Synthetic conflict', undefined, 409),
    );
    render(tree());
    const u = await input();
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    await screen.findByText(/Versi lokasi berubah/);
    const first = api.post.mock.calls[0]![1];
    await u.click(screen.getByRole('button', { name: 'Muat versi terbaru' }));
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    expect(screen.getByLabelText('Alasan penonaktifan')).toHaveValue('Lokasi tidak digunakan');
    expect(screen.getByRole('button', { name: 'Ajukan penonaktifan' })).toBeDisabled();
    await u.click(screen.getByRole('checkbox'));
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    await screen.findByText(/Pengajuan penonaktifan tersimpan:/);
    const second = api.post.mock.calls[1]![1];
    expect(second.expectedVersion).toBe(2);
    expect(second.body.expected_version).toBe(2);
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });
  it('keeps inactive history readable and hides actions without permission; revoked authority does not retry', async () => {
    const v = render(tree(row, []));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    v.rerender(tree({ ...row, active: false }));
    expect(screen.getByText(/Lokasi sudah nonaktif/)).toBeInTheDocument();
    v.rerender(tree(row));
    const u = await input();
    api.post.mockRejectedValueOnce(
      new ApiError('FORBIDDEN', 'RAW_INTERNAL_DETAIL', undefined, 403),
    );
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    await screen.findByText(/Kewenangan atau akses/);
    expect(screen.getByRole('button', { name: 'Ajukan penonaktifan' })).toBeDisabled();
    expect(screen.queryByText('RAW_INTERNAL_DETAIL')).not.toBeInTheDocument();
    expect(api.post).toHaveBeenCalledTimes(1);
  });
  it('prevents duplicate in-flight submissions and rejects a mismatched receipt as uncertain', async () => {
    let resolve!: (v: unknown) => void;
    api.post.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(tree());
    const u = await input();
    await u.click(screen.getByRole('button', { name: 'Ajukan penonaktifan' }));
    expect(blocking).toHaveBeenLastCalledWith(true);
    await u.click(screen.getByRole('button', { name: 'Mengajukan…' }));
    expect(api.post).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ data: { ...queued, organization_id: id(90) } }));
    await screen.findByText(/Hasil belum diketahui/);
    expect(blocking).toHaveBeenLastCalledWith(true);
    expect(screen.queryByText(/Pengajuan penonaktifan tersimpan:/)).not.toBeInTheDocument();
  });
});
