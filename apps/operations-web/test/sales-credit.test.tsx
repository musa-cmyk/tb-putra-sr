// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SalesCreditView,
  type CreditCheck,
} from '../app/sales/orders/[orderId]/credit/sales-credit';
import { salesPostedMessage } from '../app/sales/confirm/post-panel';

// CRD-01b (Owner decisions 2026-11-22 CR-01..CR-03): the cashier sees limit, debt, late invoices and
// due date; a sale over the limit or with a late invoice can only be requested for the Pemeriksa.
const base: CreditCheck = {
  order: {
    id: 'cd000000-0000-4000-8000-0000000000c1',
    document_no: 'DEMO-SO-000020',
    status: 'CONFIRMED',
    version_no: 3,
    grand_total: '1200000.00',
    settlement_intent: 'CREDIT',
  },
  credit_allowed: true,
  profile: { credit_limit: '5000000.00', payment_term_days: 14 },
  exposure: {
    outstanding: '4500000.00',
    overdue_invoices: 0,
    overdue_amount: '0.00',
    grace_days: 7,
    after_sale: '5700000.00',
  },
  due_date_if_posted_today: '2026-12-06',
  reasons: ['OVER_LIMIT'],
  needs_override: true,
  override_ready: false,
  reason_codes: [
    {
      id: 'cd000000-0000-4000-8000-0000000000c2',
      name: 'Pelanggan langganan',
      requires_note: false,
    },
    { id: 'cd000000-0000-4000-8000-0000000000c3', name: 'Lainnya', requires_note: true },
  ],
  current: null,
};
const view = (data: CreditCheck, canRequest = true, onSubmit = vi.fn()) => {
  render(
    <SalesCreditView
      data={data}
      locale="id-ID"
      canRequest={canRequest}
      busy={false}
      sent={false}
      problem={null}
      onSubmit={onSubmit}
    />,
  );
  return onSubmit;
};

describe('CRD-01b halaman kredit penjualan', () => {
  afterEach(cleanup);

  it('menampilkan batas, utang, jatuh tempo, lalu mengirim pengajuan dengan alasan', async () => {
    const onSubmit = view(base);
    expect(screen.getByText('Rp 5.000.000')).toBeInTheDocument();
    expect(screen.getByText('Rp 4.500.000')).toBeInTheDocument();
    expect(screen.getByText('Rp 5.700.000')).toBeInTheDocument();
    expect(screen.getByText('2026-12-06')).toBeInTheDocument();
    expect(screen.getByText(/melewati batas kredit/)).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: 'Minta persetujuan Pemeriksa' });
    expect(submit).toBeDisabled();
    await userEvent.selectOptions(
      screen.getByLabelText('Alasan pengecualian'),
      'Pelanggan langganan',
    );
    await userEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledWith({
      reason_code_id: 'cd000000-0000-4000-8000-0000000000c2',
      note: '',
    });
  });

  it('alasan yang wajib catatan menahan tombol sampai catatan diisi', async () => {
    view(base);
    await userEvent.selectOptions(screen.getByLabelText('Alasan pengecualian'), 'Lainnya');
    const submit = screen.getByRole('button', { name: 'Minta persetujuan Pemeriksa' });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Catatan (wajib untuk alasan ini)'), 'Janji bayar');
    expect(submit).toBeEnabled();
  });

  it('dalam batas: tidak ada formulir, kasir diarahkan ke pembukuan', () => {
    view({
      ...base,
      reasons: [],
      needs_override: false,
      exposure: { ...base.exposure!, outstanding: '0.00' },
    });
    expect(screen.getByText(/masih dalam batas kredit/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('pelanggan tanpa profil kredit diarahkan ke Pemilik', () => {
    view({
      ...base,
      credit_allowed: false,
      profile: null,
      exposure: null,
      reasons: [],
      needs_override: false,
    });
    expect(screen.getByText(/belum boleh kredit\/tempo/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('menunggu Pemeriksa atau sudah disetujui: tidak ada pengajuan kedua', () => {
    view({
      ...base,
      current: {
        id: 'cd000000-0000-4000-8000-0000000000c4',
        status: 'REQUESTED',
        approval_request_id: 'cd000000-0000-4000-8000-0000000000c5',
        approval_status: 'PENDING',
        expires_at: null,
        expired: false,
        order_version: 3,
      },
    });
    expect(screen.getByText(/menunggu persetujuan Pemeriksa/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Buka persetujuan' })).toHaveAttribute(
      'href',
      '/approvals/cd000000-0000-4000-8000-0000000000c5',
    );
    cleanup();
    view({ ...base, needs_override: false, override_ready: true });
    expect(screen.getByText(/sudah disetujui Pemeriksa/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('tanpa izin pengecualian: kasir diberi tahu', () => {
    view(base, false);
    expect(screen.getByText(/tidak boleh mengajukan pengecualian/)).toBeInTheDocument();
  });

  it('pesan setelah pembukuan kredit menyebut jatuh tempo', () => {
    expect(
      salesPostedMessage({
        id: 'x',
        status: 'POSTED',
        version_no: 4,
        grand_total: '1200000.00',
        settlement_intent: 'CREDIT',
        invoice: {
          id: 'y',
          document_no: 'DEMO-INV-000030',
          invoice_date: '2026-11-22',
          due_date: '2026-12-06',
          original_amount: '1200000.00',
          remaining_amount: '1200000.00',
          payment_status: 'UNPAID',
        },
        cost_of_goods_sold: null,
      }),
    ).toMatch(/Faktur kredit DEMO-INV-000030.*jatuh tempo 2026-12-06/);
  });
});

describe('CRD-01b penjualan kredit yang sudah dibukukan', () => {
  afterEach(cleanup);
  it('tidak menampilkan proyeksi utang dan jatuh tempo lagi', () => {
    view({
      ...base,
      order: { ...base.order, status: 'POSTED' },
      needs_override: false,
      reasons: [],
    });
    expect(screen.queryByText('Rp 5.700.000')).not.toBeInTheDocument();
    expect(screen.queryByText('2026-12-06')).not.toBeInTheDocument();
    expect(screen.getByText('Rp 4.500.000')).toBeInTheDocument();
  });
});
