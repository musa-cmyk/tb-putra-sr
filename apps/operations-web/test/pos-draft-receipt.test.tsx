// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertDraftReceiptIdentity,
  SalesDraftWorkspace,
  type DraftPort,
  type DraftReceipt,
} from '../app/pos/draft-workspace';
import {
  cartFixtureContext as context,
  cartFixtureOption as option,
  cartFixtureId as id,
} from './helpers/pos-cart-fixture';

const orderId = id(80);
const lineId = id(81);
const other = { ...option, option_id: id(82), sku_id: id(83), product_name: 'Barang kedua' };
function receipt(
  items: DraftReceipt['items'] = [
    { id: lineId, sku_id: option.sku_id, unit_id: option.unit_id, qty: '1.0000' },
  ],
): DraftReceipt {
  return {
    id: orderId,
    document_no: 'DEMO-RECEIPT-1',
    version_no: 1,
    items,
    subtotal: '10.00',
    discount_total: '0.00',
    tax_total: '0.00',
    fee_total: '0.00',
    rounding_adjustment: '0.00',
    grand_total: '10.00',
  };
}
function show(initial?: DraftReceipt) {
  const port = {
    create: vi.fn<DraftPort['create']>(),
    update: vi.fn<DraftPort['update']>(),
    read: vi.fn<DraftPort['read']>().mockResolvedValue(initial ?? receipt()),
  };
  const onOrderIdChange = vi.fn();
  render(
    <SalesDraftWorkspace
      enabled
      context={context}
      options={[option, other]}
      port={port}
      initialOrderId={initial ? orderId : undefined}
      onOrderIdChange={onOrderIdChange}
    />,
  );
  return { port, onOrderIdChange };
}
async function resume() {
  fireEvent.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
  await screen.findByTestId('draft-id');
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('L024-WR: identitas receipt dan UUID baris DRAFT', () => {
  it('menolak resume dengan UUID receipt yang berbeda dari konsep yang diminta', async () => {
    const { port } = show({ ...receipt(), id: id(99) });
    fireEvent.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Isi konsep tidak cocok');
    expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Jumlah baris 1')).not.toBeInTheDocument();
    expect(port.read).toHaveBeenCalledWith(orderId);
    expect(port.create).not.toHaveBeenCalled();
    expect(port.update).not.toHaveBeenCalled();
  });
  it('menolak UUID baris duplikat pada resume sebelum mengganti isi layar', async () => {
    const value = receipt();
    value.items.push({ ...value.items[0]!, qty: '2.0000' });
    show(value);
    fireEvent.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
  });
  it('menolak receipt update dengan UUID lain dan mempertahankan input serta kunci retry', async () => {
    const { port, onOrderIdChange } = show(receipt());
    await resume();
    fireEvent.change(screen.getByLabelText('Jumlah baris 1'), { target: { value: '2' } });
    port.update.mockResolvedValueOnce({
      ...receipt([{ ...receipt().items[0]!, qty: '2.0000' }]),
      id: id(99),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Isi konsep tidak cocok');
    expect(screen.getByTestId('draft-id')).toHaveTextContent(orderId);
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('2');
    expect(onOrderIdChange).not.toHaveBeenCalled();
    port.update.mockResolvedValueOnce(receipt([{ ...receipt().items[0]!, qty: '2.0000' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await waitFor(() => expect(onOrderIdChange).toHaveBeenCalledWith(orderId));
    expect(port.update).toHaveBeenCalledTimes(2);
    expect(port.update.mock.calls[1]).toEqual(port.update.mock.calls[0]);
  });
  it('menolak receipt update yang mengganti UUID baris existing walau SKU dan jumlah sama', async () => {
    const { port } = show(receipt());
    await resume();
    port.update.mockResolvedValueOnce(receipt([{ ...receipt().items[0]!, id: id(99) }]));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Isi konsep tidak cocok');
    expect(screen.getByTestId('draft-id')).toHaveTextContent(orderId);
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.0000');
    expect(port.update.mock.calls[0]?.[2]).toEqual({ items: receipt().items });
  });
  it('menolak urutan baris receipt create yang berbeda dari urutan input writer', async () => {
    const { port, onOrderIdChange } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Barang dan satuan' }), {
      target: { value: other.option_id },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    port.create.mockResolvedValueOnce(
      receipt([
        { id: id(84), sku_id: other.sku_id, unit_id: other.unit_id, qty: '1.0000' },
        receipt().items[0]!,
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Isi konsep tidak cocok');
    expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.0000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('1.0000');
    expect(onOrderIdChange).not.toHaveBeenCalled();
  });
  it('menolak jumlah receipt yang berbeda dari input tanpa menerima total atau identitasnya', async () => {
    const { port, onOrderIdChange } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    port.create.mockResolvedValueOnce(receipt([{ ...receipt().items[0]!, qty: '9.0000' }]));
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Isi konsep tidak cocok');
    expect(screen.queryByTestId('draft-id')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.0000');
    expect(onOrderIdChange).not.toHaveBeenCalled();
  });
  it('dua baris SKU/unit sama tetap mendapat ID berbeda dan update memakai ID baris yang sesuai', async () => {
    const { port } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
    const saved = receipt([receipt().items[0]!, { ...receipt().items[0]!, id: id(84) }]);
    port.create.mockResolvedValueOnce(saved);
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await screen.findByTestId('draft-id');
    fireEvent.change(screen.getByLabelText('Jumlah baris 2'), { target: { value: '3' } });
    const items = [saved.items[0]!, { ...saved.items[1]!, qty: '3.0000' }];
    port.update.mockResolvedValueOnce({ ...saved, version_no: 2, items });
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await waitFor(() => expect(screen.getByTestId('draft-version')).toHaveTextContent('2'));
    expect(port.update).toHaveBeenCalledWith(orderId, 1, { items }, expect.any(String));
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.0000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('3.0000');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it.each(['header UUID', 'line UUID', 'unsafe version', 'duplicate line UUID'])(
    'menolak identitas tidak sah: %s',
    (kind) => {
      const value = receipt();
      if (kind === 'header UUID') value.id = 'invalid';
      if (kind === 'line UUID') value.items[0]!.id = 'invalid';
      if (kind === 'unsafe version') value.version_no = Number.MAX_SAFE_INTEGER + 1;
      if (kind === 'duplicate line UUID') value.items.push({ ...value.items[0]! });
      expect(() => assertDraftReceiptIdentity(value)).toThrow('Isi konsep tidak cocok');
    },
  );
  it('perbandingan UUID tidak membedakan huruf besar dan kecil dan menerima versi positif', () => {
    const value = { ...receipt(), id: 'abcdef00-0000-4000-8000-000000000080' };
    expect(() => assertDraftReceiptIdentity(value, value.id.toUpperCase())).not.toThrow();
  });
});
