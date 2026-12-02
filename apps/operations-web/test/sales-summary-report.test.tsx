// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SalesSummaryView } from '../app/reports/sales/sales-summary';
import {
  jakartaDay,
  presetRange,
  salesCsv,
  salesMessages,
  type SalesSummary,
} from '../app/reports/sales/sales-summary-model';

// RPT-SALES-01 (PRD-RPT-001/002, BR-12.03/05/08): synthetic fixtures only.
const base: SalesSummary = {
  data_as_of: '2026-11-25T10:00:00.000Z',
  metric_version: 'SALES-SUMMARY-1',
  period: { from: '2026-11-24', to: '2026-11-25', days: 2, timezone: 'Asia/Jakarta' },
  scope: {
    all_allowed: true,
    branches: [
      { id: 'b1', code: 'PST', name: 'Toko Pusat' },
      { id: 'b2', code: 'SMU', name: 'Cabang Sambi' },
    ],
  },
  totals: {
    invoices: 3,
    booked_sales: '450000.00',
    cash_sales: '300000.00',
    credit_sales: '150000.00',
    discount_total: '5000.00',
    average_sale: '150000.00',
    voided_invoices: 1,
    voided_amount: '62000.00',
    voids_posted: 1,
    void_refunds: '62000.00',
    collected: '300000.00',
  },
  days: [
    {
      date: '2026-11-24',
      invoices: 1,
      booked_sales: '150000.00',
      voided_amount: '0.00',
      collected: '150000.00',
    },
    {
      date: '2026-11-25',
      invoices: 2,
      booked_sales: '300000.00',
      voided_amount: '62000.00',
      collected: '150000.00',
    },
  ],
  payments_by_method: [
    { code: 'TUNAI', name: 'Tunai', method_type: 'CASH', receipts: 1, amount: '150000.00' },
    { code: 'QRIS', name: 'QRIS statis', method_type: 'QRIS', receipts: 1, amount: '150000.00' },
  ],
  branches: [
    { branch_id: 'b1', code: 'PST', name: 'Toko Pusat', invoices: 3, booked_sales: '450000.00' },
    { branch_id: 'b2', code: 'SMU', name: 'Cabang Sambi', invoices: 0, booked_sales: '0.00' },
  ],
  top_products: [
    {
      sku_id: 's1',
      sku: 'SMN-50',
      name: '=Semen PC 50 kg',
      unit: 'Sak',
      qty_base: '6.0000',
      amount: '390000.00',
      orders: 3,
    },
  ],
  cogs: { available: false, reason: 'BR-06.11/BR-12.12 PENDING' },
};

afterEach(cleanup);

describe('RPT-SALES-01 laporan penjualan', () => {
  it('periode cepat dihitung dalam hari Jakarta', () => {
    // 2026-11-30 18:30 UTC is already 1 December in Jakarta.
    const now = new Date('2026-11-30T18:30:00.000Z');
    expect(jakartaDay(now)).toBe('2026-12-01');
    expect(presetRange('TODAY', now)).toEqual({ from: '2026-12-01', to: '2026-12-01' });
    expect(presetRange('YESTERDAY', now)).toEqual({ from: '2026-11-30', to: '2026-11-30' });
    expect(presetRange('LAST7', now)).toEqual({ from: '2026-11-25', to: '2026-12-01' });
    expect(presetRange('THIS_MONTH', now)).toEqual({ from: '2026-12-01', to: '2026-12-01' });
  });

  it('menampilkan total, batal terpisah, per hari, per cara bayar, per cabang, barang laku', () => {
    render(<SalesSummaryView data={base} locale="id-ID" />);
    const totals = within(screen.getByLabelText('Total'));
    expect(totals.getByText('Rp 450.000')).toBeInTheDocument();
    expect(totals.getByText('1 faktur, tidak termasuk penjualan')).toBeInTheDocument();
    expect(totals.getByText('Uang dikembalikan karena batal')).toBeInTheDocument();
    expect(screen.getByText(/menunggu keputusan Pemilik/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: 'Per hari' })).getAllByRole('row'),
    ).toHaveLength(3);
    expect(
      within(screen.getByRole('table', { name: 'Uang masuk per cara bayar' })).getByText(
        'QRIS statis',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: 'Per cabang' })).getByText('Cabang Sambi'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('table', { name: 'Barang paling laku' })).getByText('6 Sak'),
    ).toBeInTheDocument();
  });

  it('satu hari, satu cabang, tanpa izin uang masuk, tanpa penjualan', () => {
    render(
      <SalesSummaryView
        data={{
          ...base,
          period: { ...base.period, from: '2026-11-25', to: '2026-11-25', days: 1 },
          totals: { ...base.totals, invoices: 0, booked_sales: '0.00', collected: null },
          days: [],
          payments_by_method: null,
          branches: [base.branches[0]!],
          top_products: [],
        }}
        locale="id-ID"
      />,
    );
    expect(screen.getByText('Tidak ada penjualan pada periode ini.')).toBeInTheDocument();
    expect(screen.getByText('Akun Anda tidak boleh melihat uang masuk.')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Per hari' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Per cabang' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Barang paling laku' })).not.toBeInTheDocument();
  });

  it('CSV membawa periode, cabang, waktu data, pengguna, versi metrik; rumus dinetralkan', () => {
    const csv = salesCsv(base, salesMessages('id-ID'), 'pemilik');
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv).toContain('"Periode","2026-11-24 – 2026-11-25"');
    expect(csv).toContain('"Cabang","Toko Pusat; Cabang Sambi"');
    expect(csv).toContain('"User","pemilik"');
    expect(csv).toContain('"Metric","SALES-SUMMARY-1"');
    expect(csv).toContain(`"'=Semen PC 50 kg","SMN-50","6.0000 Sak","390000.00"`);
    expect(csv).toContain('"2026-11-25","2","300000.00","62000.00","150000.00"');
  });
});
