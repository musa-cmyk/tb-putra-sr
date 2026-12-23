// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ReceiptBody,
  ReceiptPrint,
  type Receipt,
} from '../app/sales/orders/[orderId]/print/receipt-print';
import { LocaleProvider } from '../app/lib/i18n';
import { bindAuthenticatedApiSession } from './helpers/api-session';

// PRINT-01 (Owner decisions 2026-11-19: NEXT-01, NEXT-03 thermal 80 mm).
const order = 'da000000-0000-4000-8000-0000000000b9';
const session = vi.hoisted(() => ({
  status: 'authenticated',
  accessToken: 'synthetic-print',
  profile: {
    user: { id: 'da000000-0000-4000-8000-0000000000b1' },
    permissions: ['sales.order.read', 'sales.invoice.print'],
    effective_scopes: [],
    session: {
      id: 'da000000-0000-4000-8000-0000000000b2',
      version_no: 1,
      context: {
        company_id: 'da000000-0000-4000-8000-0000000000b3',
        branch_id: null,
        warehouse_id: null,
        counter_id: null,
      },
    },
  },
}));
vi.mock('../app/providers', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/',
}));

const receipt = (copy: number): Receipt => ({
  print_id: crypto.randomUUID(),
  copy_no: copy,
  reprint: copy > 1,
  printed_at: '2026-11-22T03:00:00.000Z',
  printed_by: 'Kasir Satu',
  store: {
    company_name: 'TB Putra SR',
    branch_name: 'Toko Pusat',
    address_lines: ['Jl. Contoh 1', 'Sambi, Boyolali'],
    phone: '0271-000',
  },
  invoice: {
    document_no: 'INV/PST/202611/0007',
    order_no: 'SO-7',
    posted_at: '2026-11-22T02:59:00.000Z',
    cashier: 'Kasir Satu',
    customer_name: null,
  },
  lines: [
    {
      line_no: 1,
      description: 'Semen PC 50 kg',
      qty: '2',
      unit: 'SAK',
      unit_price: '65000.00',
      discount_amount: '0.00',
      line_total: '130000.00',
    },
  ],
  totals: {
    lines_total: '130000.00',
    adjustment: '0.00',
    tax: '0.00',
    total: '130000.00',
    paid: '130000.00',
    remaining: '0.00',
  },
  payments: [
    {
      method_name: 'Tunai',
      amount: '130000.00',
      tendered: '150000.00',
      change: '20000.00',
      reference_no: null,
    },
  ],
});
const meta = () => ({ request_id: crypto.randomUUID(), server_time: new Date().toISOString() });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const mount = () =>
  render(
    <LocaleProvider>
      <QueryClientProvider client={new QueryClient()}>
        <ReceiptPrint orderId={order} />
      </QueryClientProvider>
    </LocaleProvider>,
  );

describe('PRINT-01 cetak struk 80 mm', () => {
  beforeEach(() => {
    bindAuthenticatedApiSession(session as never);
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      run();
      return 0;
    });
    // jsdom never loads pictures; waiting for the logo has its own tests (print-document).
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    window.print = vi.fn();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('tidak mencetak sendiri saat halaman dibuka', () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    mount();
    expect(fetch).not.toHaveBeenCalled();
    expect(window.print).not.toHaveBeenCalled();
  });

  it('mencatat cetakan lalu membuka dialog cetak dengan isi dari server', async () => {
    const bodies: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      expect(String(input)).toContain(`/api/v1/sales-orders/${order}/receipt-prints`);
      bodies.push(JSON.parse(String(init!.body)));
      return Promise.resolve(json(201, { data: receipt(1), meta: meta() }));
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: 'Cetak struk' }));
    const paper = await screen.findByTestId('receipt-80mm');
    expect(window.print).toHaveBeenCalledTimes(1);
    expect(bodies).toEqual([{ layout: 'THERMAL_80', reason: null }]);
    expect(within(paper).getByText('ASLI')).toBeVisible();
    expect(within(paper).getByText('INV/PST/202611/0007')).toBeVisible();
    expect(within(paper).getByText('Semen PC 50 kg')).toBeVisible();
    expect(within(paper).getByText('Rp 130.000')).toBeVisible();
    expect(within(paper).getByText('20.000')).toBeVisible();
    expect(within(paper).getByText('Umum')).toBeVisible();
  });

  it('dialog cetak tidak pernah terbuka sebelum struk ada di halaman, walau komputer lambat', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(json(201, { data: receipt(1), meta: meta() })),
    );
    const seen: { paper: boolean; page: boolean }[] = [];
    window.print = vi.fn(() => {
      seen.push({
        paper: screen.queryByTestId('receipt-80mm') !== null,
        page: document.head.innerHTML.includes('@page{size:80mm'),
      });
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: 'Cetak struk' }));
    await waitFor(() => expect(seen).toEqual([{ paper: true, page: true }]));
  });

  it('cetak ulang membawa alasan dan bertanda SALINAN', async () => {
    const bodies: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      bodies.push(JSON.parse(String(init!.body)));
      return Promise.resolve(json(201, { data: receipt(2), meta: meta() }));
    });
    const user = userEvent.setup();
    mount();
    await user.type(screen.getByLabelText('Alasan cetak ulang (boleh kosong)'), ' kertas macet ');
    await user.click(screen.getByRole('button', { name: 'Cetak struk' }));
    expect(await screen.findByText('SALINAN KE-2')).toBeVisible();
    expect(bodies).toEqual([{ layout: 'THERMAL_80', reason: 'kertas macet' }]);
  });

  it('menjelaskan penjualan yang belum dibukukan dan memakai kunci sama saat hasil belum pasti', async () => {
    const keys: string[] = [];
    let call = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      keys.push(new Headers(init!.headers).get('idempotency-key')!);
      call += 1;
      return Promise.resolve(
        call === 1
          ? json(503, { error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'x' }, meta: meta() })
          : json(409, { error: { code: 'STATE_CONFLICT', message: 'x' }, meta: meta() }),
      );
    });
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: 'Cetak struk' }));
    await waitFor(() => expect(screen.getByText(/Struk belum bisa disiapkan/)).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Cetak struk' }));
    await waitFor(() => expect(screen.getByText(/setelah penjualan dibukukan/)).toBeVisible());
    expect(keys[1]).toBe(keys[0]);
    expect(window.print).not.toHaveBeenCalled();
  });
});

describe('DLV-02 ongkir di struk', () => {
  afterEach(cleanup);
  it('ongkir punya baris sendiri; pembulatan terpisah; tanpa ongkir barisnya tidak muncul', () => {
    const base = receipt(1);
    render(
      <ReceiptBody
        locale="id-ID"
        receipt={{
          ...base,
          totals: {
            ...base.totals,
            delivery_fee: '15000.00',
            adjustment: '-50.00',
            total: '144950.00',
          },
        }}
      />,
    );
    const paper = screen.getByTestId('receipt-80mm');
    expect(within(paper).getByText('Ongkir')).toBeInTheDocument();
    expect(within(paper).getByText('15.000')).toBeInTheDocument();
    expect(within(paper).getByText('Pembulatan')).toBeInTheDocument();
    cleanup();
    render(
      <ReceiptBody
        locale="id-ID"
        receipt={{ ...base, totals: { ...base.totals, delivery_fee: '0.00' } }}
      />,
    );
    expect(screen.queryByText('Ongkir')).not.toBeInTheDocument();
  });
});
