// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportWorkspace } from '../app/admin/import/import-workspace';

// IMP-01 (Owner 2026-12-08): legacy customers from the CSV template.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-import',
  profile: {
    permissions: [] as string[],
    user: { id: 'e0000000-0000-4000-8000-000000000001' },
    session: {
      id: 'e0000000-0000-4000-8000-000000000002',
      version_no: 1,
      context: {
        company_id: 'e0000000-0000-4000-8000-000000000003',
        branch_id: 'e0000000-0000-4000-8000-000000000004',
        warehouse_id: 'e0000000-0000-4000-8000-000000000005',
        counter_id: 'e0000000-0000-4000-8000-000000000006',
      },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/lib/i18n', async (original) => ({
  ...(await original<object>()),
  useLocale: () => ({ locale: 'id-ID', setLocale: () => undefined, t: (k: string) => k }),
}));

const respond = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ data, meta: { request_id: 'x', server_time: 'x' } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const ID = 'e0000000-0000-4000-8000-0000000000aa';
const batch = (status: string, version_no: number, summary: Record<string, unknown> = {}) => ({
  id: ID,
  status,
  version_no,
  import_type: 'CUSTOMER',
  created_by: session.profile.user.id,
  approval_request_id: status === 'NEEDS_REVIEW' ? 'e0000000-0000-4000-8000-0000000000bb' : null,
  summary,
});

