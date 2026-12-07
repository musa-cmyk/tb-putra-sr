// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SalesDraftWorkspace, type DraftPort, type DraftReceipt } from '../app/pos/draft-workspace';
import {
  cartFixtureContext as context,
  cartFixtureOption as option,
  cartFixtureId as id,
} from './helpers/pos-cart-fixture';

const other = {
  ...option,
  option_id: id(95),
  sku_id: id(96),
  product_name: 'Barang berbeda',
  barcode: '00456',
};
function receipt(prefix = false): DraftReceipt {
  return {
    id: id(90),
    document_no: 'DEMO-TARGET-1',
    version_no: 1,
    subtotal: '10.00',
    discount_total: '0.00',
    tax_total: '0.00',
    fee_total: '0.00',
    rounding_adjustment: '0.00',
    grand_total: '10.00',
    items: [
      ...(prefix
        ? [{ id: id(94), sku_id: other.sku_id, unit_id: other.unit_id, qty: '1.0000' }]
        : []),
      { id: id(91), sku_id: option.sku_id, unit_id: option.unit_id, qty: '1.5000' },
      { id: id(92), sku_id: option.sku_id, unit_id: option.unit_id, qty: '4.0000' },
    ],
  };
}
async function show(prefix = false) {
  const value = receipt(prefix);
  const port = {
    create: vi.fn<DraftPort['create']>(),
    update: vi.fn<DraftPort['update']>(),
    read: vi.fn<DraftPort['read']>().mockResolvedValue(value),
  };
  render(
    <SalesDraftWorkspace
      enabled
      context={context}
      options={prefix ? [other, option] : [option]}
      initialOrderId={value.id}
      port={port}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
  await screen.findByTestId('draft-id');
  return { port, value };
}
function scan() {
  fireEvent.change(screen.getByLabelText('Barcode'), { target: { value: '00123' } });
  fireEvent.keyDown(screen.getByLabelText('Barcode'), { key: 'Enter' });
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('L024-AC-004/005: target penggabungan barcode ambigu dipilih eksplisit', () => {
  it.each([false, true])(
    'tidak memilih baris pertama otomatis dan menyimpan ID target yang dipilih; baris lain di depan: %s',
    async (prefix) => {
      const { port, value } = await show(prefix);
      const first = prefix ? 2 : 1;
      const second = first + 1;
      scan();
      const implicit = screen.queryByRole('button', { name: 'Gabung jumlah' });
      if (implicit) fireEvent.click(implicit);
      expect(screen.getByLabelText('Jumlah baris ' + first)).toHaveValue('1.5000');
      expect(screen.getByLabelText('Jumlah baris ' + second)).toHaveValue('4.0000');
      expect(port.update).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Gabung ke baris ' + first })).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'Gabung ke baris ' + second }));
      expect(screen.getByLabelText('Jumlah baris ' + first)).toHaveValue('1.5000');
      expect(screen.getByLabelText('Jumlah baris ' + second)).toHaveValue('5.0000');
      expect(screen.getByLabelText('Barcode')).toHaveFocus();
      const items = value.items.map((line) =>
        line.id === id(92) ? { ...line, qty: '5.0000' } : line,
      );
      port.update.mockResolvedValueOnce({ ...value, version_no: 2, items });
      fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
      await waitFor(() => expect(screen.getByTestId('draft-version')).toHaveTextContent('2'));
      expect(port.update).toHaveBeenCalledWith(value.id, 1, { items }, expect.any(String));
      expect(port.create).not.toHaveBeenCalled();
    },
  );
  it('jumlah invalid tidak mengubah target mana pun dan bisa dipulihkan pada baris yang dipilih', async () => {
    const { port } = await show();
    fireEvent.change(screen.getByLabelText('Jumlah barang'), { target: { value: '0.00001' } });
    scan();
    fireEvent.click(screen.getByRole('button', { name: 'Gabung ke baris 2' }));
    expect(screen.getByRole('alert')).toHaveTextContent('maksimal empat desimal');
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.5000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('4.0000');
    fireEvent.change(screen.getByLabelText('Jumlah barang'), { target: { value: '0.25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gabung ke baris 2' }));
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.5000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('4.2500');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(port.update).not.toHaveBeenCalled();
  });
  it('opsi tambah baris baru tetap terpisah dan tidak menggabungkan dua baris existing', async () => {
    const { port } = await show();
    scan();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah baris baru' }));
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.5000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('4.0000');
    expect(screen.getByLabelText('Jumlah baris 3')).toHaveValue('1.0000');
    expect(port.update).not.toHaveBeenCalled();
    expect(port.create).not.toHaveBeenCalled();
  });
});
