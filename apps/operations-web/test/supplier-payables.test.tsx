// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SupplierPayables } from '../app/purchasing/payables/supplier-payables';

// AP-02: remaining supplier payables and paying a supplier by transfer.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-ap',
  profile: {
    permissions: ['payable.payment.read', 'payable.payment.create', 'payable.payment.post'],
    user: { id: 'ee000000-0000-4000-8000-000000000001' },
    session: {
      id: 'ee000000-0000-4000-8000-000000000002',
      context: { company_id: 'ee000000-0000-4000-8000-000000000003' },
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
const branch = 'ee000000-0000-4000-8000-000000000010';
const supplier = 'ee000000-0000-4000-8000-000000000020';
const invoice = (id: string, no: string, remaining: string, overdue = 0) => ({
  id,
  branch_id: branch,
  supplier_id: supplier,
  supplier_name: 'CV Semen Jaya',
  supplier_invoice_no: no,
  invoice_date: '2026-11-01',
  due_date: '2026-12-01',
  original_amount: '1000000.00',
  remaining_amount: remaining,
  version_no: 2,
  days_overdue: overdue,
});
const a = 'ee000000-0000-4000-8000-000000000031';
const b = 'ee000000-0000-4000-8000-000000000032';
const transfer = 'ee000000-0000-4000-8000-000000000041';
const bank = 'ee000000-0000-4000-8000-000000000051';
const payment = 'ee000000-0000-4000-8000-000000000061';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AP-02 hutang dan bayar pemasok', () => {
  it('menampilkan sisa hutang; bayar transfer dua tagihan lalu dibukukan sekali', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/supplier-payments'))
        return respond({ id: payment, version_no: 1, status: 'DRAFT' }, 201);
      if (init?.method === 'POST')
        return respond({
          id: payment,
          version_no: 2,
          status: 'POSTED',
          total_amount: '1500000.00',
        });
      if (url.includes('/payment-methods'))
        return respond([
          { id: transfer, name: 'Transfer bank', method_type: 'BANK_TRANSFER', active: true },
          {
            id: 'ee000000-0000-4000-8000-000000000042',
            name: 'QRIS',
            method_type: 'QRIS',
            active: true,
          },
        ]);
      if (url.includes('/banks')) return respond([{ id: bank, name: 'BCA Toko', active: true }]);
      return respond({
        items: [invoice(a, 'INV-A', '1000000.00', 3), invoice(b, 'INV-B', '800000.00')],
        total_remaining: '1800000.00',
      });
    });
    render(<SupplierPayables locale="id-ID" />, { wrapper });
    expect(await screen.findByText('Rp 1.800.000')).toBeInTheDocument();
    expect(screen.getByText('Lewat 3 hari')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bayar CV Semen Jaya INV-A' }));
    const save = await screen.findByRole('button', { name: 'Simpan pembayaran' });
    expect(save).toBeDisabled();
    await screen.findByRole('option', { name: 'Transfer bank' });
    // QRIS is not a supplier payment method.
    expect(screen.queryByRole('option', { name: 'QRIS' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Jumlah dibayar untuk INV-A'), {
      target: { value: '1000000' },
    });
    fireEvent.change(screen.getByLabelText('Jumlah dibayar untuk INV-B'), {
      target: { value: '900000' },
    });
    fireEvent.change(screen.getByLabelText('Cara bayar'), { target: { value: transfer } });
    await screen.findByRole('option', { name: 'BCA Toko' });
    fireEvent.change(screen.getByLabelText('Dari rekening toko'), { target: { value: bank } });
    fireEvent.change(screen.getByLabelText('Nomor referensi transfer'), {
      target: { value: 'TRF 01' },
    });
    // More than what is owed on INV-B is not allowed.
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Jumlah dibayar untuk INV-B'), {
      target: { value: '500000' },
    });
    expect(screen.getByText('Rp 1.500.000')).toBeInTheDocument();
    fireEvent.click(save);
    expect(
      await screen.findByText('Pembayaran Rp 1500000.00 ke CV Semen Jaya sudah dibukukan.'),
    ).toBeInTheDocument();
    const posts = fetch.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(String(posts[0]![0])).toMatch(/\/supplier-payments$/u);
    expect(JSON.parse(String(posts[0]![1]!.body))).toEqual({
      branch_id: branch,
      supplier_id: supplier,
      payment_method_id: transfer,
      bank_id: bank,
      reference_no: 'TRF 01',
      allocations: [
        { supplier_invoice_id: a, amount: '1000000.00' },
        { supplier_invoice_id: b, amount: '500000.00' },
      ],
    });
    expect(String(posts[1]![0])).toContain(`/supplier-payments/${payment}/post`);
    expect(JSON.parse(String(posts[1]![1]!.body))).toEqual({ expected_version: 1 });
  });

  it('tanpa izin bayar: hanya melihat; tanpa hutang: pesan kosong', async () => {
    const before = [...session.profile.permissions];
    session.profile.permissions = ['payable.payment.read'];
    try {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        respond({ items: [invoice(a, 'INV-A', '10.00')], total_remaining: '10.00' }),
      );
      const view = render(<SupplierPayables locale="id-ID" />, { wrapper });
      expect(await screen.findByText('INV-A')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Bayar/u })).not.toBeInTheDocument();
      view.unmount();
      vi.restoreAllMocks();
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
        respond({ items: [], total_remaining: '0.00' }),
      );
      render(<SupplierPayables locale="id-ID" />, { wrapper });
      expect(
        await screen.findByText('Tidak ada hutang ke pemasok yang belum dibayar.'),
      ).toBeInTheDocument();
    } finally {
      session.profile.permissions = before;
    }
  });
});
