// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PurchaseReturnRequest, PurchaseReturns } from '../app/purchasing/returns/purchase-returns';

// AP-03: request a return from a posted goods receipt; send it to the supplier.
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-pr',
  profile: {
    permissions: ['purchase.return.read', 'purchase.return.create', 'purchase.return.dispatch'],
    user: { id: 'ff000000-0000-4000-8000-000000000001' },
    session: {
      id: 'ff000000-0000-4000-8000-000000000002',
      context: { company_id: 'ff000000-0000-4000-8000-000000000003' },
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
const receipt = 'ff000000-0000-4000-8000-000000000010';
const line = 'ff000000-0000-4000-8000-000000000011';
const reason = 'ff000000-0000-4000-8000-000000000012';
const ret = 'ff000000-0000-4000-8000-000000000020';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('AP-03 retur pembelian', () => {
  it('ajukan retur dari penerimaan: jumlah dan alasan wajib, dikirim sekali', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => respond({ id: ret, status: 'REQUESTED' }, 201));
    render(
      <PurchaseReturnRequest
        locale="id-ID"
        receiptId={receipt}
        lines={[{ id: line, sku_id: 'x', accepted_qty_base: '10.0000', line_no: 1 }]}
        reasons={[{ id: reason, name: 'Barang cacat' }]}
      />,
      { wrapper },
    );
    const submit = screen.getByRole('button', { name: 'Ajukan retur' });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Jumlah retur baris 1'), { target: { value: '3' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Alasan'), { target: { value: reason } });
    fireEvent.change(screen.getByLabelText('Catatan'), { target: { value: ' Retak ' } });
    fireEvent.click(submit);
    expect(
      await screen.findByText('Retur ke pemasok diajukan dan menunggu persetujuan Pemeriksa.'),
    ).toBeInTheDocument();
    const call = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(call[0])).toMatch(/\/purchase-returns$/u);
    expect(JSON.parse(String(call[1]!.body))).toEqual({
      goods_receipt_id: receipt,
      reason_code_id: reason,
      notes: 'Retak',
      lines: [{ goods_receipt_item_id: line, qty_base: '3' }],
    });
  });

  it('daftar retur: kirim hanya setelah disetujui Pemeriksa, memakai versi; yang sudah dikirim tanpa tombol', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) =>
      init?.method === 'POST'
        ? respond({ id: ret, status: 'DISPATCHED', offset_amount: '40.00' })
        : respond({
            items: [
              {
                id: ret,
                supplier_name: 'CV Semen Jaya',
                goods_receipt_no: 'GR-0001',
                return_date: '2026-12-04',
                status: 'APPROVED',
                settlement_type: null,
                return_value: '30000.00',
                offset_amount: '0.00',
                version_no: 2,
                approval_status: 'APPROVED',
              },
              {
                id: 'ff000000-0000-4000-8000-000000000022',
                supplier_name: 'CV Semen Jaya',
                goods_receipt_no: 'GR-0003',
                return_date: '2026-12-04',
                status: 'REQUESTED',
                settlement_type: null,
                return_value: '5000.00',
                offset_amount: '0.00',
                version_no: 1,
                approval_status: 'PENDING',
              },
              {
                id: 'ff000000-0000-4000-8000-000000000021',
                supplier_name: 'CV Semen Jaya',
                goods_receipt_no: 'GR-0002',
                return_date: '2026-12-03',
                status: 'DISPATCHED',
                settlement_type: 'PAYABLE_OFFSET',
                return_value: '10000.00',
                offset_amount: '10000.00',
                version_no: 2,
              },
            ],
          }),
    );
    render(<PurchaseReturns locale="id-ID" />, { wrapper });
    expect(await screen.findByText('Memotong hutang')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Kirim ke pemasok GR-0002' }),
    ).not.toBeInTheDocument();
    // Waiting for the Pemeriksa: no send and no cancel yet.
    expect(screen.getByText('Menunggu Pemeriksa')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Kirim ke pemasok GR-0003' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Batalkan GR-0003' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Batalkan GR-0001' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kirim ke pemasok GR-0001' }));
    expect(
      await screen.findByText('Barang dikirim ke pemasok. Hutang berkurang Rp 40.00.'),
    ).toBeInTheDocument();
    const call = fetch.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(String(call[0])).toContain(`/purchase-returns/${ret}/dispatch`);
    expect(JSON.parse(String(call[1]!.body))).toEqual({ expected_version: 2 });
  });
});
