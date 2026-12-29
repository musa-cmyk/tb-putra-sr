'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from './lib/api';
import { useLocale } from './lib/i18n';
import { useSession } from './providers';
import { areaOf } from './components/areas';
import { Icon, type IconName } from './components/icons';
import { LineChart, fillDays } from './components/line-chart';
import type { Tone } from '@tbpsr/ui';

// DASH-01: a short "today" overview on the home page. Every card is read only, shown only when
// the account holds the permission behind it (the server enforces it again) and links to the full
// page. A card whose data cannot be read is left out quietly; the full page explains why.
type SalesSummary = { totals: { invoices: number; net_sales: string; returns_settled: number } };
type SalesTrend = { days: { date: string; booked_sales: string; returns_value: string }[] };

const TREND_DAYS = 14;
/** Today's calendar day in the store's time zone, YYYY-MM-DD. */
export function storeToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(now);
}
export function trendRange(now = new Date()) {
  const to = storeToday(now);
  const from = new Date(Date.parse(to + 'T00:00:00Z') - (TREND_DAYS - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { from, to };
}
type CashSession = { status: string; expected_amount_cache: string };
type Receivables = {
  totals: Record<'outstanding' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus', string>;
};
type LowStock = {
  total: number;
  items: {
    sku_id: string;
    product_name: string;
    on_hand: string;
    min_stock: string;
    base_unit_code: string;
  }[];
};
type Approval = { id: string };

const text = {
  'id-ID': {
    heading: 'Ringkasan hari ini',
    sales: 'Penjualan bersih hari ini',
    invoices: (n: number) => `${n} faktur`,
    returns: (n: number) => `${n} retur selesai`,
    cash: 'Uang di laci kas yang buka',
    drawers: (n: number) => (n ? `${n} laci kas buka` : 'Tidak ada laci kas yang buka'),
    receivable: 'Piutang pelanggan',
    overdue: (v: string) => `Lewat jatuh tempo ${v}`,
    lowStock: 'Stok menipis',
    lowStockCount: (n: number) => (n ? `${n} barang di bawah stok minimum` : 'Semua stok aman'),
    approvals: 'Menunggu persetujuan Anda',
    approvalCount: (n: number, more: boolean) =>
      n ? `${n}${more ? '+' : ''} permintaan` : 'Tidak ada yang menunggu',
    open: 'Lihat',
    trend: 'Penjualan bersih 14 hari terakhir',
    up: (v: string) => `Naik ${v} dari kemarin`,
    down: (v: string) => `Turun ${v} dari kemarin`,
  },
  'en-US': {
    heading: "Today's overview",
    sales: 'Net sales today',
    invoices: (n: number) => `${n} invoices`,
    returns: (n: number) => `${n} returns settled`,
    cash: 'Cash in open drawers',
    drawers: (n: number) => (n ? `${n} drawers open` : 'No drawer is open'),
    receivable: 'Customer receivables',
    overdue: (v: string) => `Overdue ${v}`,
    lowStock: 'Low stock',
    lowStockCount: (n: number) => (n ? `${n} items below minimum stock` : 'All stock is fine'),
    approvals: 'Waiting for your approval',
    approvalCount: (n: number, more: boolean) =>
      n ? `${n}${more ? '+' : ''} requests` : 'Nothing waiting',
    open: 'Open',
    trend: 'Net sales, last 14 days',
    up: (v: string) => `Up ${v} from yesterday`,
    down: (v: string) => `Down ${v} from yesterday`,
  },
} as const;

const cents = (v: string) => {
  const negative = v.startsWith('-');
  const [whole, fraction = ''] = v.replace('-', '').split('.');
  const c = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -c : c;
};

export function OwnerDashboard() {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const rupiah = (v: string | bigint) =>
    'Rp ' +
    new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
      typeof v === 'bigint' ? Number(v / 100n) : Number(v),
    );
  const permissions = profile?.permissions ?? [];
  const can = (...codes: string[]) => codes.every((c) => permissions.includes(c));
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
  };
  const scope = [profile?.user.id, profile?.session.context];
  const read =
    <T,>(path: string) =>
    async () =>
      (await apiRequest<T>(path, context)).data;
  const options = { retry: false, staleTime: 30_000 } as const;

  const sales = useQuery({
    queryKey: ['dashboard-sales', ...scope],
    enabled: can('report.read', 'sales.order.read'),
    queryFn: read<SalesSummary>('/api/v1/reports/sales-summary'),
    ...options,
  });
  const cash = useQuery({
    queryKey: ['dashboard-cash', ...scope],
    enabled: can('cash.session.read'),
    queryFn: read<CashSession[]>('/api/v1/cash-sessions?status=OPEN&page_size=100'),
    ...options,
  });
  const receivables = useQuery({
    queryKey: ['dashboard-receivables', ...scope],
    enabled: can('finance.receivable.read'),
    queryFn: read<Receivables>('/api/v1/receivables?only=OUTSTANDING'),
    ...options,
  });
  const lowStock = useQuery({
    queryKey: ['dashboard-low-stock', ...scope],
    enabled: can('inventory.balance.read'),
    queryFn: read<LowStock>('/api/v1/low-stock'),
    ...options,
  });
  const approvals = useQuery({
    queryKey: ['dashboard-approvals', ...scope],
    enabled: can('approval.request.read'),
    queryFn: read<Approval[]>(
      '/api/v1/approval-requests?visibility=ASSIGNED&status=PENDING&status=IN_REVIEW&page_size=100',
    ),
    ...options,
  });

  const range = trendRange();
  const trend = useQuery({
    queryKey: ['dashboard-sales-trend', range.from, range.to, ...scope],
    enabled: can('report.read', 'sales.order.read'),
    queryFn: read<SalesTrend>(`/api/v1/reports/sales-summary?from=${range.from}&to=${range.to}`),
    ...options,
  });
  const trendPoints = Array.isArray(trend.data?.days)
    ? fillDays(
        range.from,
        range.to,
        new Map(
          trend.data.days.map((d) => [d.date, Number(d.booked_sales) - Number(d.returns_value)]),
        ),
      )
    : [];

  // Today against yesterday, from the same 14 days the chart draws.
  const yesterday = trendPoints.at(-2)?.value;
  const difference =
    sales.data && yesterday !== undefined
      ? Number(sales.data.totals.net_sales) - yesterday
      : undefined;
  const cards: {
    key: string;
    title: string;
    value: string;
    note: string;
    href: Route;
    icon: IconName;
    /** Colours the note when it needs attention. */
    tone?: Tone | undefined;
    change?: number | undefined;
  }[] = [];
  if (sales.data)
    cards.push({
      key: 'sales',
      title: t.sales,
      value: rupiah(sales.data.totals.net_sales),
      note: `${t.invoices(sales.data.totals.invoices)} · ${t.returns(sales.data.totals.returns_settled)}`,
      href: '/reports/sales',
      icon: 'chart',
      change: difference || undefined,
    });
  if (cash.data) {
    const open = cash.data.filter((s) => s.status === 'OPEN');
    cards.push({
      key: 'cash',
      title: t.cash,
      value: rupiah(open.reduce((sum, s) => sum + cents(s.expected_amount_cache), 0n)),
      note: t.drawers(open.length),
      href: '/cash/sessions',
      icon: 'cash',
    });
  }
  if (receivables.data) {
    const tt = receivables.data.totals;
    const overdue = cents(tt.d1_30) + cents(tt.d31_60) + cents(tt.d61_90) + cents(tt.d90_plus);
    cards.push({
      key: 'receivables',
      title: t.receivable,
      value: rupiah(tt.outstanding),
      note: t.overdue(rupiah(overdue)),
      href: '/finance/receivables',
      icon: 'clock',
      tone: overdue > 0n ? 'bad' : undefined,
    });
  }
  if (lowStock.data)
    cards.push({
      key: 'low-stock',
      title: t.lowStock,
      value: String(lowStock.data.total),
      note: t.lowStockCount(lowStock.data.total),
      href: '/inventory/minimum',
      icon: 'boxes',
      tone: lowStock.data.total ? 'bad' : 'good',
    });
  if (approvals.data)
    cards.push({
      key: 'approvals',
      title: t.approvals,
      value: String(approvals.data.length),
      note: t.approvalCount(approvals.data.length, approvals.data.length >= 100),
      href: '/approvals',
      icon: 'approve',
      tone: approvals.data.length ? 'wait' : 'good',
    });
  if (!cards.length && !trendPoints.length) return null;

  return (
    <section aria-labelledby="dashboard-heading" className="stack">
      <h2 id="dashboard-heading" className="section-title">
        {t.heading}
      </h2>
      <ul className="stat-grid">
        {cards.map((card) => (
          <li key={card.key}>
            <Link
              className="stat-card"
              data-area={card.key === 'sales' ? 'sales' : areaOf(card.href)}
              href={card.href}
              aria-label={`${card.title}: ${card.value}`}
            >
              <span className="stat-title">
                <span className="stat-icon">
                  <Icon name={card.icon} size={18} />
                </span>
                {card.title}
              </span>
              <strong>{card.value}</strong>
              {card.change ? (
                <span className="change" data-change={card.change > 0 ? 'up' : 'down'}>
                  {(card.change > 0 ? t.up : t.down)(rupiah(String(Math.abs(card.change))))}
                </span>
              ) : null}
              <span className="stat-note" data-tone={card.tone}>
                {card.note}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {trendPoints.length ? (
        <section aria-labelledby="dashboard-trend-heading" className="chart-panel">
          <h3 id="dashboard-trend-heading">{t.trend}</h3>
          <LineChart points={trendPoints} label={t.trend} locale={locale} />
        </section>
      ) : null}
      {lowStock.data?.items.length ? (
        <details>
          <summary>{t.lowStock}</summary>
          <ul>
            {lowStock.data.items.map((item) => (
              <li key={item.sku_id}>
                {item.product_name}: {item.on_hand} / {item.min_stock} {item.base_unit_code}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
