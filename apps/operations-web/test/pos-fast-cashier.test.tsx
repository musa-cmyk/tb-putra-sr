// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CartContext, CartOption } from '../app/pos/cart-state';
import type { DraftPort, DraftReceipt } from '../app/pos/draft-workspace';
import {
  FastCashier,
  fastCards,
  quickTenders,
  type FastCatalogItem,
} from '../app/pos/fast-cashier';
import type { QuickCashPort, QuickOrder } from '../app/pos/quick-cash';
import { ApiError } from '../app/lib/api';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: unknown; children: React.ReactNode }) => (
    <a href={typeof href === 'string' ? href : (href as { pathname: string }).pathname} {...rest}>
      {children}
    </a>
  ),
}));
afterEach(cleanup);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context: CartContext = {
  company_id: id(1),
  branch_id: id(2),
  counter_id: id(3),
  actor_id: id(4),
  session_id: id(5),
  session_epoch: 1,
  stock_location_ids: [id(6), id(7)],
  projection_key: 'fast-test',
};
function option(n: number, name: string, extra: Partial<CartOption> = {}): CartOption {
  return {
    option_id: id(100 + n),
    company_id: id(1),
    branch_id: id(2),
    sku_id: id(200 + n),
    sku: 'SKU-' + n,
    product_name: name,
    unit_id: id(300 + n),
    unit_code: 'PCS',
    unit_scale: 0,
    sku_unit_revision: 1,
    conversion_to_base: '1',
    stock_location_id: id(6),
    location_name: 'Rak utama',
    available_qty: '50.0000',
    barcode: null,
    barcode_target: null,
    association_state: 'CURRENT',
    active: true,
    sales_enabled: true,
    ...extra,
  };
}
const semen = option(1, 'Semen 40 kg', { barcode: '899100', barcode_target: 'SKU' });
const paku = option(2, 'Paku 5 cm');
const cat = option(3, 'Cat tembok 5 kg');
const prices: Record<string, number> = { [semen.sku_id]: 62000, [paku.sku_id]: 22000 };
function item(o: CartOption, category: [string, string], price: number | null): FastCatalogItem {
  return {
    ...o,
    category_id: category[0],
    category_name: category[1],
    reference_price: price === null ? null : `${price}.00`,
    price_available: price !== null,
  };
}
const items = [
  item(semen, ['k1', 'Semen'], 62000),
  item(paku, ['k2', 'Paku dan baut'], 22000),
  item(cat, ['k3', 'Cat'], null),
];

function fakeDraftPort() {
  const calls: { name: string; body: { items: { qty: string; sku_id: string }[] } }[] = [];
  let receipt: DraftReceipt | null = null;
  const respond = (body: { items: { sku_id: string; unit_id: string; qty: string }[] }) => {
    const total = body.items.reduce(
      (sum, line) => sum + prices[line.sku_id]! * Number(line.qty),
      0,
    );
    receipt = {
      id: id(900),
      document_no: 'SO-FAST-1',
      version_no: (receipt?.version_no ?? 0) + 1,
      subtotal: `${total}.00`,
      discount_total: '0.00',
      tax_total: '0.00',
      fee_total: '0.00',
      rounding_adjustment: '0.00',
      grand_total: `${total}.00`,
      items: body.items.map((line, index) => ({ id: id(800 + index), ...line })),
    };
    return receipt;
  };
  const port: DraftPort = {
    create: async (body) => {
      calls.push({ name: 'create', body: body as never });
      return respond(body as never);
    },
    update: async (_id, _version, body) => {
      calls.push({ name: 'update', body: body as never });
      return respond(body as never);
    },
    read: async () => receipt!,
  };
  return { port, calls, current: () => receipt, cashOpen: true };
}
function fakeQuick(draft: ReturnType<typeof fakeDraftPort>) {
  const calls: string[] = [];
  const order = (): QuickOrder => ({
    id: id(900),
    document_no: 'SO-FAST-1',
    status: calls.includes('post') ? 'POSTED' : calls.includes('confirm') ? 'CONFIRMED' : 'DRAFT',
    version_no: 1,
    grand_total: draft.current()!.grand_total,
    customer_id: calls.includes('patch') ? 'umum' : null,
    fulfillment_type: 'PICKUP',
    settlement_intent: calls.includes('patch') ? 'CASH' : null,
  });
  const port: QuickCashPort = {
    readOrder: async () => order(),
    findCustomer: async () => [{ id: 'umum', customer_no: 'UMUM' }],
    openCashSessions: async () => (draft.cashOpen === false ? 0 : 1),
    patchOrder: async () => void calls.push('patch'),
    confirm: async () => void calls.push('confirm'),
    post: async () => {
      calls.push('post');
      return {
        grand_total: draft.current()!.grand_total,
        invoice: { id: 'inv', document_no: 'INV-7' },
      };
    },
    createCashDraft: async (body) => {
      calls.push('cashDraft:' + String((body as { tendered_amount: string }).tendered_amount));
      return { id: 'pay', total_amount: draft.current()!.grand_total, draft_post_intent: {} };
    },
    postCashDraft: async () => void calls.push('cashPost'),
  };
  return { port, calls };
}
function setup(searchLookup?: (term: string) => Promise<readonly string[]>, cashOpen = true) {
  const draft = fakeDraftPort();
  draft.cashOpen = cashOpen;
  const quick = fakeQuick(draft);
  render(
    <FastCashier
      context={context}
      options={[semen, paku, cat]}
      items={items}
      port={draft.port}
      quickCash={quick.port}
      canCreate
      searchLookup={searchLookup}
    />,
  );
  return { draft, quick };
}
const cards = () => within(screen.getByRole('list', { name: 'Daftar barang' }));

