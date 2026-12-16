// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  newQuickKeys,
  QuickCashStop,
  runQuickCash,
  tenderedRupiah,
  type QuickCashPort,
  type QuickOrder,
} from '../app/pos/quick-cash';
import { QuickCashPanel } from '../app/pos/quick-cash-panel';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: unknown; children: React.ReactNode }) => (
    <a href={typeof href === 'string' ? href : (href as { pathname: string }).pathname} {...rest}>
      {children}
    </a>
  ),
}));
afterEach(cleanup);

const ID = '11111111-1111-4111-8111-111111111111';
function fakePort(
  start: Partial<QuickOrder> = {},
  opts: { sessions?: number; umum?: boolean } = {},
) {
  let order: QuickOrder = {
    id: ID,
    document_no: 'SO-1',
    status: 'DRAFT',
    version_no: 3,
    grand_total: '74000.00',
    customer_id: null,
    fulfillment_type: 'PICKUP',
    settlement_intent: null,
    ...start,
  };
  const calls: { name: string; key?: string; body?: unknown }[] = [];
  const port: QuickCashPort & { failPay?: boolean; afterConfirm?: string } = {
    readOrder: async () => ({ ...order }),
    findCustomer: async () =>
      opts.umum === false ? [] : [{ id: 'cust-umum', customer_no: 'UMUM' }],
    openCashSessions: async () => opts.sessions ?? 1,
    patchOrder: async (_o, body, key) => {
      calls.push({ name: 'patch', key, body });
      order = { ...order, ...(body as Partial<QuickOrder>), version_no: order.version_no + 1 };
    },
    confirm: async (_o, key) => {
      calls.push({ name: 'confirm', key });
      order = {
        ...order,
        status: port.afterConfirm ?? 'CONFIRMED',
        version_no: order.version_no + 1,
      };
    },
    post: async (_o, key) => {
      calls.push({ name: 'post', key });
      order = { ...order, status: 'POSTED' };
      return { grand_total: order.grand_total, invoice: { id: 'inv', document_no: 'INV-9' } };
    },
    createCashDraft: async (body, key) => {
      calls.push({ name: 'cashDraft', key, body });
      return { id: 'pay-1', total_amount: '74000.00', draft_post_intent: {} };
    },
    postCashDraft: async (_d, key) => {
      calls.push({ name: 'cashPost', key });
      if (port.failPay) throw new Error('Kas sedang ditutup');
    },
  };
  return { port, calls };
}

describe('POS-QUICK-01 bayar cepat tunai', () => {
  it('reads cashier amounts in whole rupiah', () => {
    expect(tenderedRupiah('100.000')).toBe('100000');
    expect(tenderedRupiah('Rp 75000')).toBe('75000');
    expect(tenderedRupiah('0')).toBeNull();
    expect(tenderedRupiah('12,5')).toBeNull();
  });

  it('sets Umum/tunai/ambil, confirms, posts, takes the cash and returns the change', async () => {
    const { port, calls } = fakePort();
    const keys = newQuickKeys(ID);
    const done = await runQuickCash(port, keys, '100.000');
    expect(calls.map((c) => c.name)).toEqual(['patch', 'confirm', 'post', 'cashDraft', 'cashPost']);
    expect(calls[0]!.body).toEqual({
      settlement_intent: 'CASH',
      fulfillment_type: 'PICKUP',
      customer_id: 'cust-umum',
    });
    expect(calls[3]!.body).toEqual({
      invoice_document_no: 'INV-9',
      payment_method_code: 'CASH',
      amount: '74000.00',
      tendered_amount: '100000.00',
      change_amount: '26000.00',
      reference_no: null,
    });
    expect(done).toMatchObject({ invoiceNo: 'INV-9', total: '74000.00', change: '26000.00' });
  });

  it('stops before any command when the cash is short, the drawer is closed or UMUM is missing', async () => {
    for (const [setup, tendered, text] of [
      [fakePort(), '50000', /kurang dari total/u],
      [fakePort({}, { sessions: 0 }), '100000', /Kas belum dibuka/u],
      [fakePort({}, { umum: false }), '100000', /kode UMUM/u],
    ] as const) {
      await expect(runQuickCash(setup.port, newQuickKeys(ID), tendered)).rejects.toThrow(text);
      expect(setup.calls.filter((c) => c.name !== 'patch')).toEqual([]);
    }
  });

  it('never posts an order that is waiting for the Pemeriksa', async () => {
    const { port, calls } = fakePort();
    port.afterConfirm = 'PENDING_APPROVAL';
    await expect(runQuickCash(port, newQuickKeys(ID), '100000')).rejects.toThrow(/Pemeriksa/u);
    expect(calls.map((c) => c.name)).toEqual(['patch', 'confirm']);
  });

  it('after a payment failure, a retry pays only, with the same keys, and never posts twice', async () => {
    const { port, calls } = fakePort();
    port.failPay = true;
    const keys = newQuickKeys(ID);
    const error = await runQuickCash(port, keys, '100000').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QuickCashStop);
    expect((error as QuickCashStop).saleRecorded).toBe(true);
    port.failPay = false;
    calls.length = 0;
    await runQuickCash(port, keys, '100000');
    expect(calls.map((c) => c.name)).toEqual(['cashPost']);
    expect(calls[0]!.key).toBe(keys.cashPost);
  });

  it('panel: saves first, then shows total, change and the receipt link', async () => {
    const { port } = fakePort();
    const prepare = vi.fn(async () => ID);
    render(
      <QuickCashPanel
        port={port}
        disabled={false}
        estimate={null}
        prepare={prepare}
        onNewSale={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText('Uang diterima (Rp)'), { target: { value: '80000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bayar' }));
    await waitFor(() => expect(screen.getByText('Pembayaran selesai')).toBeInTheDocument());
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Kembalian').nextSibling).toHaveTextContent('Rp6.000');
    expect(screen.getByRole('link', { name: 'Cetak struk' })).toHaveAttribute(
      'href',
      `/sales/orders/${ID}/print`,
    );
  });
});
