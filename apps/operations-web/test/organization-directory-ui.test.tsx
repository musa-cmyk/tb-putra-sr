// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrganizationDirectory } from '../app/admin/organization/page';
import { LocaleProvider, useLocale } from '../app/lib/i18n';
import { ApiError } from '../app/lib/api';
import type { OrganizationRecord } from '../app/admin/organization/organization-api';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn() }));
vi.mock('../app/admin/organization/organization-api', () => ({
  listOrganization: api.list,
  getOrganization: api.detail,
}));
vi.mock('../app/components/app-header', () => ({ AppHeader: () => null }));
vi.mock('../app/providers', () => ({ useSession: () => ({ profile: null, accessToken: null }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
const context = {
  accessToken: 'synthetic-only',
  companyId: 'd2000000-0000-4000-8000-000000000001',
};
const permissions = ['admin.branch.read', 'admin.warehouse.read', 'admin.counter.read'];
const row: OrganizationRecord = {
  id: 'd2000000-0000-4000-8000-000000000011',
  code: 'CAB-1',
  name: 'Cabang sintetis',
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
let client: QueryClient;
function Language() {
  const { setLocale } = useLocale();
  return <button onClick={() => setLocale('en-US')}>English</button>;
}
function tree(identity = 'A', allowed = permissions) {
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <Language />
        <OrganizationDirectory
          key={identity}
          context={context}
          identity={identity}
          permissions={allowed}
        />
      </LocaleProvider>
    </QueryClientProvider>
  );
}
beforeEach(() => {
  localStorage.clear();
  api.list.mockReset();
  api.detail.mockReset();
  api.list.mockResolvedValue({
    items: [row],
    nextCursor: 'cursor2',
    dataAsOf: '2026-11-02T00:00:00Z',
  });
  api.detail.mockResolvedValue(row);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});
afterEach(() => {
  cleanup();
  client.clear();
});

describe('ADM-02 / AC-GEN-019,035 directory UI with mocked service', () => {
  it('supports paging, filter reset, detail and locale switch without discarding search', async () => {
    const user = userEvent.setup();
    render(tree());
    await screen.findByText(row.name);
    await user.click(screen.getByRole('button', { name: 'Berikutnya' }));
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(
        context,
        'branch',
        expect.objectContaining({ cursor: 'cursor2' }),
      ),
    );
    await user.type(screen.getByLabelText('Cari kode atau nama'), 'Besi');
    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(screen.getByLabelText('Search code or name')).toHaveValue('Besi');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(api.list).toHaveBeenLastCalledWith(context, 'branch', { search: 'Besi', active: '' }),
    );
    expect(screen.getByText('Page 1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View details CAB-1' }));
    expect(await screen.findByText(row.id)).toBeInTheDocument();
    expect(api.detail).toHaveBeenCalledWith(context, 'branch', row.id);
  });
  it('keeps late old filter response out of the new page and resets a changed authority', async () => {
    let resolveOld!: (v: { items: OrganizationRecord[]; nextCursor: null; dataAsOf: null }) => void;
    api.list
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue({
        items: [{ ...row, name: 'Hasil baru' }],
        nextCursor: null,
        dataAsOf: null,
      });
    const user = userEvent.setup();
    const view = render(tree());
    await user.type(screen.getByLabelText('Cari kode atau nama'), 'baru');
    await user.click(screen.getByRole('button', { name: 'Cari' }));
    await screen.findByText('Hasil baru');
    await act(async () =>
      resolveOld({ items: [{ ...row, name: 'Hasil usang' }], nextCursor: null, dataAsOf: null }),
    );
    expect(screen.queryByText('Hasil usang')).not.toBeInTheDocument();
    view.rerender(tree('B', []));
    expect(screen.getByText('Anda tidak memiliki izin membaca bagian ini.')).toBeInTheDocument();
    expect(screen.queryByText('Hasil baru')).not.toBeInTheDocument();
  });
  it('shows safe error and explicit retry; denial removes data and does not echo raw message', async () => {
    api.list.mockRejectedValueOnce(
      new ApiError('DEPENDENCY_UNAVAILABLE', 'SECRET internal detail'),
    );
    const user = userEvent.setup();
    render(tree());
    expect(await screen.findByText('Direktori belum dapat dimuat.')).toBeInTheDocument();
    expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Coba lagi' }));
    await screen.findByText(row.name);
    api.list.mockRejectedValue(new ApiError('FORBIDDEN', 'SECRET permission detail'));
    await user.selectOptions(screen.getByLabelText('Status'), 'false');
    await screen.findByText('Anda tidak memiliki izin membaca bagian ini.');
    expect(screen.queryByText(row.name)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Coba lagi' })).not.toBeInTheDocument();
    expect(screen.queryByText(/SECRET/)).not.toBeInTheDocument();
  });
});
