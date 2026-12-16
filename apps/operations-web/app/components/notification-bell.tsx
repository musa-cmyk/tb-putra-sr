'use client';
import type { Route } from 'next';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { Icon, type IconName } from './icons';

// NOTIF-01 (Owner 2026-12-10): a bell in the top bar with what needs attention now: approvals
// waiting for this person, items below minimum stock, and overdue customer debt. It only reads
// endpoints the account may already read (each behind its permission), refreshes every minute and
// when the tab regains focus, and stores nothing. No push, WhatsApp or e-mail.
type Approval = { id: string };
type LowStock = { total: number };
type Receivables = {
  totals: Record<'outstanding' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90_plus', string>;
};

export interface BellEntry {
  key: string;
  icon: IconName;
  count: number;
  text: string;
  href: Route;
}

const cents = (v: string) => BigInt(v.replace('.', '').replace(/^(-?)0+(?=\d)/u, '$1') || '0');

export function bellEntries(
  data: { approvals?: Approval[]; lowStock?: LowStock; receivables?: Receivables },
  en: boolean,
  rupiah: (cents: bigint) => string,
): BellEntry[] {
  const out: BellEntry[] = [];
  const waiting = data.approvals?.length ?? 0;
  if (waiting)
    out.push({
      key: 'approvals',
      icon: 'approve',
      count: waiting,
      text: en
        ? `${waiting}${waiting >= 100 ? '+' : ''} request(s) waiting for your decision`
        : `${waiting}${waiting >= 100 ? '+' : ''} permintaan menunggu keputusan Anda`,
      href: '/approvals',
    });
  const low = data.lowStock?.total ?? 0;
  if (low)
    out.push({
      key: 'low-stock',
      icon: 'boxes',
      count: low,
      text: en ? `${low} item(s) below minimum stock` : `${low} barang di bawah stok minimum`,
      href: '/inventory',
    });
  if (data.receivables) {
    const t = data.receivables.totals;
    const overdue = cents(t.d1_30) + cents(t.d31_60) + cents(t.d61_90) + cents(t.d90_plus);
    if (overdue > 0n)
      out.push({
        key: 'overdue',
        icon: 'clock',
        count: 1,
        text: en
          ? `Overdue customer debt ${rupiah(overdue)}`
          : `Piutang lewat jatuh tempo ${rupiah(overdue)}`,
        href: '/finance/receivables',
      });
  }
  return out;
}

export function NotificationBell() {
  const { profile, accessToken } = useSession();
  const { locale } = useLocale();
  const en = locale === 'en-US';
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const permissions = profile?.permissions ?? [];
  const can = (code: string) => permissions.includes(code);
  const [data, setData] = useState<{
    approvals?: Approval[];
    lowStock?: LowStock;
    receivables?: Receivables;
  }>({});
  const companyId = profile?.session.context.company_id;
  const mayApprovals = can('approval.request.read'),
    mayStock = can('inventory.balance.read'),
    mayDebt = can('finance.receivable.read');
  // Loaded shortly after the page settles (it never competes with the page's own requests),
  // then every minute and when the tab is shown again. A failed read keeps the last good value.
  useEffect(() => {
    if (!accessToken || !companyId || (!mayApprovals && !mayStock && !mayDebt)) return;
    let alive = true;
    const context = { accessToken, companyId };
    const read = async <T,>(may: boolean, path: string): Promise<T | undefined> => {
      if (!may) return undefined;
      try {
        return (await apiRequest<T>(path, context)).data;
      } catch {
        return undefined;
      }
    };
    const load = async () => {
      const [approvals, lowStock, receivables] = await Promise.all([
        read<Approval[]>(
          mayApprovals,
          '/api/v1/approval-requests?visibility=ASSIGNED&status=PENDING&status=IN_REVIEW&page_size=100',
        ),
        read<LowStock>(mayStock, '/api/v1/low-stock'),
        read<Receivables>(mayDebt, '/api/v1/receivables?only=OUTSTANDING'),
      ]);
      if (!alive) return;
      setData((previous) => ({
        ...(Array.isArray(approvals)
          ? { approvals }
          : previous.approvals
            ? { approvals: previous.approvals }
            : {}),
        ...(lowStock && typeof lowStock.total === 'number'
          ? { lowStock }
          : previous.lowStock
            ? { lowStock: previous.lowStock }
            : {}),
        ...(receivables?.totals
          ? { receivables }
          : previous.receivables
            ? { receivables: previous.receivables }
            : {}),
      }));
    };
    const first = window.setTimeout(() => void load(), 1_500);
    const every = window.setInterval(() => void load(), 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.clearInterval(every);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accessToken, companyId, mayApprovals, mayStock, mayDebt]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  if (!mayApprovals && !mayStock && !mayDebt) return null;
  const rupiah = (c: bigint) =>
    'Rp' + new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Number(c / 100n));
  const entries = bellEntries(data, en, rupiah);
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const badge = total > 99 ? '99+' : String(total);
  const label = en
    ? total
      ? `Notifications, ${badge} new`
      : 'Notifications, nothing new'
    : total
      ? `Notifikasi, ${badge} baru`
      : 'Notifikasi, tidak ada yang baru';

  return (
    <div className="bell">
      <button
        ref={button}
        type="button"
        className="bell-button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="bell" size={20} />
        {total ? (
          <span className="bell-badge" aria-hidden="true">
            {badge}
          </span>
        ) : null}
      </button>
      {open ? (
        <div ref={panel} id={id} className="bell-panel" role="region" aria-label={label}>
          <p className="bell-title">{en ? 'Needs attention' : 'Perlu perhatian'}</p>
          {entries.length ? (
            <ul>
              {entries.map((entry) => (
                <li key={entry.key}>
                  <Link href={entry.href} onClick={() => setOpen(false)}>
                    <Icon name={entry.icon} size={18} />
                    <span>{entry.text}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="bell-empty">
              {en
                ? 'Nothing needs your attention right now.'
                : 'Belum ada yang perlu ditindaklanjuti.'}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
