import type { Locale } from '../../lib/i18n';
import { formatSalesDecimal } from '../../sales/orders/sales-decimal';

// CRD-01c (Lock API PAY-07/PAY-08, REC-01, BR-05.12). Shapes of the receivable aging read and
// the customer sub-ledger. All amounts are canonical decimal strings computed by the server.

export const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
export type Bucket = (typeof BUCKETS)[number];
export type AgingState = 'NO_RECEIVABLE' | 'CREDIT_HOLD' | 'OVERDUE' | 'CURRENT';
export type AgingFilter = 'OUTSTANDING' | 'OVERDUE' | 'ALL';
export type CreditTerms = {
  credit_limit: string;
  payment_term_days: number;
  credit_status: 'ACTIVE' | 'INACTIVE';
  available?: string;
};
export type AgingCustomer = {
  customer_id: string;
  customer_no: string;
  name: string;
  outstanding: string;
  buckets: Record<Bucket, string>;
  credit_balance: string;
  open_invoices: number;
  overdue_invoices: number;
  oldest_due_date: string | null;
  max_days_past_due: number | null;
  state: AgingState;
  credit: CreditTerms | null;
};
export type Aging = {
  data_as_of: string;
  as_of_date: string;
  grace_days: number;
  totals: Record<Bucket | 'outstanding' | 'credit_balance', string>;
  customers: AgingCustomer[];
};
export type CustomerLedger = {
  data_as_of: string;
  as_of_date: string;
  grace_days: number;
  customer: { id: string; customer_no: string; name: string };
  credit: CreditTerms | null;
  balance: string;
  open_invoices: {
    id: string;
    document_no: string;
    invoice_date: string;
    due_date: string;
    original_amount: string;
    balance: string;
    days_past_due: number;
    bucket: Bucket | null;
  }[];
  entries: {
    id: string;
    occurred_at: string;
    entry_type: string;
    amount_delta: string;
    running_balance: string;
    invoice_document_no: string | null;
    receipt_document_no: string | null;
  }[];
};

