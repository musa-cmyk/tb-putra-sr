// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SalesDraftWorkspace, type DraftPort, type DraftReceipt } from '../app/pos/draft-workspace';
import {
  cartFixtureContext as context,
  cartFixtureOption as option,
  cartFixtureId as id,
} from './helpers/pos-cart-fixture';

const orderId = id(70);
const lineId = id(71);
const other = {
  ...option,
  option_id: id(72),
  sku_id: id(73),
  product_name: 'Pipa contoh',
  barcode: '00456',
};
function receipt(qty = '1.5', includeOther = false): DraftReceipt {
  return {
    id: orderId,
    document_no: 'DEMO-SAL-UNIT-1',
    version_no: 3,
    subtotal: '10.00',
    discount_total: '0.00',
    tax_total: '0.00',
    fee_total: '0.00',
    rounding_adjustment: '0.00',
    grand_total: '10.00',
    items: [
      { id: lineId, sku_id: option.sku_id, unit_id: option.unit_id, qty },
      ...(includeOther
        ? [{ id: id(74), sku_id: other.sku_id, unit_id: other.unit_id, qty: '1' }]
        : []),
    ],
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function show(includeOther = false) {
  const port = {
    create: vi.fn<DraftPort['create']>(),
    update: vi.fn<DraftPort['update']>().mockResolvedValue(receipt('3.5000', includeOther)),
    read: vi.fn<DraftPort['read']>().mockResolvedValue(receipt('1.5', includeOther)),
  };
  const user = userEvent.setup();
  render(
    <SalesDraftWorkspace
      enabled
      context={context}
      options={includeOther ? [option, other] : [option]}
      port={port}
      initialOrderId={orderId}
    />,
  );
  await user.click(screen.getByRole('button', { name: 'Buka konsep tersimpan' }));
  await waitFor(() => expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('1.5000'));
  return { port, user };
}

async function applyQuantity(user: ReturnType<typeof userEvent.setup>, value: string) {
  await user.clear(screen.getByLabelText('Jumlah baris 1'));
  await user.type(screen.getByLabelText('Jumlah baris 1'), value);
  await user.click(screen.getByRole('button', { name: 'Ubah baris 1' }));
}
async function scanDuplicate(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Barcode'), '00123{Enter}');
  await screen.findByRole('button', { name: 'Gabung jumlah' });
}

describe('L024-AC-002/004/005 draft resume and barcode quantity edits', () => {
  it('saves the merged quantity after a resumed line was edited, rather than the old edit overlay', async () => {
    const { user, port } = await show();
    await applyQuantity(user, '2.5');
    await scanDuplicate(user);
    await user.click(screen.getByRole('button', { name: 'Gabung jumlah' }));
    await user.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    await waitFor(() => expect(port.update).toHaveBeenCalledOnce());
    expect(port.update.mock.calls[0]?.[2]).toEqual({
      items: [{ id: lineId, sku_id: option.sku_id, unit_id: option.unit_id, qty: '3.5000' }],
    });
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('3.5000');
    expect(port.create).not.toHaveBeenCalled();
  });

  it('preserves inputs on a failed merge and clears only the successfully changed row on recovery', async () => {
    const { user, port } = await show(true);
    await applyQuantity(user, '2.5');
    await user.clear(screen.getByLabelText('Jumlah baris 2'));
    await user.type(screen.getByLabelText('Jumlah baris 2'), '7.75');
    await user.clear(screen.getByLabelText('Jumlah barang'));
    await user.type(screen.getByLabelText('Jumlah barang'), '0.00001');
    await scanDuplicate(user);
    await user.click(screen.getByRole('button', { name: 'Gabung jumlah' }));
    expect(screen.getByRole('alert')).toHaveTextContent('maksimal empat desimal');
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('2.5000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('7.75');
    expect(port.update).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('Jumlah barang'));
    await user.type(screen.getByLabelText('Jumlah barang'), '1');
    await user.click(screen.getByRole('button', { name: 'Gabung jumlah' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('3.5000');
    expect(screen.getByLabelText('Jumlah baris 2')).toHaveValue('7.75');
    expect(port.update).not.toHaveBeenCalled();
    expect(port.create).not.toHaveBeenCalled();
  });
});
