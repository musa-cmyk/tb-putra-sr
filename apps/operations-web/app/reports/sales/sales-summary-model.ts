import type { Locale } from '../../lib/i18n';
import { formatSalesDecimal } from '../../sales/orders/sales-decimal';

// RPT-SALES-01: shape of GET /api/v1/reports/sales-summary (read only). Amounts are canonical
// decimal strings computed by the server; the page never recalculates them.

export type BranchRef = { id: string; code: string; name: string };
export type SalesSummary = {
  data_as_of: string;
  metric_version: string;
  period: { from: string; to: string; days: number; timezone: string };
  scope: { all_allowed: boolean; branches: BranchRef[] };
  totals: {
    invoices: number;
    booked_sales: string;
    cash_sales: string;
    credit_sales: string;
    discount_total: string;
    average_sale: string;
    voided_invoices: number;
    voided_amount: string;
    voids_posted: number;
    void_refunds: string;
    collected: string | null;
  };
  days: {
    date: string;
    invoices: number;
    booked_sales: string;
    voided_amount: string;
    collected: string | null;
  }[];
  payments_by_method:
    { code: string; name: string; method_type: string; receipts: number; amount: string }[] | null;
  branches: {
    branch_id: string;
    code: string;
    name: string;
    invoices: number;
    booked_sales: string;
  }[];
  top_products: {
    sku_id: string;
    sku: string;
    name: string;
    unit: string;
    qty_base: string;
    amount: string;
    orders: number;
  }[];
  cogs: { available: boolean; reason: string };
};

export type Preset = 'TODAY' | 'YESTERDAY' | 'LAST7' | 'THIS_MONTH' | 'CUSTOM';

