'use client';

import type { Route } from 'next';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { IconName } from '../components/icons';
import { useSession } from '../providers';
import { apiRequest } from './api';
import { useLocale } from './i18n';

// NOTIF-01 / UI-BADGE-01 (Owner 2026-12-10 and 2026-12-28): what needs attention now. The bell and
// the numbers in the side menu read this one list, so they can never disagree. It only reads
// endpoints the account may already read, and counts work only for the people who may do it. It
// stores nothing and decides nothing: every page still asks the server.

type Tone = 'bad' | 'wait';
export interface AttentionEntry {
  key: string;
  icon: IconName;
  count: number;
  text: string;
  /** Where the entry leads, and the side-menu entry that carries its number. */
  href: Route;
  menu: Route;
  /** bad: late or short. wait: work waiting for someone. */
  tone: Tone;
}
export interface AttentionValue {
  count: number;
  /** Overdue customer debt in cents. */
  cents?: bigint;
}
export type AttentionValues = Partial<Record<SourceKey, AttentionValue>>;

type Get = <T>(path: string) => Promise<T>;
interface Reader {
  can: (code: string) => boolean;
  whole: boolean;
  /** False for a transfer end in a branch this account does not work in. */
  mine: (branchId: unknown) => boolean;
  get: Get;
}
type SourceKey =
  | 'approvals'
  | 'low-stock'
  | 'overdue'
  | 'payables'
  | 'deliveries'
  | 'transfers-in'
  | 'transfers-out'
  | 'returns'
  | 'adjustments'
  | 'opname';
interface Source {
  key: SourceKey;
  /** Read every minute; the others about every three minutes and when a page opens. */
  quick?: true;
  icon: IconName;
  href: Route;
  menu?: Route;
  tone: Tone;
  /** whole: the account covers the whole company, which receivable aging requires. */
  may: (can: Reader['can'], whole: boolean) => boolean;
  read: (from: Reader) => Promise<AttentionValue>;
  text: (count: string, value: AttentionValue, rupiah: (c: bigint) => string) => [string, string];
}

const cents = (v: string) => BigInt(v.replace('.', '').replace(/^(-?)0+(?=\d)/u, '$1') || '0');
type Row = Record<string, unknown>;
const rows = (data: unknown): Row[] => {
  const list = Array.isArray(data) ? data : (data as { items?: unknown } | null)?.items;
  if (!Array.isArray(list)) throw new Error('Unexpected list');
  return list as Row[];
};
const byStatus = async (get: Get, path: string, size: string, statuses: string[]) => {
  const found: Row[] = [];
  for (const status of statuses)
    found.push(...rows(await get(`/api/v1/${path}?status=${status}&${size}=100`)));
  return found;
};

