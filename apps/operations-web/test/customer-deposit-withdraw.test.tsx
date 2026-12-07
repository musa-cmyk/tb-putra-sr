// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerDepositPanel } from '../app/master/customers/customer-deposit-panel';

// DEP-03 (Owner 2026-12-06): deposit withdrawal - Pemeriksa approves, then paid once.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-dep',
  profile: {
    permissions: ['finance.deposit.read', 'finance.deposit.withdraw'],
    user: { id: 'dd100000-0000-4000-8000-000000000001' },
    session: {
      id: 'dd100000-0000-4000-8000-000000000002',
      version_no: 1,
      context: { company_id: 'dd100000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('../app/lib/i18n', async (original) => ({
  ...(await original<object>()),
  useLocale: () => ({ locale: 'id-ID', setLocale: () => undefined }),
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
const customer = 'dd300000-0000-4000-8000-000000000010';
const bank = 'dd300000-0000-4000-8000-000000000020';
const deposit = { customer_id: customer, balance: '100.00', entries: [] };
const row = (id: string, extra: object) => ({
  id: `dd300000-0000-4000-8000-0000000000${id}`,
  amount: '40.00',
  reason: 'Proyek batal',
  approval_no: null,
  reference_no: null,
  ...extra,
});
const withdrawals = {
  items: [
    row('31', {
      status: 'APPROVED',
      method_type: 'CASH',
      approval_status: 'APPROVED',
      version_no: 2,
    }),
    row('32', {
      status: 'APPROVED',
      method_type: 'BANK_TRANSFER',
      approval_status: 'APPROVED',
      version_no: 2,
    }),
    row('33', {
      status: 'REQUESTED',
      method_type: 'CASH',
      approval_status: 'REJECTED',
      version_no: 1,
    }),
    row('34', {
      status: 'REQUESTED',
      method_type: 'CASH',
      approval_status: 'PENDING',
      version_no: 1,
    }),
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DEP-03 tarik deposit', () => {
  it('ajukan penarikan dengan alasan; menunggu Pemeriksa', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST') return respond({ amount: '60.00' }, 201);
      if (url.includes('/withdrawals')) return respond({ items: [] });
      if (url.includes('/banks')) return respond([]);
      return respond(deposit);
    });
    render(<CustomerDepositPanel customerId={customer} />, { wrapper });
    const submit = await screen.findByRole('button', { name: 'Ajukan penarikan' });
    fireEvent.change(screen.getByLabelText('Jumlah ditarik (Rp)'), { target: { value: '60' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Alasan penarikan'), {
      target: { value: ' Proyek batal ' },
    });
    fireEvent.click(submit);
    expect(
      await screen.findByText(/Penarikan Rp 60\.00 diajukan\. Tunggu persetujuan Pemeriksa/u),
    ).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/customers/${customer}/deposits/withdrawals`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      method_type: 'CASH',
      amount: '60',
      reason: 'Proyek batal',
    });
  });

  it('yang disetujui dibayar: tunai langsung, transfer wajib rekening dan referensi; yang ditolak bisa dibatalkan', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond(url.endsWith('/cancel') ? { status: 'CANCELLED' } : { balance: '60.00' });
      if (url.includes('/withdrawals')) return respond(withdrawals);
      if (url.includes('/banks')) return respond([{ id: bank, name: 'BCA Toko', active: true }]);
      return respond(deposit);
    });
    render(<CustomerDepositPanel customerId={customer} />, { wrapper });
    expect(await screen.findByText(/Ditolak Pemeriksa/u)).toBeInTheDocument();
    expect(screen.getByText(/Menunggu Pemeriksa/u)).toBeInTheDocument();
    // Only approved or rejected requests can be cancelled; the pending one cannot.
    expect(screen.getAllByRole('button', { name: 'Batalkan' })).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Bayarkan tunai' }));
    expect(
      await screen.findByText('Penarikan dibayarkan. Saldo deposit sekarang Rp 60.00.'),
    ).toBeInTheDocument();
    const cashPay = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(cashPay[0])).toContain(
      '/deposits/withdrawals/dd300000-0000-4000-8000-000000000031/pay',
    );
    expect(JSON.parse(String(cashPay[1]!.body))).toEqual({ expected_version: 2 });
    const record = screen.getByRole('button', { name: 'Catat transfer' });
    expect(record).toBeDisabled();
    await screen.findByRole('option', { name: 'BCA Toko' });
    fireEvent.change(screen.getByLabelText('Rekening toko'), { target: { value: bank } });
    fireEvent.change(screen.getByLabelText('Nomor referensi transfer'), {
      target: { value: 'TF 1' },
    });
    fireEvent.click(record);
    await screen.findAllByText('Penarikan dibayarkan. Saldo deposit sekarang Rp 60.00.');
    const posts = fetch.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(JSON.parse(String(posts[1]![1]!.body))).toEqual({
      expected_version: 2,
      bank_id: bank,
      reference_no: 'TF 1',
    });
  });

  it('tanpa izin tarik: bagian penarikan tidak muncul', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond(deposit));
    const before = [...session.profile.permissions];
    session.profile.permissions = ['finance.deposit.read'];
    try {
      render(<CustomerDepositPanel customerId={customer} />, { wrapper });
      expect(await screen.findByText('Rp 100')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Ajukan penarikan' })).not.toBeInTheDocument();
    } finally {
      session.profile.permissions = before;
    }
  });
});
