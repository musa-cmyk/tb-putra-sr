// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerDepositPanel } from '../app/master/customers/customer-deposit-panel';

// DEP-01 (Owner 2026-12-06): deposit balance and a top-up at the counter.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-dep',
  profile: {
    permissions: ['finance.deposit.read', 'finance.deposit.topup'],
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
const customer = 'dd100000-0000-4000-8000-000000000010';
const cash = 'dd100000-0000-4000-8000-000000000020';
const transfer = 'dd100000-0000-4000-8000-000000000021';
const methods = [
  { id: cash, name: 'Tunai', method_type: 'CASH', active: true },
  { id: transfer, name: 'Transfer bank', method_type: 'BANK_TRANSFER', active: true },
  {
    id: 'dd100000-0000-4000-8000-000000000022',
    name: 'Kredit',
    method_type: 'CREDIT',
    active: true,
  },
];
const deposit = {
  customer_id: customer,
  balance: '250000.00',
  entries: [
    {
      id: 'dd100000-0000-4000-8000-000000000030',
      occurred_at: '2026-12-06T01:00:00.000Z',
      entry_type: 'TOPUP',
      amount_delta: '250000.00',
      method_type: 'CASH',
      reference_no: null,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DEP-01 deposit pelanggan', () => {
  it('menampilkan saldo; setoran transfer wajib referensi lalu tersimpan sekali', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST')
        return respond({ amount: '50000.00', balance: '300000.00' }, 201);
      if (url.includes('/payment-methods')) return respond(methods);
      return respond(deposit);
    });
    render(<CustomerDepositPanel customerId={customer} />, { wrapper });
    expect(await screen.findByText('Rp 250.000')).toBeInTheDocument();
    expect(screen.getByText(/Setoran Rp 250\.000/u)).toBeInTheDocument();
    await screen.findByRole('option', { name: 'Transfer bank' });
    // Credit is not a way to leave money with the store.
    expect(screen.queryByRole('option', { name: 'Kredit' })).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Simpan setoran' });
    fireEvent.change(screen.getByLabelText('Jumlah setoran (Rp)'), { target: { value: '50000' } });
    fireEvent.change(screen.getByLabelText('Cara bayar'), { target: { value: transfer } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nomor referensi transfer/QRIS'), {
      target: { value: ' TRF 9 ' },
    });
    fireEvent.click(save);
    expect(
      await screen.findByText(
        'Setoran Rp 50000.00 tersimpan. Saldo deposit sekarang Rp 300000.00.',
      ),
    ).toBeInTheDocument();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/customers/${customer}/deposits/topups`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      payment_method_id: transfer,
      amount: '50000',
      reference_no: 'TRF 9',
    });
  });

  it('tunai: tanpa referensi, uang masuk laci; tanpa izin setor hanya melihat saldo', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
      String(input).includes('/payment-methods') ? respond(methods) : respond(deposit),
    );
    const view = render(<CustomerDepositPanel customerId={customer} />, { wrapper });
    await screen.findByRole('option', { name: 'Tunai' });
    fireEvent.change(screen.getByLabelText('Jumlah setoran (Rp)'), { target: { value: '1000' } });
    fireEvent.change(screen.getByLabelText('Cara bayar'), { target: { value: cash } });
    expect(screen.getByText(/masuk ke laci kas Anda/u)).toBeInTheDocument();
    expect(screen.queryByLabelText('Nomor referensi transfer/QRIS')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Simpan setoran' })).toBeEnabled();
    view.unmount();
    const before = [...session.profile.permissions];
    session.profile.permissions = ['finance.deposit.read'];
    try {
      render(<CustomerDepositPanel customerId={customer} />, { wrapper });
      expect(await screen.findByText('Rp 250.000')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Simpan setoran' })).not.toBeInTheDocument();
    } finally {
      session.profile.permissions = before;
    }
  });
});