const SOURCES: Source[] = [
  {
    key: 'approvals',
    quick: true,
    icon: 'approve',
    href: '/approvals',
    tone: 'wait',
    may: (can) => can('approval.request.read'),
    read: async ({ get }) => ({
      count: rows(
        await get(
          '/api/v1/approval-requests?visibility=ASSIGNED&status=PENDING&status=IN_REVIEW&page_size=100',
        ),
      ).length,
    }),
    text: (n) => [`${n} permintaan menunggu keputusan Anda`, `${n} request(s) await your decision`],
  },
  {
    key: 'low-stock',
    quick: true,
    icon: 'boxes',
    href: '/inventory/minimum',
    tone: 'bad',
    may: (can) => can('inventory.balance.read'),
    read: async ({ get }) => {
      const { total } = await get<{ total: number }>('/api/v1/low-stock');
      if (typeof total !== 'number') throw new Error('Unexpected total');
      return { count: total };
    },
    text: (n) => [`${n} barang di bawah stok minimum`, `${n} item(s) below minimum stock`],
  },
  {
    key: 'overdue',
    quick: true,
    icon: 'clock',
    href: '/finance/receivables',
    tone: 'bad',
    may: (can, whole) => whole && can('finance.receivable.read'),
    read: async ({ get }) => {
      const data = await get<{
        totals: Record<'d1_30' | 'd31_60' | 'd61_90' | 'd90_plus', string>;
        customers?: { overdue_invoices: number }[];
      }>('/api/v1/receivables?only=OUTSTANDING');
      const t = data.totals;
      const late = cents(t.d1_30) + cents(t.d31_60) + cents(t.d61_90) + cents(t.d90_plus);
      const people = (data.customers ?? []).filter((c) => c.overdue_invoices > 0).length;
      return { count: late > 0n ? Math.max(1, people) : 0, cents: late };
    },
    text: (n, v, rupiah) => [
      `${n} pelanggan lewat jatuh tempo, ${rupiah(v.cents ?? 0n)}`,
      `${n} customer(s) overdue, ${rupiah(v.cents ?? 0n)}`,
    ],
  },
  {
    key: 'payables',
    icon: 'cart',
    href: '/purchasing/payables',
    menu: '/purchasing',
    tone: 'bad',
    may: (can) => can('payable.payment.read'),
    read: async ({ get }) => ({
      count: rows(await get('/api/v1/payables')).filter((r) => Number(r.days_overdue) > 0).length,
    }),
    text: (n) => [`${n} faktur supplier lewat jatuh tempo`, `${n} supplier invoice(s) overdue`],
  },
  {
    key: 'deliveries',
    icon: 'truck',
    href: '/delivery',
    tone: 'wait',
    may: (can) =>
      can('delivery.order.read') && (can('delivery.prepare') || can('delivery.dispatch')),
    read: async ({ get, can }) => ({
      count: (
        await byStatus(get, 'delivery-orders', 'limit', [
          ...(can('delivery.prepare') ? ['WAITING'] : []),
          ...(can('delivery.dispatch') ? ['READY'] : []),
        ])
      ).length,
    }),
    text: (n) => [`${n} pengiriman belum berangkat`, `${n} delivery order(s) not sent yet`],
  },
  {
    key: 'transfers-in',
    icon: 'transfer',
    href: '/inventory/transfers',
    tone: 'wait',
    may: (can) => can('transfer.read') && can('transfer.receive'),
    read: async ({ get, mine }) => ({
      count: (
        await byStatus(get, 'stock-transfers', 'page_size', ['IN_TRANSIT', 'PARTIAL_RECEIVED'])
      ).filter((r) => mine(r.destination_branch_id)).length,
    }),
    text: (n) => [`${n} transfer gudang belum diterima`, `${n} warehouse transfer(s) to receive`],
  },
  {
    key: 'transfers-out',
    icon: 'transfer',
    href: '/inventory/transfers',
    tone: 'wait',
    may: (can) => can('transfer.read') && can('transfer.dispatch'),
    read: async ({ get, mine }) => ({
      count: (await byStatus(get, 'stock-transfers', 'page_size', ['APPROVED', 'SHIPPED'])).filter(
        (r) => mine(r.source_branch_id),
      ).length,
    }),
    text: (n) => [`${n} transfer gudang siap dikirim`, `${n} warehouse transfer(s) to send`],
  },
  {
    key: 'returns',
    icon: 'returns',
    href: '/sales/returns',
    tone: 'wait',
    may: (can) =>
      can('return.sales.read') &&
      (can('return.sales.receive') ||
        can('return.sales.settle') ||
        can('return.sales.refund_transfer')),
    read: async ({ get, can }) => {
      const settle = can('return.sales.settle') || can('return.sales.refund_transfer');
      return {
        count: rows(await get('/api/v1/sales-returns')).filter((r) =>
          r.status === 'RECEIVED'
            ? settle
            : (r.status === 'APPROVED' || r.status === 'RECEIVING') && can('return.sales.receive'),
        ).length,
      };
    },
    text: (n) => [`${n} retur belum selesai`, `${n} return(s) not finished`],
  },
  {
    key: 'adjustments',
    icon: 'sliders',
    href: '/inventory/adjustments',
    tone: 'wait',
    may: (can) => can('inventory.adjustment.read') && can('inventory.adjustment.post'),
    read: async ({ get }) => ({
      count: (await byStatus(get, 'stock-adjustments', 'page_size', ['APPROVED'])).length,
    }),
    text: (n) => [
      `${n} penyesuaian stok disetujui, belum dibukukan`,
      `${n} approved adjustment(s) not posted`,
    ],
  },
  {
    key: 'opname',
    icon: 'clipboard',
    href: '/inventory/opname',
    tone: 'wait',
    may: (can) =>
      can('inventory.opname.read') &&
      (can('inventory.opname.count') || can('inventory.opname.post')),
    read: async ({ get, can }) => ({
      count: (
        await byStatus(get, 'stock-opnames', 'page_size', [
          ...(can('inventory.opname.count') ? ['COUNTING'] : []),
          ...(can('inventory.opname.post') ? ['APPROVED'] : []),
        ])
      ).length,
    }),
    text: (n) => [`${n} stok opname belum selesai`, `${n} stock count(s) not finished`],
  },
];

/** At most two digits: a full first page (100 rows) also reads as "99+". */
export const badgeText = (count: number) => (count > 99 ? '99+' : String(count));

