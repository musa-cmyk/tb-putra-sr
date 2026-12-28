// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppHeader } from '../app/components/app-header';
import { LocaleProvider } from '../app/lib/i18n';
import { AgingView } from '../app/finance/receivables/receivable-aging';
import { LedgerView } from '../app/finance/receivables/[customerId]/customer-ledger';
import {
  agingCsv,
  receivableMessages,
  type Aging,
  type CustomerLedger,
} from '../app/finance/receivables/receivables-model';

// CRD-01c (REC-01, Lock API PAY-07/PAY-08, BR-05.12): synthetic fixtures only.
const shell = vi.hoisted(() => ({
  permissions: [] as string[],
  scopes: [] as Array<{ scope_type: string; scope_id: string; effect: 'ALLOW' | 'DENY' }>,
}));
vi.mock('../app/providers', () => ({
  useSession: () => ({
    status: 'authenticated',
    accessToken: 'synthetic',
    logout: vi.fn(),
    profile: {
      user: { id: 'u', username: 'pemilik', account_status: 'ACTIVE', mfa_enabled: false },
      permissions: shell.permissions,
      effective_scopes: shell.scopes,
      session: { id: 's', context: { company_id: 'company-1', branch_id: null } },
    },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/finance/receivables',
}));

const zero = { current: '0.00', d1_30: '0.00', d31_60: '0.00', d61_90: '0.00', d90_plus: '0.00' };
const aging: Aging = {
  data_as_of: '2026-11-25T03:00:00.000Z',
  as_of_date: '2026-11-25',
  grace_days: 7,
  totals: {
    ...zero,
    current: '150000.00',
    d1_30: '200000.00',
    d90_plus: '50000.00',
    outstanding: '390000.00',
    credit_balance: '-10000.00',
  },
  customers: [
    {
      customer_id: 'da000000-0000-4000-8000-000000000001',
      customer_no: 'C-001',
      name: '=Kontraktor Jaya',
      outstanding: '300000.00',
      buckets: { ...zero, current: '50000.00', d1_30: '200000.00', d90_plus: '50000.00' },
      credit_balance: '0.00',
      open_invoices: 3,
      overdue_invoices: 2,
      oldest_due_date: '2026-08-17',
      max_days_past_due: 100,
      state: 'CREDIT_HOLD',
      credit: {
        credit_limit: '1000000.00',
        payment_term_days: 14,
        credit_status: 'ACTIVE',
        available: '700000.00',
      },
    },
    {
      customer_id: 'da000000-0000-4000-8000-000000000002',
      customer_no: 'C-002',
      name: 'Toko "Makmur"',
      outstanding: '90000.00',
      buckets: { ...zero, current: '100000.00' },
      credit_balance: '-10000.00',
      open_invoices: 1,
      overdue_invoices: 0,
      oldest_due_date: '2026-12-01',
      max_days_past_due: 0,
      state: 'CURRENT',
      credit: null,
    },
  ],
};

afterEach(cleanup);

describe('CRD-01c umur piutang', () => {
  it('menampilkan total per kelompok umur dan keadaan tiap pelanggan', () => {
    render(<AgingView data={aging} locale="id-ID" onDownload={vi.fn()} />);
    const table = screen.getByRole('table', { name: 'Umur piutang' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4); // header, 2 customers, totals
    expect(within(rows[1]!).getByText('=Kontraktor Jaya')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Kredit baru ditahan')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('3 (2 telat) faktur')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Lancar')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Kelebihan bayar Rp -10.000')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('Rp 390.000')).toBeInTheDocument();
    expect(
      within(rows[1]!).getByRole('link', { name: 'Lihat rincian =Kontraktor Jaya' }),
    ).toHaveAttribute('href', '/finance/receivables/da000000-0000-4000-8000-000000000001');
    expect(screen.getByLabelText(/telat lebih dari 7 hari/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unduh CSV' })).toBeInTheDocument();
    // Mobile cards show only buckets that hold money.
    const cards = within(screen.getByRole('list', { name: 'Umur piutang' })).getAllByRole(
      'listitem',
    );
    expect(within(cards[1]!).queryByText('Telat 1–30 hari')).not.toBeInTheDocument();
  });

  it('kosong: memberi tahu dan tidak menawarkan unduhan', () => {
    render(<AgingView data={{ ...aging, customers: [] }} locale="id-ID" onDownload={vi.fn()} />);
    expect(screen.getByText('Tidak ada pelanggan untuk pilihan ini.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unduh CSV' })).not.toBeInTheDocument();
  });

  it('CSV memakai angka asli, menutup rumus spreadsheet, dan memuat baris total', () => {
    const csv = agingCsv(aging, receivableMessages('id-ID'));
    const lines = csv.replace('﻿', '').trim().split('\r\n');
    expect(csv.startsWith('﻿')).toBe(true);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain(`"'=Kontraktor Jaya","C-001","50000.00","200000.00"`);
    expect(lines[2]).toContain('"Toko ""Makmur"""');
    expect(lines[2]).toContain('"-10000.00","90000.00"');
    expect(lines[3]!.startsWith('"Total",""')).toBe(true);
    expect(lines[3]).toContain('"390000.00"');
  });

  it('rincian pelanggan: faktur terbuka, riwayat dengan saldo berjalan, tombol bayar', () => {
    const ledger: CustomerLedger = {
      data_as_of: aging.data_as_of,
      as_of_date: aging.as_of_date,
      grace_days: 7,
      customer: { id: 'c', customer_no: 'C-001', name: 'Kontraktor Jaya' },
      credit: { credit_limit: '1000000.00', payment_term_days: 14, credit_status: 'ACTIVE' },
      balance: '250000.00',
      open_invoices: [
        {
          id: 'i1',
          document_no: 'DEMO-INV-1',
          invoice_date: '2026-08-03',
          due_date: '2026-08-17',
          original_amount: '300000.00',
          balance: '250000.00',
          days_past_due: 100,
          bucket: 'd90_plus',
        },
      ],
      entries: [
        {
          id: 'e2',
          occurred_at: '2026-09-01T03:00:00.000Z',
          entry_type: 'PAYMENT',
          amount_delta: '-50000.00',
          running_balance: '250000.00',
          invoice_document_no: 'DEMO-INV-1',
          receipt_document_no: 'RCP-1',
        },
        {
          id: 'e1',
          occurred_at: '2026-08-03T03:00:00.000Z',
          entry_type: 'INVOICE',
          amount_delta: '300000.00',
          running_balance: '300000.00',
          invoice_document_no: 'DEMO-INV-1',
          receipt_document_no: null,
        },
      ],
    };
    const { rerender } = render(
      <LedgerView data={ledger} locale="id-ID" formatDateTime={(v) => v} canPay />,
    );
    const open = screen.getByRole('table', { name: 'Faktur yang belum lunas' });
    expect(within(open).getByText('Telat lebih dari 90 hari')).toBeInTheDocument();
    const history = within(screen.getByRole('table', { name: 'Riwayat buku piutang' }));
    const rows = history.getAllByRole('row');
    expect(within(rows[1]!).getByText('Pembayaran')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Rp -50.000')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Faktur kredit')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Catat pembayaran' })).toHaveAttribute(
      'href',
      '/payments/receipts/new',
    );
    rerender(
      <LedgerView
        data={{ ...ledger, open_invoices: [], credit: null }}
        locale="id-ID"
        formatDateTime={(v) => v}
        canPay
      />,
    );
    expect(screen.getByText('Tidak ada faktur yang belum lunas.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Catat pembayaran' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Belum diatur')).toHaveLength(2);
  });
});

describe('CRD-01c menu Umur piutang', () => {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <LocaleProvider>{children}</LocaleProvider>
  );
  const link = () =>
    within(screen.getByRole('navigation', { name: 'Primary navigation' })).queryByRole('link', {
      name: 'Umur piutang',
    });
  beforeEach(() => {
    localStorage.clear();
    shell.permissions = ['finance.receivable.read'];
    shell.scopes = [{ scope_type: 'COMPANY', scope_id: 'company-1', effect: 'ALLOW' }];
  });

  it('tampil untuk akun seluruh perusahaan dengan izin baca piutang', () => {
    render(<AppHeader />, { wrapper: Wrapper });
    expect(link()).toHaveAttribute('href', '/finance/receivables');
  });

  it('tersembunyi untuk akun satu cabang atau tanpa izin (server tetap menolak)', () => {
    shell.scopes = [{ scope_type: 'BRANCH', scope_id: 'branch-1', effect: 'ALLOW' }];
    render(<AppHeader />, { wrapper: Wrapper });
    expect(link()).not.toBeInTheDocument();
    cleanup();
    shell.scopes = [
      { scope_type: 'COMPANY', scope_id: 'company-1', effect: 'ALLOW' },
      { scope_type: 'BRANCH', scope_id: 'branch-2', effect: 'DENY' },
    ];
    render(<AppHeader />, { wrapper: Wrapper });
    expect(link()).not.toBeInTheDocument();
    cleanup();
    shell.permissions = [];
    shell.scopes = [{ scope_type: 'COMPANY', scope_id: 'company-1', effect: 'ALLOW' }];
    render(<AppHeader />, { wrapper: Wrapper });
    expect(link()).not.toBeInTheDocument();
  });
});