export const receivableText = {
  'id-ID': {
    title: 'Umur piutang',
    intro:
      'Utang pelanggan dari penjualan kredit, dikelompokkan menurut berapa hari lewat jatuh tempo. Angka dihitung ulang dari buku piutang setiap kali halaman dimuat.',
    asOf: 'Data per',
    loading: 'Memuat umur piutang…',
    refresh: 'Muat ulang',
    filter: 'Tampilkan',
    filterForm: 'Saring daftar',
    filters: {
      OUTSTANDING: 'Yang masih punya utang',
      OVERDUE: 'Hanya yang telat bayar',
      ALL: 'Semua pelanggan kredit',
    } satisfies Record<AgingFilter, string>,
    search: 'Cari nama atau nomor pelanggan',
    apply: 'Terapkan',
    csv: 'Unduh CSV',
    empty: 'Tidak ada pelanggan untuk pilihan ini.',
    customer: 'Pelanggan',
    outstanding: 'Total utang',
    overpaid: 'Kelebihan bayar',
    status: 'Keadaan',
    total: 'Total',
    oldest: 'Jatuh tempo tertua',
    invoices: 'Faktur terbuka',
    late: 'telat',
    invoiceUnit: 'faktur',
    days: 'hari',
    detail: 'Lihat rincian',
    limit: 'Batas kredit',
    available: 'Sisa batas',
    term: 'Tempo',
    noProfile: 'Belum diatur',
    buckets: {
      current: 'Belum jatuh tempo',
      d1_30: 'Telat 1–30 hari',
      d31_60: 'Telat 31–60 hari',
      d61_90: 'Telat 61–90 hari',
      d90_plus: 'Telat lebih dari 90 hari',
    } satisfies Record<Bucket, string>,
    states: {
      NO_RECEIVABLE: 'Lunas',
      CREDIT_HOLD: 'Kredit baru ditahan',
      OVERDUE: 'Ada yang telat',
      CURRENT: 'Lancar',
    } satisfies Record<AgingState, string>,
    holdNote:
      'Kredit baru ditahan bila ada faktur telat lebih dari {days} hari; Pemeriksa dapat memberi pengecualian per penjualan.',
    scope: 'Halaman ini hanya untuk akun dengan akses seluruh perusahaan.',
    unknown: 'Data belum bisa dimuat. Muat ulang halaman lalu coba lagi.',
    // Ledger page
    back: 'Kembali ke umur piutang',
    balance: 'Saldo utang',
    openInvoices: 'Faktur yang belum lunas',
    noOpen: 'Tidak ada faktur yang belum lunas.',
    invoice: 'Faktur',
    invoiceDate: 'Tanggal faktur',
    dueDate: 'Jatuh tempo',
    original: 'Nilai faktur',
    remaining: 'Sisa',
    daysLate: 'Hari telat',
    history: 'Riwayat buku piutang',
    historyNote: 'Terbaru di atas. Saldo adalah sisa utang setelah baris itu.',
    noHistory: 'Belum ada catatan piutang untuk pelanggan ini.',
    when: 'Waktu',
    kind: 'Jenis',
    change: 'Perubahan',
    after: 'Saldo',
    receipt: 'Bukti bayar',
    pay: 'Catat pembayaran',
    entries: {
      INVOICE: 'Faktur kredit',
      PAYMENT: 'Pembayaran',
      INVOICE_VOID: 'Pembatalan faktur',
      VOID_REFUND: 'Pengembalian karena batal',
      DEPOSIT_APPLY: 'Dibayar pakai deposit',
      RETURN_CREDIT: 'Potongan retur',
      RETURN_REFUND: 'Uang retur dikembalikan',
    } as Record<string, string>,
  },
  'en-US': {
    title: 'Receivable aging',
    intro:
      'Customer debt from credit sales, grouped by days past the due date. Figures are rebuilt from the receivable ledger every time this page loads.',
    asOf: 'Data as of',
    loading: 'Loading receivable aging…',
    refresh: 'Reload',
    filter: 'Show',
    filterForm: 'Filter the list',
    filters: {
      OUTSTANDING: 'Customers who still owe',
      OVERDUE: 'Only late payers',
      ALL: 'All credit customers',
    } satisfies Record<AgingFilter, string>,
    search: 'Search customer name or number',
    apply: 'Apply',
    csv: 'Download CSV',
    empty: 'No customers for this selection.',
    customer: 'Customer',
    outstanding: 'Total owed',
    overpaid: 'Overpaid',
    status: 'Status',
    total: 'Total',
    oldest: 'Oldest due date',
    invoices: 'Open invoices',
    late: 'late',
    invoiceUnit: 'invoices',
    days: 'days',
    detail: 'View details',
    limit: 'Credit limit',
    available: 'Limit left',
    term: 'Term',
    noProfile: 'Not set',
    buckets: {
      current: 'Not yet due',
      d1_30: '1–30 days late',
      d31_60: '31–60 days late',
      d61_90: '61–90 days late',
      d90_plus: 'Over 90 days late',
    } satisfies Record<Bucket, string>,
    states: {
      NO_RECEIVABLE: 'Paid up',
      CREDIT_HOLD: 'New credit on hold',
      OVERDUE: 'Some invoices late',
      CURRENT: 'On time',
    } satisfies Record<AgingState, string>,
    holdNote:
      'New credit is held when an invoice is more than {days} days late; the checker can allow an exception per sale.',
    scope: 'This page is only for accounts with access to the whole company.',
    unknown: 'The data could not be loaded. Reload the page and try again.',
    back: 'Back to receivable aging',
    balance: 'Balance owed',
    openInvoices: 'Unpaid invoices',
    noOpen: 'No unpaid invoices.',
    invoice: 'Invoice',
    invoiceDate: 'Invoice date',
    dueDate: 'Due date',
    original: 'Invoice amount',
    remaining: 'Remaining',
    daysLate: 'Days late',
    history: 'Receivable ledger history',
    historyNote: 'Newest first. Balance is the amount owed after that line.',
    noHistory: 'No receivable entries for this customer yet.',
    when: 'When',
    kind: 'Type',
    change: 'Change',
    after: 'Balance',
    receipt: 'Receipt',
    pay: 'Record a payment',
    entries: {
      INVOICE: 'Credit invoice',
      PAYMENT: 'Payment',
      INVOICE_VOID: 'Invoice voided',
      VOID_REFUND: 'Refund for void',
      DEPOSIT_APPLY: 'Paid from deposit',
      RETURN_CREDIT: 'Return credit',
      RETURN_REFUND: 'Return refund',
    } as Record<string, string>,
  },
} as const;
export type ReceivableText = (typeof receivableText)['id-ID'] | (typeof receivableText)['en-US'];
export const receivableMessages = (locale: Locale): ReceivableText =>
  locale === 'en-US' ? receivableText['en-US'] : receivableText['id-ID'];

export const rupiah = (value: string, locale: Locale) =>
  'Rp ' + formatSalesDecimal(value.replace(/\.00$/u, ''), locale);

const cell = (value: string | number | null) => {
  const s = value === null ? '' : String(value);
  // Quote every cell; neutralise spreadsheet formulas in names typed by users.
  const safe = /^[=+\-@\t\r]/u.test(s) && !/^-?\d/u.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/gu, '""')}"`;
};

/** CSV of the rows shown; amounts stay canonical (dot decimal) so spreadsheets read them. */
export function agingCsv(data: Aging, t: ReceivableText): string {
  const header = [
    t.customer,
    'No',
    ...BUCKETS.map((b) => t.buckets[b]),
    t.overpaid,
    t.outstanding,
    t.invoices,
    t.oldest,
    t.status,
    t.limit,
    t.term,
  ];
  const rows = data.customers.map((c) => [
    c.name,
    c.customer_no,
    ...BUCKETS.map((b) => c.buckets[b]),
    c.credit_balance,
    c.outstanding,
    c.open_invoices,
    c.oldest_due_date,
    t.states[c.state],
    c.credit?.credit_limit ?? null,
    c.credit ? c.credit.payment_term_days : null,
  ]);
  const totals = [
    t.total,
    '',
    ...BUCKETS.map((b) => data.totals[b]),
    data.totals.credit_balance,
    data.totals.outstanding,
    '',
    '',
    '',
    '',
    '',
  ];
  return (
    '﻿' +
    [header, ...rows, totals].map((r) => r.map((v) => cell(v)).join(',')).join('\r\n') +
    '\r\n'
  );
}
