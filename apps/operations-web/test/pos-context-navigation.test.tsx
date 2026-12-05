// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SalesDraftWorkspace, type DraftPort, type DraftReceipt } from '../app/pos/draft-workspace';
import type { PosContextControl, RegisterPosContextControl } from '../app/pos/pos-context-control';
import {
  cartFixtureContext as context,
  cartFixtureOption as option,
  cartFixtureId as id,
} from './helpers/pos-cart-fixture';

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
beforeAll(() => {
  // Native dialog API/fokus dibuktikan terpisah pada Chromium; jsdom hanya open state.
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterAll(() => {
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});
afterEach(cleanup);
const receipt: DraftReceipt = {
  id: id(30),
  document_no: 'DEMO-SAL-000001',
  version_no: 1,
  subtotal: '25.00',
  discount_total: '0.00',
  tax_total: '2.50',
  fee_total: '0.00',
  rounding_adjustment: '0.50',
  grand_total: '28.00',
  items: [{ id: id(31), sku_id: option.sku_id, unit_id: option.unit_id, qty: '2.5000' }],
};
function setup() {
  let control: PosContextControl | null = null;
  const register: RegisterPosContextControl = (c) => {
    control = c;
    return () => {
      if (control === c) control = null;
    };
  };
  const navigate = vi.fn(),
    create = vi.fn<DraftPort['create']>().mockResolvedValue(receipt),
    update = vi.fn<DraftPort['update']>(),
    read = vi.fn<DraftPort['read']>().mockResolvedValue(receipt);
  const result = render(
    <>
      <button onClick={() => control?.requestSwitch()}>Konteks</button>
      <SalesDraftWorkspace
        enabled
        context={context}
        options={[option]}
        port={{ create, update, read }}
        registerContextControl={register}
        onSwitchContext={navigate}
      />
    </>,
  );
  fireEvent.change(screen.getByLabelText('Jumlah barang'), { target: { value: '2,5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Tambah barang' }));
  const open = () => fireEvent.click(screen.getByRole('button', { name: 'Konteks' }));
  return { ...result, navigate, create, update, read, open };
}
describe('BR-01.03/BR-04.08: pindah Konteks cart DRAFT', () => {
  it('batal pindah mempertahankan input, tanpa simpan atau navigasi', () => {
    const f = setup();
    f.open();
    expect(screen.getByRole('dialog', { name: 'Sebelum pindah konteks' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Batal pindah' }));
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('2.5000');
    expect(f.create).not.toHaveBeenCalled();
    expect(f.navigate).not.toHaveBeenCalled();
  });
  it('bersihkan eksplisit menutup editor sebelum navigasi tanpa write', () => {
    const f = setup();
    f.open();
    fireEvent.click(screen.getByRole('button', { name: 'Bersihkan dan pindah' }));
    expect(screen.queryByLabelText('Jumlah baris 1')).not.toBeInTheDocument();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(f.navigate).toHaveBeenCalledTimes(1);
  });
  it('simpan yang dipilih pengguna memakai writer existing lalu menutup dan pindah', async () => {
    const f = setup();
    f.open();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan dan pindah' }));
    await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        customer_id: null,
        fulfillment_type: 'PICKUP',
        items: [{ sku_id: option.sku_id, unit_id: option.unit_id, qty: '2.5000' }],
      }),
      expect.any(String),
    );
    expect(screen.queryByLabelText('Jumlah baris 1')).not.toBeInTheDocument();
  });
  it('simpan gagal tetap membuka dialog dan mempertahankan cart', async () => {
    const f = setup();
    f.create.mockRejectedValueOnce(Error('Konflik versi sintetis'));
    f.open();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan dan pindah' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Konflik versi sintetis');
    expect(f.navigate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('2.5000');
  });
  it('jumlah tidak sah menolak simpan sebelum HTTP dan tidak berpindah', async () => {
    const f = setup();
    fireEvent.change(screen.getByLabelText('Jumlah baris 1'), { target: { value: '0' } });
    f.open();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan dan pindah' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.navigate).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Jumlah baris 1')).toHaveValue('0');
  });
  it('permintaan aktif menahan pindah tanpa membentuk dialog baru', async () => {
    const f = setup();
    let complete: (r: DraftReceipt) => void = () => {};
    f.create.mockImplementationOnce(
      () =>
        new Promise((done) => {
          complete = done;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Simpan konsep' }));
    f.open();
    expect(f.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Tunggu permintaan');
    complete(receipt);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Simpan konsep' })).not.toBeDisabled(),
    );
    f.open();
    expect(f.navigate).toHaveBeenCalledTimes(1);
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it('unmount melepas kontrol dan peringatan reload yang sensitif', () => {
    const f = setup(),
      event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    f.unmount();
    const next = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(false);
  });
  it('Escape saat save yang dipilih masih berjalan tidak membatalkan hasil yang belum diketahui', async () => {
    const f = setup();
    let complete: (r: DraftReceipt) => void = () => {};
    f.create.mockImplementationOnce(
      () =>
        new Promise((done) => {
          complete = done;
        }),
    );
    f.open();
    fireEvent.click(screen.getByRole('button', { name: 'Simpan dan pindah' }));
    const dialog = screen.getByRole('dialog'),
      cancel = new Event('cancel', { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog).toBeVisible();
    expect(f.navigate).not.toHaveBeenCalled();
    complete(receipt);
    await waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(1));
  });
});
