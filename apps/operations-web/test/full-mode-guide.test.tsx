// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { invoiceFromLink } from '../app/payments/receipts/invoice-from-link';
import type { SalesPostReceipt } from '../app/sales/confirm/post-panel';
import { PostedNextSteps } from '../app/sales/confirm/posted-next-steps';

const receipt = {
  id: 'order-1',
  invoice: { document_no: 'INV/PST/2612/0001', original_amount: '152000.00' },
} as SalesPostReceipt;
const all = ['payment.receipt.create', 'delivery.order.create', 'sales.invoice.print'] as const;
const links = () =>
  screen.queryAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]);

describe('POS-GUIDE-01 next steps after posting', () => {
  afterEach(cleanup);

  it('a cash pickup leads to payment with the invoice filled in', () => {
    render(
      <PostedNextSteps
        orderId="order-1"
        delivery={false}
        credit={false}
        receipt={receipt}
        permissions={all}
      />,
    );
    const query = '?invoice=INV%2FPST%2F2612%2F0001&amount=152000.00';
    expect(links()).toEqual([
      ['Terima pembayaran tunai', '/payments/receipts/new' + query],
      ['Bayar transfer / QRIS', '/payments/receipts/noncash' + query],
      ['Cetak struk', '/sales/orders/order-1/print'],
    ]);
  });

  it('a credit delivery leads to the delivery note, not to payment', () => {
    render(<PostedNextSteps orderId="order-1" delivery credit receipt={null} permissions={all} />);
    expect(links().map(([name]) => name)).toEqual(['Buat surat jalan', 'Cetak struk']);
  });

  it('offers nothing the account may not do', () => {
    render(
      <PostedNextSteps
        orderId="order-1"
        delivery
        credit={false}
        receipt={receipt}
        permissions={[]}
      />,
    );
    expect(links()).toEqual([]);
  });

  it('takes only a plain invoice number and amount from the link', () => {
    expect(
      invoiceFromLink(new URLSearchParams('?invoice=INV%2FPST%2F2612%2F0001&amount=152000.00')),
    ).toEqual({
      invoice: 'INV/PST/2612/0001',
      amount: '152000',
    });
    expect(invoiceFromLink(new URLSearchParams('?invoice=%3Cb%3E&amount=-5'))).toEqual({
      invoice: '',
      amount: '',
    });
    expect(invoiceFromLink(new URLSearchParams(''))).toEqual({ invoice: '', amount: '' });
  });
});
