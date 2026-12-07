// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReturnFeeForm } from '../app/master/return-fees/return-fee-form';

// FEE-01 (Owner 2026-12-07, provisional): restocking fee settings.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-zone',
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

vi.mock('../app/components/protected', () => ({
  Protected: ({ children }: { children: ReactNode }) => children,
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

describe('FEE-01 biaya restocking retur', () => {
  it('Pemilik mengisi persen dan menyimpan dengan versi terakhir; lebih dari 50% tidak bisa disimpan', async () => {
    session.profile.permissions = ['return.sales.read', 'master.return_fee.manage'];
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_input, init) =>
        init?.method === 'PUT'
          ? respond({ sellable_pct: '10.00', damaged_pct: '20.00', version_no: 1 })
          : respond({ sellable_pct: '0.00', damaged_pct: '0.00', version_no: null }),
      );
    render(<ReturnFeeForm />, { wrapper });
    const sellable = await screen.findByLabelText('Barang utuh / layak jual (%)');
    expect(sellable).toHaveValue('0');
    const save = screen.getByRole('button', { name: 'Simpan biaya restocking' });
    fireEvent.change(sellable, { target: { value: '60' } });
    expect(save).toBeDisabled();
    fireEvent.change(sellable, { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Barang rusak / kemasan terbuka (%)'), {
      target: { value: '20' },
    });
    fireEvent.click(save);
    expect(await screen.findByText(/Biaya restocking tersimpan/u)).toBeInTheDocument();
    const put = fetch.mock.calls.find(([, i]) => i?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]!.body))).toEqual({
      sellable_pct: '10',
      damaged_pct: '20',
      expected_version: null,
    });
  });

  it('tanpa izin mengatur: hanya melihat', async () => {
    session.profile.permissions = ['return.sales.read'];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      respond({ sellable_pct: '10.00', damaged_pct: '20.00', version_no: 1 }),
    );
    render(<ReturnFeeForm />, { wrapper });
    expect(await screen.findByLabelText('Barang rusak / kemasan terbuka (%)')).toHaveValue('20');
    expect(screen.getByText('Hanya Pemilik yang bisa mengubah persen ini.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Simpan biaya restocking' }),
    ).not.toBeInTheDocument();
  });
});
