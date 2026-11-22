// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { amountInput, NonCashPaymentForm } from '../app/payments/receipts/noncash/noncash-payment';

// PAY-NC-01b (Owner decision 2026-11-22, NC-01): the cashier records a transfer/QRIS payment.
const methods = [
  { id: 'm1', code: 'TRANSFER', name: 'Transfer bank', method_type: 'BANK_TRANSFER', active: true },
  { id: 'm2', code: 'QRIS', name: 'QRIS statis', method_type: 'QRIS', active: true },
];
const banks = [
  { id: 'da000000-0000-4000-8000-0000000000e1', code: 'BCA', name: 'BCA', active: true },
];
const view = (onSubmit = vi.fn(), list = methods) => {
  render(
    <NonCashPaymentForm
      methods={list}
      banks={banks}
      busy={false}
      problem={null}
      locale="id-ID"
      onSubmit={onSubmit}
    />,
  );
  return onSubmit;
};

describe('PAY-NC-01b formulir bayar transfer / QRIS', () => {
  afterEach(cleanup);

  it('membaca jumlah rupiah yang diketik kasir', () => {
    expect(amountInput('150.000')).toBe('150000.00');
    expect(amountInput('150000')).toBe('150000.00');
    expect(amountInput('1500,5')).toBe('1500.50');
    expect(amountInput('0')).toBeNull();
    expect(amountInput('abc')).toBeNull();
  });

  it('transfer wajib memilih rekening dan mengirim referensi', async () => {
    const onSubmit = view();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nomor faktur'), 'INV/PST/202611/0001');
    await user.selectOptions(screen.getByLabelText('Metode'), 'TRANSFER');
    await user.type(screen.getByLabelText('Jumlah (Rp)'), '104.000');
    await user.type(screen.getByLabelText('Nomor referensi transfer / QRIS'), 'TRX123');
    await user.click(screen.getByRole('button', { name: 'Catat lunas' }));
    // The browser itself refuses the form until an account is chosen.
    expect(onSubmit).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText('Rekening tujuan'), 'BCA');
    await user.click(screen.getByRole('button', { name: 'Catat lunas' }));
    expect(onSubmit.mock.calls[0]![0]).toEqual({
      invoice_document_no: 'INV/PST/202611/0001',
      payment_method_code: 'TRANSFER',
      amount: '104000.00',
      reference_no: 'TRX123',
      bank_id: 'da000000-0000-4000-8000-0000000000e1',
    });
  });

  it('QRIS tidak menampilkan pilihan rekening', async () => {
    const onSubmit = view();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Nomor faktur'), 'INV-1');
    await user.selectOptions(screen.getByLabelText('Metode'), 'QRIS');
    expect(screen.queryByLabelText('Rekening tujuan')).toBeNull();
    await user.type(screen.getByLabelText('Jumlah (Rp)'), '50000');
    await user.type(screen.getByLabelText('Nomor referensi transfer / QRIS'), 'QR-9');
    await user.click(screen.getByRole('button', { name: 'Catat lunas' }));
    expect(onSubmit.mock.calls[0]![0]).toEqual({
      invoice_document_no: 'INV-1',
      payment_method_code: 'QRIS',
      amount: '50000.00',
      reference_no: 'QR-9',
    });
  });

  it('menjelaskan bila belum ada metode transfer/QRIS', () => {
    view(vi.fn(), []);
    expect(screen.getByText(/Belum ada metode transfer atau QRIS/)).toBeInTheDocument();
  });
});
