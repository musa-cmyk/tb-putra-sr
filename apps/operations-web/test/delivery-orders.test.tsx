// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryPlanForm, qtyText, type DeliveryPlan } from '../app/delivery/delivery-orders';

// DLV-02b: surat jalan form (partial delivery; Owner decision DLV-03). Synthetic data only.
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
const plan = (changes: Partial<DeliveryPlan> = {}): DeliveryPlan => ({
  sales_order: {
    id: '7c000000-0000-4000-8000-000000000001',
    document_no: 'SO/PST/202611/0001',
    invoice_no: 'INV/PST/202611/0001',
    customer_id: '7c000000-0000-4000-8000-000000000002',
    customer_name: 'Proyek Ruko',
  },
  lines: [
    {
      sales_order_item_id: '7c000000-0000-4000-8000-000000000011',
      line_no: 1,
      sku: 'SMN-50',
      name: 'Semen PC 50 kg',
      unit: 'Sak',
      sold_qty_base: '100.0000',
      planned_qty_base: '30.0000',
      remaining_qty_base: '70.0000',
    },
    {
      sales_order_item_id: '7c000000-0000-4000-8000-000000000012',
      line_no: 2,
      sku: 'BSI-10',
      name: 'Besi beton 10 mm',
      unit: 'Batang',
      sold_qty_base: '20.0000',
      planned_qty_base: '20.0000',
      remaining_qty_base: '0.0000',
    },
  ],
  addresses: [
    {
      id: '7c000000-0000-4000-8000-000000000021',
      label: 'Lokasi proyek',
      address_type: 'DELIVERY',
      address_line: 'Jl. Raya Nogosari 12',
      city: 'Boyolali',
      is_default: true,
    },
  ],
  recipient: { name: 'Pak Mandor', phone: '0812 3456 7890' },
  delivery_orders: [],
  fully_planned: false,
  ...changes,
});

afterEach(cleanup);

describe('DLV-02b formulir surat jalan', () => {
  it('menampilkan hanya baris yang masih tersisa dan mengirim jumlah yang diubah', () => {
    const onSubmit = vi.fn();
    render(<DeliveryPlanForm plan={plan()} locale="id-ID" busy={false} onSubmit={onSubmit} />);
    const table = screen.getByRole('table', { name: 'Barang' });
    expect(within(table).getAllByRole('row')).toHaveLength(2); // header + one open line
    expect(within(table).queryByText('Besi beton 10 mm')).not.toBeInTheDocument();
    const input = screen.getByLabelText('Kirim kali ini Semen PC 50 kg');
    expect(input).toHaveValue('70');
    fireEvent.change(input, { target: { value: '30' } });
    expect(screen.getByLabelText('Nama penerima')).toHaveValue('Pak Mandor');
    fireEvent.submit(screen.getByRole('form', { name: 'Buat surat jalan' }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        sales_order_id: '7c000000-0000-4000-8000-000000000001',
        delivery_address_id: '7c000000-0000-4000-8000-000000000021',
        recipient_name: 'Pak Mandor',
        recipient_phone: '0812 3456 7890',
        items: [{ sales_order_item_id: '7c000000-0000-4000-8000-000000000011', qty: '30' }],
      }),
    );
  });

  it('menolak kirim tanpa jumlah; memberi tahu bila semua sudah dibuat atau alamat kosong', () => {
    const onSubmit = vi.fn();
    render(<DeliveryPlanForm plan={plan()} locale="id-ID" busy={false} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText('Kirim kali ini Semen PC 50 kg'), {
      target: { value: '0' },
    });
    fireEvent.submit(screen.getByRole('form', { name: 'Buat surat jalan' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Isi jumlah kirim minimal satu barang.')).toBeInTheDocument();
    cleanup();
    render(
      <DeliveryPlanForm
        plan={plan({
          lines: plan().lines.map((l) => ({ ...l, remaining_qty_base: '0.0000' })),
          fully_planned: true,
        })}
        locale="id-ID"
        busy={false}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByText(/sudah dibuatkan surat jalan/)).toBeInTheDocument();
    cleanup();
    render(
      <DeliveryPlanForm
        plan={plan({ addresses: [] })}
        locale="id-ID"
        busy={false}
        onSubmit={onSubmit}
      />,
    );
    expect(screen.getByText(/belum punya alamat aktif/)).toBeInTheDocument();
  });

  it('angka jumlah ditampilkan tanpa nol berlebih', () => {
    expect(qtyText('70.0000')).toBe('70');
    expect(qtyText('2.5000')).toBe('2.5');
    expect(qtyText('0.0000')).toBe('0');
  });
});
