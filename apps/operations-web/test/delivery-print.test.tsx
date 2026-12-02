// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DeliveryPrintBody,
  type DeliveryPrint,
} from '../app/delivery/[deliveryId]/print/delivery-print';

// DLV-02c: surat jalan A5 content (workflow 03-E §13 minimum content). Synthetic data only.
const print = (changes: Partial<DeliveryPrint> = {}): DeliveryPrint => ({
  print_id: '7e000000-0000-4000-8000-000000000001',
  copy_no: 1,
  reprint: false,
  layout: 'A5',
  printed_at: '2026-11-26T05:00:00.000Z',
  printed_by: 'gudang',
  store: {
    company_name: 'Putra SR',
    branch_name: 'Pusat',
    address_lines: ['Jl. Solo-Purwodadi Km 12'],
    phone: null,
  },
  delivery: {
    id: '7e000000-0000-4000-8000-000000000002',
    document_no: 'SJ/PST/202611/0001',
    status: 'WAITING',
    scheduled_date: '2026-11-27',
    warehouse_name: 'Gudang Utama',
    notes: null,
    sales_document_no: 'SO/PST/202611/0007',
    invoice_no: 'INV/PST/202611/0007',
    customer_name: null,
    recipient_name: 'Pak Mandor',
    recipient_phone: '0812 3456 7890',
    address_text: 'Jl. Raya Nogosari 12, Boyolali',
    created_by: 'gudang',
  },
  items: [
    { line_no: 1, sku: 'SMN-50', name: 'Semen PC 50 kg', unit: 'Sak', qty: '40' },
    { line_no: 2, sku: 'PSR-1', name: 'Pasir', unit: 'm3', qty: '1.5' },
  ],
  ...changes,
});

afterEach(cleanup);

describe('DLV-02c lembar surat jalan A5', () => {
  it('memuat isi minimum: nomor, faktur, penerima, alamat, barang, tanda tangan', () => {
    render(<DeliveryPrintBody print={print()} locale="id-ID" />);
    const sheet = screen.getByTestId('delivery-note-a5');
    for (const value of [
      'SURAT JALAN',
      'SJ/PST/202611/0001',
      'ASLI',
      'INV/PST/202611/0007',
      'SO/PST/202611/0007',
      '27 November 2026',
      'Gudang Utama',
      'Pak Mandor, 0812 3456 7890',
      'Jl. Raya Nogosari 12, Boyolali',
      'Sopir',
    ])
      expect(within(sheet).getByText(value)).toBeInTheDocument();
    const rows = within(sheet).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[2]!).getByText('1.5')).toBeInTheDocument();
    // Walk-in customer and no notes: no empty "Catatan" line.
    expect(within(sheet).queryByText(/Catatan/)).not.toBeInTheDocument();
  });

  it('cetak ulang ditandai SALINAN dengan nomornya', () => {
    render(<DeliveryPrintBody print={print({ copy_no: 3, reprint: true })} locale="id-ID" />);
    expect(screen.getByText('SALINAN KE-3')).toBeInTheDocument();
    expect(screen.queryByText('ASLI')).not.toBeInTheDocument();
  });
});