export function attentionEntries(
  values: AttentionValues,
  en: boolean,
  rupiah: (cents: bigint) => string,
): AttentionEntry[] {
  return SOURCES.flatMap((source) => {
    const value = values[source.key];
    if (!value?.count) return [];
    return [
      {
        key: source.key,
        icon: source.icon,
        count: value.count,
        text: source.text(badgeText(value.count), value, rupiah)[en ? 1 : 0],
        href: source.href,
        menu: source.menu ?? source.href,
        tone: source.tone,
      },
    ];
  });
}

export interface MenuBadge {
  count: number;
  text: string;
  tone: Tone;
}
/** One number per side-menu entry; red wins when something in it is late or short. */
export function menuBadges(entries: AttentionEntry[]): Map<string, MenuBadge> {
  const out = new Map<string, MenuBadge>();
  for (const entry of entries) {
    const before = out.get(entry.menu);
    out.set(entry.menu, {
      count: (before?.count ?? 0) + entry.count,
      text: before ? `${before.text}. ${entry.text}` : entry.text,
      tone: before?.tone === 'bad' ? 'bad' : entry.tone,
    });
  }
  return out;
}

// Every page mounts its own header, so the last numbers live outside React: the badges do not
// blink away on each navigation. They belong to one session and place; any other starts empty.
const FIRST_MS = 1_500;
const EVERY_MS = 60_000;
const SLOW_EVERY_MS = 170_000;
const SLOW_ON_OPEN_MS = 30_000;
const EMPTY: AttentionValues = {};
let owner = '';
let values: AttentionValues = EMPTY;
let slowAt = 0;
let loading = false;
const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
};
function claim(next: string) {
  if (owner === next) return;
  owner = next;
  values = EMPTY;
  slowAt = 0;
  loading = false;
  for (const notify of listeners) notify();
}
/** Tests only: forget every number. */
export const resetAttention = () => claim('');

async function load(key: string, reader: Reader, slowAfter: number) {
  if (loading || owner !== key) return;
  loading = true;
  const one = async (source: Source) => {
    try {
      const value = await source.read(reader);
      if (owner !== key) return;
      values = { ...values, [source.key]: value };
      for (const notify of listeners) notify();
    } catch {
      // A failed read keeps the last good number.
    }
  };
  try {
    const allowed = SOURCES.filter((source) => source.may(reader.can, reader.whole));
    await Promise.all(allowed.filter((source) => source.quick).map(one));
    if (Date.now() - slowAt >= slowAfter) {
      slowAt = Date.now();
      // One after another: these never crowd out the page's own requests.
      for (const source of allowed.filter((s) => !s.quick)) {
        if (owner !== key) return;
        await one(source);
      }
    }
  } finally {
    if (owner === key) loading = false;
  }
}

export function useAttention(): { available: boolean; entries: AttentionEntry[] } {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
  const context = profile?.session?.context;
  const companyId = context?.company_id;
  const branchId = context?.branch_id ?? null;
  const permissions = profile?.permissions;
  const codes = (permissions ?? []).join(' ');
  const scopes = profile?.effective_scopes ?? [];
  const wholeCompany =
    scopes.some(
      (s) => s.scope_type === 'COMPANY' && s.effect === 'ALLOW' && s.scope_id === companyId,
    ) && !scopes.some((s) => s.effect === 'DENY');
  const key =
    accessToken && companyId
      ? [companyId, branchId, profile?.user?.id, profile?.session?.id, codes].join('|')
      : '';
  const available = useMemo(() => {
    const held = new Set(codes.split(' '));
    return SOURCES.some((source) => source.may((code) => held.has(code), wholeCompany));
  }, [codes, wholeCompany]);

  // Loaded shortly after the page settles, then every minute and when the tab is shown again.
  useEffect(() => {
    claim(key);
    if (!key || !available || !accessToken || !companyId) return;
    const held = new Set(codes.split(' '));
    const reader: Reader = {
      can: (code) => held.has(code),
      whole: wholeCompany,
      mine: (branch) => wholeCompany || !branchId || branch === branchId,
      get: async <T>(path: string) => (await apiRequest<T>(path, { accessToken, companyId })).data,
    };
    const run = (slowAfter: number) => void load(key, reader, slowAfter);
    const first = window.setTimeout(() => run(SLOW_ON_OPEN_MS), FIRST_MS);
    const every = window.setInterval(() => run(SLOW_EVERY_MS), EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') run(SLOW_ON_OPEN_MS);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [key, available, accessToken, companyId, branchId, codes, wholeCompany]);

  const current = useSyncExternalStore(
    subscribe,
    () => (owner === key ? values : EMPTY),
    () => EMPTY,
  );
  const entries = useMemo(
    () =>
      attentionEntries(
        current,
        locale === 'en-US',
        (c) =>
          'Rp' +
          new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Number(c / 100n)),
      ),
    [current, locale],
  );
  return { available, entries };
}