describe('POS-FAST-01 kasir cepat', () => {
  it('adds by clicking a card, totals from the server, pays cash with "Uang pas"', async () => {
    const { draft, quick } = setup();
    fireEvent.click(cards().getByRole('button', { name: 'Tambah Semen 40 kg PCS' }));
    fireEvent.click(cards().getByRole('button', { name: 'Tambah Semen 40 kg PCS' }));
    fireEvent.click(cards().getByRole('button', { name: 'Tambah Paku 5 cm PCS' }));
    expect(screen.getByLabelText('Jumlah Semen 40 kg PCS')).toHaveValue('2');
    // The total comes only from the saved draft, never from the browser.
    expect(screen.getByTestId('fast-total')).toHaveTextContent('Menghitung');
    await waitFor(() => expect(screen.getByTestId('fast-total')).toHaveTextContent('146.000'), {
      timeout: 2000,
    });
    expect(draft.calls.map((c) => c.name)).toEqual(['create']);
    expect(draft.calls[0]!.body.items.map((line) => line.qty)).toEqual(['2.0000', '1.0000']);

    fireEvent.click(screen.getByRole('button', { name: 'Uang pas' }));
    expect(screen.getByLabelText('Uang diterima (Rp)')).toHaveValue('146000');
    fireEvent.change(screen.getByLabelText('Uang diterima (Rp)'), { target: { value: '150000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Bayar (F9)' }));
    expect(await screen.findByText('Rp4.000')).toBeInTheDocument();
    expect(quick.calls).toEqual(['patch', 'confirm', 'post', 'cashDraft:150000.00', 'cashPost']);
    expect(screen.getByRole('link', { name: 'Cetak struk' })).toHaveAttribute(
      'href',
      `/sales/orders/${id(900)}/print`,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Transaksi baru' }));
    expect(screen.getByText('Belum ada barang.')).toBeInTheDocument();
  });

  it('changes quantity with − and + and saves the newest cart only once settled', async () => {
    const { draft } = setup();
    fireEvent.click(cards().getByRole('button', { name: 'Tambah Paku 5 cm PCS' }));
    await waitFor(() => expect(draft.calls).toHaveLength(1), { timeout: 2000 });
    fireEvent.click(screen.getByRole('button', { name: 'Tambah satu Paku 5 cm PCS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tambah satu Paku 5 cm PCS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Kurangi Paku 5 cm PCS' }));
    await waitFor(() => expect(screen.getByTestId('fast-total')).toHaveTextContent('44.000'), {
      timeout: 2000,
    });
    expect(draft.calls.map((c) => c.name)).toEqual(['create', 'update']);
    expect(draft.calls[1]!.body.items[0]!.qty).toBe('2.0000');
    fireEvent.click(screen.getByRole('button', { name: 'Hapus Paku 5 cm PCS' }));
    expect(screen.getByText('Belum ada barang.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bayar (F9)' })).toBeDisabled();
  });

  it('filters by category chip and by typing; Enter adds the single match or a barcode', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Paku dan baut' }));
    expect(cards().getAllByRole('button')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Semua' }));
    const search = screen.getByLabelText('Cari atau scan barang (F2)');
    fireEvent.change(search, { target: { value: 'semen' } });
    expect(cards().getAllByRole('button')).toHaveLength(1);
    fireEvent.submit(search);
    expect(await screen.findByLabelText('Jumlah Semen 40 kg PCS')).toHaveValue('1');
    expect(search).toHaveValue('');
    fireEvent.change(search, { target: { value: '899100' } });
    fireEvent.submit(search);
    await waitFor(() => expect(screen.getByLabelText('Jumlah Semen 40 kg PCS')).toHaveValue('2'));
  });

  it('asks the server (aliases) only when nothing local matches', async () => {
    const lookup = vi.fn(async () => [paku.option_id]);
    setup(lookup);
    const search = screen.getByLabelText('Cari atau scan barang (F2)');
    fireEvent.change(search, { target: { value: 'paku beton' } });
    expect(screen.getByText(/Tekan Enter untuk mencari juga/u)).toBeInTheDocument();
    fireEvent.submit(search);
    await waitFor(() => expect(lookup).toHaveBeenCalledWith('paku beton'));
    expect(await cards().findByRole('button', { name: 'Tambah Paku 5 cm PCS' })).toBeEnabled();
  });

  it('CASH-OPEN-01 a closed drawer stops Bayar and offers "Buka kas" in a new tab', async () => {
    const { quick } = setup(undefined, false);
    fireEvent.click(cards().getByRole('button', { name: 'Tambah Paku 5 cm PCS' }));
    await waitFor(() => expect(screen.getByTestId('fast-total')).toHaveTextContent('22.000'), {
      timeout: 2000,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Uang pas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bayar (F9)' }));
    const link = await screen.findByRole('link', { name: 'Buka kas' });
    expect(link).toHaveAttribute('href', '/cash/sessions/new');
    expect(link).toHaveAttribute('target', '_blank');
    expect(quick.calls).toEqual([]);
    expect(screen.getByLabelText('Jumlah Paku 5 cm PCS')).toHaveValue('1');
  });

  it('POS-QUICK-02 a server refusal names the failed step and the server field message', async () => {
    const draft = fakeDraftPort();
    const quick = fakeQuick(draft);
    quick.port.confirm = async () => {
      throw new ApiError('VALIDATION_FAILED', 'One or more fields are invalid', 'req-1', 422, [
        { field: 'settlement_intent', code: 'REQUIRED', message: 'Pilih cara pelunasan.' },
      ]);
    };
    render(
      <FastCashier
        context={context}
        options={[semen, paku, cat]}
        items={items}
        port={draft.port}
        quickCash={quick.port}
        canCreate
      />,
    );
    fireEvent.click(cards().getByRole('button', { name: 'Tambah Paku 5 cm PCS' }));
    await waitFor(() => expect(screen.getByTestId('fast-total')).toHaveTextContent('22.000'), {
      timeout: 2000,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Uang pas' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bayar (F9)' }));
    const alert = await screen.findByText(/Konfirmasi penjualan gagal/u);
    expect(alert).toHaveTextContent(
      'Konfirmasi penjualan gagal: One or more fields are invalid (settlement_intent: Pilih cara pelunasan.) [VALIDATION_FAILED]',
    );
    expect(screen.getByRole('link', { name: 'Buka di Penjualan' })).toHaveAttribute(
      'href',
      `/sales/orders/${id(900)}`,
    );
  });

  it('a product without a price cannot be added', () => {
    setup();
    expect(cards().getByRole('button', { name: 'Tambah Cat tembok 5 kg PCS' })).toBeDisabled();
    expect(cards().getByText('Harga belum ada')).toBeInTheDocument();
  });

  it('shows one card per product unit (the location with most stock) and sensible cash notes', () => {
    const other = {
      ...items[0]!,
      option_id: id(150),
      stock_location_id: id(7),
      available_qty: '90',
    };
    expect(fastCards([items[0]!, other]).map((row) => row.option_id)).toEqual([id(150)]);
    expect(quickTenders('146000.00')).toEqual(['146000', '150000', '160000', '200000']);
    expect(quickTenders('50000.00')).toEqual(['50000', '60000', '100000']);
    expect(quickTenders('0.00')).toEqual([]);
  });
});
