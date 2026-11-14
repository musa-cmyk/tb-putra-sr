// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationNameEditor } from '../app/admin/organization/organization-name-editor';
import type { OrganizationRecord } from '../app/admin/organization/organization-api';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import { ApiError } from '../app/lib/api';

const api = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('../app/admin/organization/organization-api', () => ({
  updateOrganizationName: api.update,
}));
const context = {
  companyId: 'da000000-0000-4000-8000-000000000001',
  accessToken: 'synthetic-only',
};
const record: OrganizationRecord = {
  id: 'da000000-0000-4000-8000-000000000004',
  code: 'WH-1',
  name: 'Nama lama',
  active: true,
  version_no: 1,
  branch_id: null,
  branch_code: null,
  branch_name: null,
  default_warehouse_id: null,
  warehouse_code: null,
  warehouse_name: null,
  allow_sales_issue: true,
};
const saved = vi.fn();
const blocked = vi.fn();
const reload = vi.fn();
function Language() {
  const { setLocale } = useLocale();
  return <button onClick={() => setLocale('en-US')}>English</button>;
}
function tree(value = record) {
  return (
    <LocaleProvider>
      <Language />
      <OrganizationNameEditor
        context={context}
        kind="warehouse"
        record={value}
        onSaved={saved}
        onBlockingChange={blocked}
        onReload={reload}
      />
    </LocaleProvider>
  );
}
async function edit() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Ubah nama' }));
  await user.clear(screen.getByLabelText('Nama'));
  await user.type(screen.getByLabelText('Nama'), 'Nama usulan');
  await user.type(screen.getByLabelText('Alasan perubahan nama'), 'Koreksi label');
  return user;
}
beforeEach(() => {
  localStorage.clear();
  api.update.mockReset();
  saved.mockReset();
  blocked.mockReset();
  reload.mockReset();
});
afterEach(cleanup);

describe('ADM-02 / AC-GEN-009,010,035 name edit with service mock', () => {
  it('freezes unknown intent across locale and newer record props; retries the same object/version only', async () => {
    api.update
      .mockRejectedValueOnce(new TypeError('Synthetic network failure'))
      .mockResolvedValueOnce({ id: record.id, name: 'Nama usulan', version_no: 2 });
    const view = render(tree());
    const user = await edit();
    await user.click(screen.getByRole('button', { name: 'Simpan nama' }));
    await screen.findByText(/Hasil permintaan belum dapat dipastikan/);
    const original = api.update.mock.calls[0]![3];
    expect(Object.isFrozen(original)).toBe(true);
    expect(screen.getByLabelText('Nama')).toBeDisabled();
    expect(blocked).toHaveBeenLastCalledWith(true);
    await user.click(screen.getByRole('button', { name: 'English' }));
    view.rerender(tree({ ...record, version_no: 8 }));
    expect(screen.getByLabelText('Name')).toHaveValue('Nama usulan');
    await user.click(screen.getByRole('button', { name: 'Retry original request' }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[1]![3]).toBe(original);
    expect(original.expected_version).toBe(1);
    expect(screen.queryByText(/Synthetic network failure/)).not.toBeInTheDocument();
  });
  it('retains input on conflict, keeps a failed reload gated and needs an explicit new version/new intent', async () => {
    api.update
      .mockRejectedValueOnce(new ApiError('VERSION_CONFLICT', 'SECRET', undefined, 409))
      .mockResolvedValueOnce({ id: record.id, name: 'Nama usulan', version_no: 6 });
    reload
      .mockRejectedValueOnce(new Error('Synthetic reload failure'))
      .mockResolvedValueOnce({ ...record, name: 'Versi lain', version_no: 5 });
    render(tree());
    const user = await edit();
    await user.click(screen.getByRole('button', { name: 'Simpan nama' }));
    await screen.findByText(/Versi telah berubah/);
    expect(screen.getByRole('button', { name: 'Simpan nama' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Muat versi terbaru' }));
    await screen.findByText('Perubahan nama belum dapat disimpan.');
    expect(screen.getByRole('button', { name: 'Simpan nama' })).toBeDisabled();
    expect(api.update).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Muat versi terbaru' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Simpan nama' })).toBeEnabled());
    expect(screen.getByLabelText('Nama')).toHaveValue('Nama usulan');
    expect(screen.getByLabelText('Alasan perubahan nama')).toHaveValue('Koreksi label');
    await user.click(screen.getByRole('button', { name: 'Simpan nama' }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[1]![3]).toMatchObject({
      name: 'Nama usulan',
      comment: 'Koreksi label',
      expected_version: 5,
    });
    expect(api.update.mock.calls[1]![3]).not.toBe(api.update.mock.calls[0]![3]);
  });
  it('keeps configured approval and lost authority blocked without exposing server messages or auto retry', async () => {
    for (const error of [
      new ApiError('STATE_CONFLICT', 'SECRET', undefined, 409, [
        { field: 'name', code: 'APPROVAL_REQUIRED', message: 'SECRET' },
      ]),
      new ApiError('FORBIDDEN', 'SECRET', undefined, 403),
    ]) {
      api.update.mockReset().mockRejectedValue(error);
      render(tree());
      const user = await edit();
      await user.click(screen.getByRole('button', { name: 'Simpan nama' }));
      await screen.findByText(
        error.code === 'STATE_CONFLICT'
          ? 'Perubahan memerlukan alur approval yang berlaku. Form ini tidak melewati approval.'
          : 'Permintaan dihentikan. Periksa kewenangan atau Request ID sebelum melanjutkan.',
      );
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Simpan nama' })).toBeDisabled(),
      );
      expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Ulangi permintaan asli' }),
      ).not.toBeInTheDocument();
      expect(api.update).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });
  it('suppresses repeated submit while pending and releases the parent only after a confirmed receipt', async () => {
    let resolve!: (value: { id: string; name: string; version_no: number }) => void;
    api.update.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(tree());
    const user = await edit();
    await user.dblClick(screen.getByRole('button', { name: 'Simpan nama' }));
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(blocked).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('button', { name: 'Batalkan edit' })).toBeDisabled();
    await act(async () => resolve({ id: record.id, name: 'Nama usulan', version_no: 2 }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    expect(blocked).toHaveBeenLastCalledWith(false);
  });
});
