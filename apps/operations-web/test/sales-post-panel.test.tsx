// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SalesPostPanel, salesPostedMessage } from '../app/sales/confirm/post-panel';
import { ApiError } from '../app/lib/api';
import type { Order } from '../app/sales/confirm/workspace';

const session = vi.hoisted(() => ({
  profile: { permissions: ['sales.order.post'], session: { context: {} } },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));

const order = (changes: Partial<Order> = {}): Order => ({
  id: 'e7000000-0000-4000-8000-000000000001',
  document_no: 'SO/PSR/202611/0001',
  status: 'CONFIRMED',
  version_no: 2,
  grand_total: '12300.00',
  customer_id: 'e7000000-0000-4000-8000-000000000002',
  customer_name: 'Umum',
  fulfillment_type: 'PICKUP',
  settlement_intent: 'CASH',
  items: [],
  ...changes,
});
const receipt = {
  id: 'e7000000-0000-4000-8000-000000000001',
  status: 'POSTED' as const,
  version_no: 3,
  grand_total: '12300.00',
  invoice: {
    id: 'e7000000-0000-4000-8000-000000000003',
    document_no: 'INV/PSR/202611/0001',
    invoice_date: '2026-11-14',
    original_amount: '12300.00',
    remaining_amount: '12300.00',
    payment_status: 'UNPAID' as const,
  },
  cost_of_goods_sold: null,
};

afterEach(() => {
  cleanup();
  session.profile.permissions = ['sales.order.post'];
});

describe('SalesPostPanel (SAL-07)', () => {
  it('posts only after review, with the order version and a stable key across retries', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce({ data: receipt });
    const onPosted = vi.fn();
    render(<SalesPostPanel order={order()} request={request} onPosted={onPosted} />);
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Tinjau posting penjualan' }));
    expect(screen.getByText(/akan diposting menjadi faktur/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ya, posting dan terbitkan faktur' }));
    await screen.findByText(/Hasil posting belum diketahui/);
    fireEvent.click(screen.getByRole('button', { name: 'Ya, posting dan terbitkan faktur' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith(receipt));
    expect(request).toHaveBeenCalledTimes(2);
    const [path, first] = request.mock.calls[0] as [string, { idempotencyKey: string }];
    const second = request.mock.calls[1]![1] as { idempotencyKey: string; body: unknown };
    expect(path).toBe('/api/v1/sales-orders/' + order().id + '/post');
    expect(second.body).toEqual({ expected_version: 2 });
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });
  it('shows the server reason when posting is refused', async () => {
    const request = vi
      .fn()
      .mockRejectedValue(new ApiError('INSUFFICIENT_STOCK', 'Stok tidak cukup.', undefined, 409));
    render(<SalesPostPanel order={order()} request={request} onPosted={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tinjau posting penjualan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ya, posting dan terbitkan faktur' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Stok tidak cukup.');
  });
  it('asks for the Umum customer instead of posting a nameless order', () => {
    render(
      <SalesPostPanel
        order={order({ customer_id: null, customer_name: null })}
        request={vi.fn()}
        onPosted={vi.fn()}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('pelanggan "Umum"');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
  it('is hidden without the post permission or before confirmation', () => {
    session.profile.permissions = [];
    const { container, rerender } = render(
      <SalesPostPanel order={order()} request={vi.fn()} onPosted={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
    session.profile.permissions = ['sales.order.post'];
    rerender(
      <SalesPostPanel order={order({ status: 'DRAFT' })} request={vi.fn()} onPosted={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
  it('DLV-02a: a delivery sale can be posted; stock stays reserved until dispatch', () => {
    render(
      <SalesPostPanel
        order={order({ fulfillment_type: 'DELIVERY' })}
        request={vi.fn()}
        onPosted={vi.fn()}
      />,
    );
    expect(screen.getByText(/stok tetap ditahan di gudang/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tinjau posting penjualan' })).toBeInTheDocument();
    expect(
      salesPostedMessage({
        id: 'o',
        document_no: 'SO-1',
        status: 'POSTED',
        version_no: 3,
        posted_at: '2026-11-26T03:00:00.000Z',
        grand_total: '150000.00',
        settlement_intent: 'CASH',
        fulfillment_type: 'DELIVERY',
        invoice: {
          id: 'i',
          document_no: 'INV/PST/202611/0001',
          invoice_date: '2026-11-26',
          original_amount: '150000.00',
          remaining_amount: '150000.00',
          payment_status: 'UNPAID',
        },
        cost_of_goods_sold: null,
      }),
    ).toMatch(/baru keluar saat barang diberangkatkan/);
  });
  it('CRD-01b: a credit sale refused over the limit links to the Pemeriksa request', async () => {
    const request = vi
      .fn()
      .mockRejectedValue(
        new ApiError(
          'CREDIT_LIMIT_EXCEEDED',
          'Utang pelanggan akan melewati batas kredit.',
          undefined,
          409,
        ),
      );
    render(
      <SalesPostPanel
        order={order({ settlement_intent: 'CREDIT' })}
        request={request}
        onPosted={vi.fn()}
      />,
    );
    expect(screen.getByText(/kredit \/ tempo/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tinjau posting penjualan' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ya, posting dan terbitkan faktur' }));
    expect(
      await screen.findByText('Utang pelanggan akan melewati batas kredit.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Minta persetujuan Pemeriksa' })).toHaveAttribute(
      'href',
      '/sales/orders/' + order().id + '/credit',
    );
    expect(
      screen.queryByRole('button', { name: 'Tinjau posting penjualan' }),
    ).not.toBeInTheDocument();
  });
  it('summarises the issued invoice for the cashier', () => {
    expect(salesPostedMessage(receipt)).toContain('INV/PSR/202611/0001');
    expect(salesPostedMessage(receipt)).toContain('belum dibayar');
  });
});
