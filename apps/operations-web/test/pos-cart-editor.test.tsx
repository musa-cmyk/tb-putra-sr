// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TemporaryCartEditor } from '../app/pos/cart-editor';
import {
  cartFixtureContext as context,
  cartFixtureOption as option,
  cartFixtureId as id,
} from './helpers/pos-cart-fixture';
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function review(options = [option]) {
  return render(
    <TemporaryCartEditor mode="synthetic-review" context={context} options={options} />,
  );
}
async function scan(user: ReturnType<typeof userEvent.setup>, code = '00123') {
  await user.type(screen.getByLabelText('Scan barcode'), `${code}{Enter}`);
}
describe('L024-AC-018 subset editor sintetis, tanpa writer/otorisasi API', () => {
  it('default tertutup tidak menampilkan data atau memberi aksi bisnis', () => {
    render(<TemporaryCartEditor context={context} options={[option]} />);
    expect(
      screen.getByText('Editor belum tersedia. Tidak ada transaksi yang dibuat.'),
    ).toBeVisible();
    expect(screen.queryByText('Kabel contoh')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
  it('scan keyboard mempertahankan fokus, menambah qty, dan tidak memberi total palsu', async () => {
    const user = userEvent.setup();
    review();
    await scan(user);
    await scan(user);
    expect(screen.getByLabelText('Jumlah Kabel contoh, baris 1')).toHaveValue('2.0000');
    expect(screen.getByRole('list', { name: 'Baris keranjang sementara' }).children).toHaveLength(
      1,
    );
    expect(screen.getByLabelText('Scan barcode')).toHaveFocus();
    expect(screen.getByText('Total akhir belum tersedia')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Simpan / Hold belum tersedia' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Konfirmasi / Bayar belum tersedia' }),
    ).toBeDisabled();
    expect(screen.queryByText(/Rp0/)).not.toBeInTheDocument();
  });
  it('qty salah mempertahankan baris/input, lalu recovery exact dan warning stock', async () => {
    const user = userEvent.setup();
    review();
    await scan(user);
    const field = screen.getByLabelText('Jumlah Kabel contoh, baris 1');
    await user.clear(field);
    await user.type(field, '-1');
    await user.click(screen.getByRole('button', { name: 'Terapkan jumlah baris 1' }));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(field).toHaveValue('-1');
    expect(screen.getByText(/Jumlah: 1,0000 M/)).toBeVisible();
    await user.clear(field);
    await user.type(field, '4,25');
    await user.click(screen.getByRole('button', { name: 'Terapkan jumlah baris 1' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(field).toHaveValue('4.2500');
    expect(screen.getByText(/Stok saat ini tidak cukup/)).toBeVisible();
  });
  it('barcode multi-unit meminta pilihan; tidak otomatis memilih unit', async () => {
    const user = userEvent.setup();
    review([
      { ...option, barcode_target: 'SKU' },
      {
        ...option,
        option_id: id(12),
        unit_id: id(13),
        unit_code: 'ROL',
        unit_scale: 0,
        conversion_to_base: '100.00000000',
        barcode_target: 'SKU',
      },
    ]);
    await scan(user);
    expect(screen.getByRole('group', { name: 'Pilih satuan dan lokasi' })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Baris keranjang sementara' }).children).toHaveLength(
      0,
    );
    await user.click(screen.getByRole('button', { name: 'Kabel contoh · ROL · Gudang contoh' }));
    expect(screen.getByRole('heading', { name: 'Kabel contoh · ROL' })).toBeVisible();
  });
  it('dua baris target sama perlu pilihan baris sebelum scan berikutnya', async () => {
    const user = userEvent.setup();
    review();
    await user.click(screen.getByRole('button', { name: 'Tambah baris' }));
    await user.click(screen.getByRole('button', { name: 'Tambah baris' }));
    await scan(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Pilih baris');
    await user.click(screen.getByRole('radio', { name: 'Pilih baris 2 untuk scan berikutnya' }));
    await user.clear(screen.getByLabelText('Scan barcode'));
    await scan(user);
    expect(screen.getByLabelText('Jumlah Kabel contoh, baris 1')).toHaveValue('1.0000');
    expect(screen.getByLabelText('Jumlah Kabel contoh, baris 2')).toHaveValue('2.0000');
  });
  it('clear membutuhkan konfirmasi; batal mempertahankan input dan setuju mengosongkan', async () => {
    const user = userEvent.setup();
    review();
    await scan(user);
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await user.click(screen.getByRole('button', { name: 'Kosongkan keranjang' }));
    expect(screen.getByLabelText('Jumlah Kabel contoh, baris 1')).toBeVisible();
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole('button', { name: 'Kosongkan keranjang' }));
    expect(screen.getByRole('list', { name: 'Baris keranjang sementara' }).children).toHaveLength(
      0,
    );
    expect(screen.getByLabelText('Scan barcode')).toHaveFocus();
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it('context/session/projection berubah membuang state lama sebelum data baru tampil', async () => {
    const user = userEvent.setup();
    const view = review();
    await scan(user);
    view.rerender(
      <TemporaryCartEditor
        mode="synthetic-review"
        context={{ ...context, session_epoch: 2 }}
        options={[option]}
      />,
    );
    expect(screen.getByRole('list', { name: 'Baris keranjang sementara' }).children).toHaveLength(
      0,
    );
    await scan(user);
    view.rerender(
      <TemporaryCartEditor
        mode="synthetic-review"
        context={context}
        options={[{ ...option, sku_unit_revision: 2 }]}
      />,
    );
    expect(screen.getByRole('list', { name: 'Baris keranjang sementara' }).children).toHaveLength(
      0,
    );
  });
  it('projection lintas context menutup tampilan; data dari opsi tidak dibocorkan', () => {
    review([{ ...option, company_id: id(99), product_name: 'RAHASIA_CONTOH' }]);
    expect(screen.getByRole('alert')).toHaveTextContent('belum tersedia');
    expect(screen.queryByText('RAHASIA_CONTOH')).not.toBeInTheDocument();
  });
  it('scan/edit/hapus/clear tidak menulis storage atau mengirim request', async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, 'fetch');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    review();
    await scan(user);
    await user.click(
      within(screen.getByRole('list')).getByRole('button', { name: 'Hapus baris 1' }),
    );
    expect(screen.getByText('Keranjang kosong. Pilih atau scan barang contoh.')).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(getItem).not.toHaveBeenCalled();
  });
});