describe('IMP-01 impor data lama pelanggan', () => {
  it('Pemilik mengunggah CSV: dibuat, diunggah, dipetakan dan diperiksa berurutan, lalu menunggu Pemeriksa', async () => {
    session.profile.permissions = ['migration.read', 'migration.manage', 'migration.validate'];
    const summary = { total: 2, valid: 2, error: 0, create: 2, replay: 0 };
    let status = 'DRAFT';
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method !== 'POST')
        return url.includes('/preview')
          ? respond({
              ...batch(status, 5, summary),
              rows: [
                {
                  row_ref: 'baris 2',
                  normalized: { customer_no: 'LAMA-1', name: 'Toko A', customer_type_code: 'UMUM' },
                  validation_status: 'VALID',
                  issues: [],
                },
              ],
            })
          : respond([]);
      if (url.endsWith('/migration-batches')) return respond(batch('DRAFT', 1), 201);
      if (url.endsWith('/files')) return respond(batch('FILE_UPLOADED', 2), 201);
      if (url.endsWith('/map')) return respond(batch('MAPPED', 3));
      status = 'NEEDS_REVIEW';
      return respond(batch('NEEDS_REVIEW', 5, summary), 202);
    });
    render(<ImportWorkspace />, { wrapper });
    const input = screen.getByLabelText('File CSV');
    const file = new File(
      ['kode_pelanggan;nama;jenis_pelanggan\nLAMA-1;Toko A;UMUM\n'],
      'pelanggan.csv',
      {
        type: 'text/csv',
      },
    );
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Unggah dan periksa' }));
    expect(
      await screen.findByText('2 baris: 2 siap, 0 perlu diperbaiki.', { selector: 'div' }),
    ).toBeInTheDocument();
    const posts = fetch.mock.calls.filter(([, i]) => i?.method === 'POST').map(([u]) => String(u));
    expect(posts.map((u) => u.replace(/.*migration-batches/u, ''))).toEqual([
      '',
      `/${ID}/files`,
      `/${ID}/map`,
      `/${ID}/validate`,
    ]);
    const upload = fetch.mock.calls.find(([u]) => String(u).endsWith('/files'))!;
    const body = JSON.parse(String(upload[1]!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ expected_version: 1, file_name: 'pelanggan.csv' });
    expect(atob(String(body.content_base64))).toContain('LAMA-1;Toko A;UMUM');
    expect(
      await screen.findByText(/Minta Pemeriksa membuka menu Persetujuan/u),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Simpan ke aplikasi' })).not.toBeInTheDocument();
  });

  it('Pemeriksa hanya bisa melihat: tanpa unggah, tanpa simpan', async () => {
    session.profile.permissions = ['migration.read', 'migration.approve'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond([]));
    render(<ImportWorkspace />, { wrapper });
    expect(
      await screen.findByRole('button', { name: 'Unduh template pelanggan.csv' }),
    ).toBeEnabled();
    expect(screen.queryByLabelText('File CSV')).not.toBeInTheDocument();
  });

  it('IMP-02 Pemeriksa menyetujui semua harga dari impor barang dengan satu tombol', async () => {
    session.profile.permissions = ['migration.read', 'migration.approve'];
    let pending = 2;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/price-approvals')) {
        pending = 0;
        return respond({ total: 2, pending: 0, approved: 2, failed: 0 });
      }
      if (url.includes('/preview'))
        return respond({
          ...batch('COMMITTED', 9, { total: 1, valid: 1, error: 0 }),
          import_type: 'PRODUCT',
          prices: { total: 2, pending, approved: 2 - pending },
          rows: [
            {
              row_ref: 'baris 2',
              normalized: { sku: 'SMN-50', name: 'Semen', category: 'SEMEN' },
              validation_status: 'COMMITTED',
              issues: [],
            },
          ],
        });
      if (init?.method !== 'POST')
        return respond([{ ...batch('COMMITTED', 9, { total: 1 }), import_type: 'PRODUCT' }]);
      return respond({});
    });
    render(<ImportWorkspace />, { wrapper });
    fireEvent.change(screen.getByLabelText('Jenis data'), { target: { value: 'PRODUCT' } });
    expect(screen.getByRole('button', { name: 'Unduh template barang.csv' })).toBeEnabled();
    const history = await screen.findByLabelText('Riwayat impor');
    await screen.findByRole('option', { name: /Tersimpan/u });
    fireEvent.change(history, { target: { value: ID } });
    expect(await screen.findByText('SMN-50')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Setujui semua harga (2)' }));
    expect(
      await screen.findByText('2 dari 2 harga sudah disetujui.', { selector: 'div' }),
    ).toBeInTheDocument();
    const call = fetch.mock.calls.find(([u]) => String(u).includes('/price-approvals'))!;
    expect(call[1]!.method).toBe('POST');
    expect(screen.queryByLabelText('File CSV')).not.toBeInTheDocument();
  });

  it('IMP-03 stok awal: template stok-awal.csv dan kolom SKU/lokasi/jumlah', async () => {
    session.profile.permissions = ['migration.read', 'migration.manage', 'migration.validate'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/preview'))
        return respond({
          ...batch('VALIDATED', 4, { total: 1, valid: 0, error: 1 }),
          import_type: 'OPENING_STOCK',
          rows: [
            {
              row_ref: 'baris 2',
              normalized: { sku: 'SMN-50', location: 'GDG-UTAMA', quantity: '1.500' },
              validation_status: 'ERROR',
              issues: ['lokasi "GDG-UTAMA" belum ada atau bukan lokasi gudang'],
            },
          ],
        });
      return respond([{ ...batch('VALIDATED', 4, { total: 1 }), import_type: 'OPENING_STOCK' }]);
    });
    render(<ImportWorkspace />, { wrapper });
    fireEvent.change(screen.getByLabelText('Jenis data'), { target: { value: 'OPENING_STOCK' } });
    expect(screen.getByRole('button', { name: 'Unduh template stok-awal.csv' })).toBeEnabled();
    const history = await screen.findByLabelText('Riwayat impor');
    await screen.findByRole('option', { name: /Perlu diperbaiki/u });
    fireEvent.change(history, { target: { value: ID } });
    expect(await screen.findByText('GDG-UTAMA')).toBeInTheDocument();
    expect(screen.getByText('1.500')).toBeInTheDocument();
    expect(screen.getByText(/bukan lokasi gudang/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Periksa ulang' })).toBeEnabled();
  });

  it('IMP-04 deposit awal: template deposit-awal.csv', async () => {
    session.profile.permissions = ['migration.read', 'migration.manage', 'migration.validate'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond([]));
    render(<ImportWorkspace />, { wrapper });
    fireEvent.change(screen.getByLabelText('Jenis data'), { target: { value: 'OPENING_DEPOSIT' } });
    expect(
      await screen.findByRole('button', { name: 'Unduh template deposit-awal.csv' }),
    ).toBeEnabled();
    expect(screen.getByLabelText('File CSV')).toBeEnabled();
  });

  it('IMP-05 piutang awal: template piutang-awal.csv dan cara melunasi', async () => {
    session.profile.permissions = ['migration.read'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/preview')
        ? respond({
            ...batch('RECONCILED', 9, { total: 1, valid: 1, error: 0 }),
            import_type: 'OPENING_RECEIVABLE',
            rows: [
              {
                row_ref: 'baris 2',
                normalized: { document_no: 'LAMA-001', customer_no: 'PLG-1', amount: '150.000' },
                validation_status: 'COMMITTED',
                issues: [],
              },
            ],
          })
        : respond([{ ...batch('RECONCILED', 9, { total: 1 }), import_type: 'OPENING_RECEIVABLE' }]),
    );
    render(<ImportWorkspace />, { wrapper });
    fireEvent.change(screen.getByLabelText('Jenis data'), {
      target: { value: 'OPENING_RECEIVABLE' },
    });
    expect(screen.getByRole('button', { name: 'Unduh template piutang-awal.csv' })).toBeEnabled();
    const history = await screen.findByLabelText('Riwayat impor');
    await screen.findByRole('option', { name: /Selesai/u });
    fireEvent.change(history, { target: { value: ID } });
    expect(await screen.findByText('LAMA-001')).toBeInTheDocument();
    expect(screen.getByText(/dengan nomor nota lama/u)).toBeInTheDocument();
  });

  it('IMP-06 pemasok dan utang awal: template pemasok.csv dan utang-awal.csv', async () => {
    session.profile.permissions = ['migration.read', 'migration.manage', 'migration.validate'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond([]));
    render(<ImportWorkspace />, { wrapper });
    fireEvent.change(screen.getByLabelText('Jenis data'), { target: { value: 'SUPPLIER' } });
    expect(await screen.findByRole('button', { name: 'Unduh template pemasok.csv' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Jenis data'), { target: { value: 'OPENING_PAYABLE' } });
    expect(
      await screen.findByRole('button', { name: 'Unduh template utang-awal.csv' }),
    ).toBeEnabled();
  });
});