/** Jakarta calendar date (YYYY-MM-DD) of an instant. */
export function jakartaDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}
const shift = (day: string, days: number) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
/** Period for a preset, in Jakarta days; the server validates again (max 31 days). */
export function presetRange(preset: Exclude<Preset, 'CUSTOM'>, now: Date) {
  const today = jakartaDay(now);
  switch (preset) {
    case 'TODAY':
      return { from: today, to: today };
    case 'YESTERDAY':
      return { from: shift(today, -1), to: shift(today, -1) };
    case 'LAST7':
      return { from: shift(today, -6), to: today };
    case 'THIS_MONTH':
      return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

export const salesText = {
  'id-ID': {
    title: 'Laporan penjualan',
    intro:
      'Ringkasan penjualan yang sudah diposting. Penjualan yang dibatalkan tidak dihitung dan ditampilkan terpisah. Angka dihitung ulang setiap kali dimuat.',
    period: 'Periode',
    filterForm: 'Saring laporan',
    presets: {
      TODAY: 'Hari ini',
      YESTERDAY: 'Kemarin',
      LAST7: '7 hari terakhir',
      THIS_MONTH: 'Bulan ini',
      CUSTOM: 'Pilih tanggal',
    } satisfies Record<Preset, string>,
    from: 'Dari tanggal',
    to: 'Sampai tanggal',
    branch: 'Cabang',
    allBranches: 'Semua cabang yang boleh Anda lihat',
    show: 'Tampilkan',
    loading: 'Memuat laporan…',
    asOf: 'Data per',
    basis:
      'Penjualan dihitung menurut tanggal faktur diposting, uang masuk menurut tanggal bukti bayar diposting.',
    sales: 'Penjualan',
    invoices: 'Jumlah faktur',
    average: 'Rata-rata per faktur',
    cash: 'Dibayar langsung',
    credit: 'Kredit / tempo',
    discount: 'Potongan harga',
    collected: 'Uang masuk',
    voided: 'Dibatalkan',
    voidNote: '{n} faktur, tidak termasuk penjualan',
    refunds: 'Uang dikembalikan karena batal',
    perDay: 'Per hari',
    date: 'Tanggal',
    perMethod: 'Uang masuk per cara bayar',
    method: 'Cara bayar',
    receipts: 'Bukti bayar',
    amount: 'Jumlah',
    perBranch: 'Per cabang',
    top: 'Barang paling laku',
    product: 'Barang',
    qty: 'Terjual',
    orders: 'Transaksi',
    none: 'Tidak ada penjualan pada periode ini.',
    noPayments: 'Akun Anda tidak boleh melihat uang masuk.',
    cogs: 'Modal (HPP) dan laba kotor belum ditampilkan: metode HPP dan rumus laba masih menunggu keputusan Pemilik.',
    csv: 'Unduh CSV',
    total: 'Total',
    unknown: 'Laporan belum bisa dimuat. Muat ulang halaman lalu coba lagi.',
  },
  'en-US': {
    title: 'Sales report',
    intro:
      'Summary of posted sales. Voided sales are not counted and are shown separately. Figures are recalculated on every load.',
    period: 'Period',
    filterForm: 'Filter the report',
    presets: {
      TODAY: 'Today',
      YESTERDAY: 'Yesterday',
      LAST7: 'Last 7 days',
      THIS_MONTH: 'This month',
      CUSTOM: 'Choose dates',
    } satisfies Record<Preset, string>,
    from: 'From',
    to: 'To',
    branch: 'Branch',
    allBranches: 'All branches you may see',
    show: 'Show',
    loading: 'Loading report…',
    asOf: 'Data as of',
    basis: 'Sales use the invoice posting date; money received uses the receipt posting date.',
    sales: 'Sales',
    invoices: 'Invoices',
    average: 'Average per invoice',
    cash: 'Paid at once',
    credit: 'Credit / term',
    discount: 'Discounts',
    collected: 'Money received',
    voided: 'Voided',
    voidNote: '{n} invoices, not counted as sales',
    refunds: 'Refunded for voids',
    perDay: 'Per day',
    date: 'Date',
    perMethod: 'Money received by payment method',
    method: 'Method',
    receipts: 'Receipts',
    amount: 'Amount',
    perBranch: 'Per branch',
    top: 'Best-selling items',
    product: 'Item',
    qty: 'Sold',
    orders: 'Sales',
    none: 'No sales in this period.',
    noPayments: 'Your account may not see money received.',
    cogs: 'Cost of goods and gross profit are not shown yet: the costing method and profit formula await the owner’s decision.',
    csv: 'Download CSV',
    total: 'Total',
    unknown: 'The report could not be loaded. Reload the page and try again.',
  },
} as const;
export type SalesText = (typeof salesText)['id-ID'] | (typeof salesText)['en-US'];
export const salesMessages = (locale: Locale): SalesText =>
  locale === 'en-US' ? salesText['en-US'] : salesText['id-ID'];

export const rupiah = (value: string, locale: Locale) =>
  'Rp ' + formatSalesDecimal(value.replace(/\.00$/u, ''), locale);
export const quantity = (value: string, locale: Locale) =>
  formatSalesDecimal(value.replace(/(\.\d*?)0+$/u, '$1').replace(/\.$/u, ''), locale);

const cell = (value: string | number | null) => {
  const s = value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/u.test(s) && !/^-?\d/u.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/gu, '""')}"`;
};
const rows = (r: (string | number | null)[][]) => r.map((x) => x.map(cell).join(','));

/** CSV with metadata (BR-12.08: filter, generated time, scope, metric version). */
export function salesCsv(data: SalesSummary, t: SalesText, user: string): string {
  const lines = [
    ...rows([
      [t.title],
      [t.period, `${data.period.from} – ${data.period.to}`],
      [t.branch, data.scope.branches.map((b) => b.name).join('; ')],
      [t.asOf, data.data_as_of],
      ['User', user],
      ['Metric', data.metric_version],
      [],
      [t.sales, data.totals.booked_sales],
      [t.invoices, data.totals.invoices],
      [t.cash, data.totals.cash_sales],
      [t.credit, data.totals.credit_sales],
      [t.discount, data.totals.discount_total],
      [t.collected, data.totals.collected],
      [t.voided, data.totals.voided_amount],
      [],
      [t.date, t.invoices, t.sales, t.voided, t.collected],
      ...data.days.map((d) => [d.date, d.invoices, d.booked_sales, d.voided_amount, d.collected]),
      [],
      [t.product, 'SKU', t.qty, t.amount],
      ...data.top_products.map((p) => [p.name, p.sku, `${p.qty_base} ${p.unit}`, p.amount]),
    ]),
  ];
  return '﻿' + lines.join('\r\n') + '\r\n';
}
