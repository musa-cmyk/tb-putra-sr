// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SalesVoidView, type VoidContext } from '../app/sales/orders/[orderId]/void/sales-void';

// VOID-01 (Owner decisions 2026-11-22; Lock API SAL-09): the cashier sees what a void returns and
// can only request it; the Pemeriksa approves elsewhere.
const base: VoidContext = {
  order: {
    id: 'da000000-0000-4000-8000-0000000000c1',
    document_no: 'DEMO-SO-000012',
    status: 'POSTED',
    version_no: 4,
  },
  invoice: {
    document_no: 'DEMO-INV-000009',
    original_amount: '130000.00',
    invoice_date: '2026-11-22',
  },
  refund_amount: '130000.00',
  drawer: {
    id: 'da000000-0000-4000-8000-0000000000c2',
    document_no: 'KAS-000003',
    expected_amount: '450000.00',
  },
  eligible: true,
  blockers: [],
  reasons: [
    {
      id: 'da000000-0000-4000-8000-0000000000c3',
      name: 'Salah input transaksi',
      requires_note: false,
    },
    { id: 'da000000-0000-4000-8000-0000000000c4', name: 'Lainnya', requires_note: true },
  ],
  current: null,
};
const view = (data: VoidContext, onSubmit = vi.fn()) => {
  render(
    <SalesVoidView
      data={data}
      locale="id-ID"
      busy={false}
      sent={false}
      problem={null}
      onSubmit={onSubmit}
    />,
  );
  return onSubmit;
};

describe('VOID-01 halaman batal penjualan', () => {
  afterEach(cleanup);

  it('menampilkan uang yang dikembalikan dan laci kasnya, lalu mengirim alasan', async () => {
    const onSubmit = view(base);
    expect(screen.getAllByText('Rp 130.000', { selector: 'dd' })).toHaveLength(2);
    expect(screen.getByText(/KAS-000003/)).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Ajukan pembatalan' });
    expect(submit).toBeDisabled();
    await userEvent.selectOptions(
      screen.getByLabelText('Alasan pembatalan'),
      'Salah input transaksi',
    );
    await userEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith({
      reason_code_id: 'da000000-0000-4000-8000-0000000000c3',
      note: '',
    });
  });

  it('alasan yang wajib catatan tidak bisa dikirim tanpa catatan', async () => {
    const onSubmit = view(base);
    await userEvent.selectOptions(screen.getByLabelText('Alasan pembatalan'), 'Lainnya');
    expect(screen.getByRole('button', { name: 'Ajukan pembatalan' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Catatan (wajib untuk alasan ini)'), 'Dobel input');
    await userEvent.click(screen.getByRole('button', { name: 'Ajukan pembatalan' }));
    expect(onSubmit).toHaveBeenCalledWith({
      reason_code_id: 'da000000-0000-4000-8000-0000000000c4',
      note: 'Dobel input',
    });
  });

  it('menjelaskan penghalang dan tidak menampilkan formulir', () => {
    view({ ...base, eligible: false, drawer: null, blockers: ['NOT_TODAY', 'DRAWER_REQUIRED'] });
    expect(screen.getByText(/hari yang sama/)).toBeInTheDocument();
    expect(screen.getByText(/Buka laci kas Anda/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajukan pembatalan' })).toBeNull();
  });

  it('pengajuan yang menunggu menautkan ke persetujuan; yang selesai ditandai batal', () => {
    view({
      ...base,
      eligible: false,
      blockers: ['PENDING_REQUEST'],
      current: {
        id: 'da000000-0000-4000-8000-0000000000c5',
        status: 'REQUESTED',
        approval_request_id: 'da000000-0000-4000-8000-0000000000c6',
        approval_status: 'PENDING',
        refund_amount: '130000.00',
        requested_at: '2026-11-22T03:00:00Z',
        posted_at: null,
      },
    });
    expect(screen.getByRole('link', { name: 'Buka persetujuan' })).toHaveAttribute(
      'href',
      '/approvals/da000000-0000-4000-8000-0000000000c6',
    );
    cleanup();
    view({ ...base, eligible: false, order: { ...base.order, status: 'VOID' } });
    expect(screen.getByText('Penjualan ini sudah dibatalkan.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ajukan pembatalan' })).toBeNull();
  });
});
