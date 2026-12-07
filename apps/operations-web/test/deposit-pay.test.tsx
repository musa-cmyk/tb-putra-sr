// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DepositPay } from '../app/finance/receivables/[customerId]/deposit-pay';

// DEP-02 (Owner 2026-12-06): pay an open invoice with deposit money.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-dep2',
  profile: {
    permissions: ['finance.deposit.read', 'finance.deposit.apply'],
    user: { id: 'dd200000-0000-4000-8000-000000000001' },
    session: {
      id: 'dd200000-0000-4000-8000-000000000002',
      context: { company_id: 'dd200000-0000-4000-8000-000000000003' },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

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
const customer = 'dd200000-0000-4000-8000-000000000010';
const invoice = 'dd200000-0000-4000-8000-000000000020';
const invoices = [{ id: invoice, document_no: 'INV-7', balance: '100000.00' }];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DEP-02 bayar pakai deposit', () => {
  it('tidak bisa melebihi saldo atau sisa utang; kirim sekali lalu memuat ulang', async () => {
    const onDone = vi.fn();
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_input, init) =>
        init?.method === 'POST'
          ? respond({ amount: '60000.00', invoice_no: 'INV-7', invoice_remaining: '40000.00' }, 201)
          : respond({ balance: '80000.00' }),
      );
    render(
      <DepositPay locale="id-ID" customerId={customer} invoices={invoices} onDone={onDone} />,
      { wrapper },
    );
    expect(await screen.findByText('Rp 80.000')).toBeInTheDocument();
    const pay = screen.getByRole('button', { name: 'Bayar pakai deposit' });
    fireEvent.change(screen.getByLabelText('Faktur'), { target: { value: invoice } });
    fireEvent.change(screen.getByLabelText('Jumlah dipakai (Rp)'), { target: { value: '80001' } });
    expect(pay).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Jumlah dipakai (Rp)'), { target: { value: '60000' } });
    fireEvent.click(pay);
    expect(
      await screen.findByText(
        'Rp 60000.00 dari deposit dipakai untuk INV-7. Sisa utang faktur Rp 40000.00.',
      ),
    ).toBeInTheDocument();
    expect(onDone).toHaveBeenCalled();
    const post = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(post[0])).toContain(`/customers/${customer}/deposits/applications`);
    expect(JSON.parse(String(post[1]!.body))).toEqual({
      sales_invoice_id: invoice,
      amount: '60000',
    });
  });

  it('tanpa izin atau tanpa faktur terbuka tidak tampil', () => {
    const before = [...session.profile.permissions];
    session.profile.permissions = ['finance.deposit.read'];
    try {
      const { container } = render(
        <DepositPay locale="id-ID" customerId={customer} invoices={invoices} onDone={() => {}} />,
        { wrapper },
      );
      expect(container).toBeEmptyDOMElement();
    } finally {
      session.profile.permissions = before;
    }
    const { container } = render(
      <DepositPay locale="id-ID" customerId={customer} invoices={[]} onDone={() => {}} />,
      { wrapper },
    );
    expect(container).toBeEmptyDOMElement();
  });
});
