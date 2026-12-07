// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '../app/lib/i18n';
import { ApiError } from '../app/lib/api';
import { PurchasingList, PurchasingDetail } from '../app/purchasing/purchasing-workspaces';
import {
  purchasingError,
  type PurchasingContext,
  type PurchasingRow,
} from '../app/purchasing/purchasing-api';
import type * as PurchasingApi from '../app/purchasing/purchasing-api';

const state = vi.hoisted(() => ({
  read: vi.fn<(context: PurchasingContext, path: string) => Promise<unknown>>(),
  command: vi.fn<typeof PurchasingApi.purchasingCommand>(),
  permissions: [
    'master.supplier.read',
    'master.supplier.create',
    'master.supplier.update',
    'master.supplier.deactivate',
  ],
}));
vi.mock('../app/providers', () => ({
  useSession: () => ({
    status: 'authenticated',
    accessToken: 'synthetic-locale-test',
    logout: vi.fn(),
    profile: {
      permissions: state.permissions,
      session: {
        id: '79000000-0000-4000-8000-000000000001',
        context: {
          company_id: '79000000-0000-4000-8000-000000000002',
          branch_id: null,
          warehouse_id: null,
          counter_id: null,
        },
      },
    },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/purchasing/suppliers',
}));
vi.mock('../app/purchasing/purchasing-api', async (original) => ({
  ...(await original<typeof PurchasingApi>()),
  purchasingRead: state.read,
  purchasingCommand: state.command,
}));
const id = '79000000-0000-4000-8000-000000000003';
const cursor = '79000000-0000-4000-8000-000000000004';
const row: PurchasingRow = {
  id,
  version_no: 3,
  supplier_no: 'SUP-001',
  name: 'Pemasok sintetis',
  active: true,
  phone: '000123',
  email: 'fixture@example.invalid',
  tax_number: '***6789',
  address_json: { address: 'Alamat sintetis' },
  default_payment_term_days: 14,
};
let client: QueryClient;
function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <LocaleProvider>{children}</LocaleProvider>
    </QueryClientProvider>
  );
}
function english() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Bahasa' }), {
    target: { value: 'en-US' },
  });
}
function indonesian() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
    target: { value: 'id-ID' },
  });
}
beforeEach(() => {
  localStorage.clear();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  state.permissions = ['read', 'create', 'update', 'deactivate'].map(
    (action) => 'master.supplier.' + action,
  );
  state.read.mockReset();
  state.command.mockReset();
  state.read.mockImplementation((_context, path) =>
    Promise.resolve(
      path === '/api/v1/me/contexts'
        ? { warehouses: [] }
        : path.includes('?')
          ? { items: [row], next_cursor: path.includes('cursor=') ? null : cursor }
          : row,
    ),
  );
  state.command.mockResolvedValue({ ...row, version_no: 4 });
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  cleanup();
  client.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PRD-ADM-008 / AC-GEN-035: daftar dan profil pemasok bilingual', () => {
  it('judul daftar, navigasi, metrik dan status mengikuti English tanpa refetch karena locale', async () => {
    render(<PurchasingList kind="suppliers" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: row.name! });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const count = state.read.mock.calls.length;
    english();
    expect(screen.getByRole('heading', { name: 'Suppliers' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Suppliers' })).toHaveAttribute(
      'href',
      '/purchasing/suppliers',
    );
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('href', '/purchasing');
    expect(screen.getByText('Documents on this page')).toBeInTheDocument();
    expect(screen.getByText('Not the company-wide total')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create draft' })).toBeInTheDocument();
    expect(state.read).toHaveBeenCalledTimes(count);
    expect(state.command).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('search dan cursor halaman bertahan saat bahasa diubah tanpa mengganti parameter canonical', async () => {
    render(<PurchasingList kind="suppliers" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: row.name! });
    fireEvent.change(screen.getByLabelText('Cari'), { target: { value: 'SUP-001' } });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    fireEvent.click(screen.getByRole('button', { name: 'Halaman berikutnya' }));
    await waitFor(() => expect(state.read.mock.calls.at(-1)?.[1]).toContain('cursor=' + cursor));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const count = state.read.mock.calls.length;
    english();
    expect(screen.getByLabelText('Search')).toHaveValue('SUP-001');
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeInTheDocument();
    expect(state.read).toHaveBeenCalledTimes(count);
    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    await waitFor(() =>
      expect(state.read.mock.calls.at(-1)?.[1]).toBe(
        '/api/v1/master/suppliers?page_size=25&search=SUP-001',
      ),
    );
  });
  it('empty state English dan forbidden tetap tidak membuka query tanpa read permission', async () => {
    state.read.mockResolvedValue({ items: [], next_cursor: null });
    const view = render(<PurchasingList kind="suppliers" />, { wrapper: Wrapper });
    await screen.findByText('Belum ada dokumen yang sesuai.');
    english();
    expect(screen.getByText('No matching records.')).toBeInTheDocument();
    view.unmount();
    state.permissions = [];
    state.read.mockClear();
    render(<PurchasingList kind="suppliers" />, { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission');
    expect(state.read).not.toHaveBeenCalled();
    expect(state.command).not.toHaveBeenCalled();
  });
  it('create mempertahankan semua input saat locale berubah dan mengirim payload canonical', async () => {
    render(<PurchasingList kind="suppliers" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: row.name! });
    fireEvent.click(screen.getByRole('button', { name: 'Buat konsep' }));
    fireEvent.change(screen.getByLabelText('Kode pemasok'), { target: { value: 'SUP-NEW' } });
    fireEvent.change(screen.getByLabelText('Nama pemasok'), { target: { value: 'Input tetap' } });
    fireEvent.change(screen.getByLabelText('Telepon'), { target: { value: '000456' } });
    fireEvent.change(screen.getByLabelText('Alamat'), { target: { value: 'Alamat input' } });
    fireEvent.change(screen.getByLabelText('Termin pembayaran (hari)'), {
      target: { value: '14' },
    });
    english();
    expect(screen.getByRole('form', { name: 'Purchasing form' })).toBeInTheDocument();
    expect(screen.getByLabelText('Supplier code')).toHaveValue('SUP-NEW');
    expect(screen.getByLabelText('Supplier name')).toHaveValue('Input tetap');
    expect(screen.getByLabelText('Phone')).toHaveValue('000456');
    expect(screen.getByLabelText('Address')).toHaveValue('Alamat input');
    expect(screen.getByLabelText('Payment term (days)')).toHaveValue(14);
    expect(state.command).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: '79000000-0000-4000-8000-000000000002' }),
      '/api/v1/master/suppliers',
      {
        supplier_no: 'SUP-NEW',
        name: 'Input tetap',
        phone: '000456',
        email: null,
        tax_number: null,
        default_payment_term_days: 14,
        address_json: { address: 'Alamat input' },
      },
      expect.any(String),
    );
  });
  it('profil dan edit English mempertahankan ID, versi dan nomor pajak tersamarkan yang tidak dipilih untuk diganti', async () => {
    render(<PurchasingDetail kind="suppliers" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: row.name! });
    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
    fireEvent.change(screen.getByLabelText('Nama pemasok'), { target: { value: 'Nama edit' } });
    english();
    expect(screen.getByLabelText('Supplier code')).toHaveValue('SUP-001');
    expect(screen.getByText('Tax number')).toBeInTheDocument();
    expect(screen.getByText('***6789')).toBeInTheDocument();
    expect(screen.getByLabelText('Supplier name')).toHaveValue('Nama edit');
    expect(screen.getByRole('checkbox', { name: 'Replace or clear tax number' })).not.toBeChecked();
    expect(screen.queryByLabelText('Tax number (leave blank to clear)')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command).toHaveBeenCalledWith(
      expect.anything(),
      '/api/v1/master/suppliers/' + id,
      {
        supplier_no: 'SUP-001',
        name: 'Nama edit',
        phone: '000123',
        email: row.email,
        default_payment_term_days: 14,
        address_json: { address: 'Alamat sintetis' },
        expected_version: 3,
      },
      expect.any(String),
      3,
      'PATCH',
    );
    expect(await screen.findByText('Action saved.')).toBeInTheDocument();
  });
  it('pilihan menghapus tax tetap eksplisit dan tersimpan melintasi pergantian bahasa', async () => {
    render(<PurchasingDetail kind="suppliers" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: row.name! });
    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ganti atau hapus nomor pajak' }));
    english();
    expect(screen.getByRole('checkbox', { name: 'Replace or clear tax number' })).toBeChecked();
    expect(screen.getByLabelText('Tax number (leave blank to clear)')).toHaveValue('');
    indonesian();
    expect(screen.getByRole('checkbox', { name: 'Ganti atau hapus nomor pajak' })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({ tax_number: null, expected_version: 3 }),
    );
  });
  it('error tidak pasti dapat diulang eksplisit dengan key sama setelah locale berubah', async () => {
    state.command.mockRejectedValueOnce(
      new ApiError('NETWORK_UNCERTAIN', 'synthetic', 'TRACE-LOCALE'),
    );
    render(<PurchasingDetail kind="suppliers" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: row.name! });
    fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }));
    english();
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The request could not be completed.',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Reference: TRACE-LOCALE');
    expect(state.command).toHaveBeenCalledOnce();
    indonesian();
    expect(state.command).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
    expect(state.command.mock.calls[1]).toEqual(state.command.mock.calls[0]);
  });
  it('deactivate English tetap hanya tersedia lewat permission dan payload versi existing', async () => {
    state.permissions = ['master.supplier.read', 'master.supplier.deactivate'];
    render(<PurchasingDetail kind="suppliers" id={id} />, { wrapper: Wrapper });
    await screen.findByRole('heading', { name: row.name! });
    english();
    expect(screen.queryByRole('button', { name: 'Edit draft' })).not.toBeInTheDocument();
    expect(state.command).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate supplier' }));
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command).toHaveBeenCalledWith(
      expect.anything(),
      '/api/v1/master/suppliers/' + id + '/deactivate',
      { expected_version: 3 },
      expect.any(String),
      3,
      'POST',
    );
  });
  it('read error English menyembunyikan data lama dan memberi panduan aman', async () => {
    render(<PurchasingList kind="suppliers" />, { wrapper: Wrapper });
    await screen.findByRole('link', { name: row.name! });
    english();
    state.read.mockRejectedValueOnce(new ApiError('FORBIDDEN', 'synthetic', 'TRACE-DENIED', 403));
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have permission for this action.',
    );
    expect(screen.queryByRole('link', { name: row.name! })).not.toBeInTheDocument();
  });
  it('terjemahan wrapper error mempertahankan kode field, pesan server dan request reference', () => {
    const error = new ApiError('VALIDATION_FAILED', 'synthetic', 'TRACE-FIELD', 422, [
      { field: 'supplier_no', code: 'REQUIRED', message: 'SERVER_GUIDANCE' },
    ]);
    expect(purchasingError(error, 'en-US')).toBe(
      'Check the document fields and quantities. supplier_no: SERVER_GUIDANCE Reference: TRACE-FIELD',
    );
    expect(purchasingError(error)).toContain('Periksa isian dan kuantitas dokumen.');
  });
});
