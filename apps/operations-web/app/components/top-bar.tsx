'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { areaOf } from './areas';
import { Icon, type IconName } from './icons';
import { LanguageSwitch } from '../lib/i18n';
import { ThemeSwitch } from '../lib/theme';

// UI-TOP-01: a quick menu along the top of every page (the work a store opens all day) and the
// store's day, date and time. Links show only with their permission, the server checks again.
interface QuickLink {
  href: Route;
  icon: IconName;
  label: [string, string];
  permissions: string[];
}

const quickLinks: QuickLink[] = [
  {
    href: '/pos',
    icon: 'cashier',
    label: ['Kasir', 'Cashier'],
    permissions: ['sales.order.create'],
  },
  {
    href: '/sales/orders',
    icon: 'orders',
    label: ['Penjualan', 'Sales'],
    permissions: ['sales.order.read'],
  },
  {
    href: '/reports/sales',
    icon: 'chart',
    label: ['Laporan', 'Reports'],
    permissions: ['report.read', 'sales.order.read'],
  },
  {
    href: '/delivery',
    icon: 'truck',
    label: ['Pengiriman', 'Deliveries'],
    permissions: ['delivery.order.read'],
  },
  {
    href: '/sales/returns',
    icon: 'returns',
    label: ['Retur', 'Returns'],
    permissions: ['return.sales.read'],
  },
];

/** The store works on Western Indonesia time, whatever clock the device is set to. */
export const STORE_TIME_ZONE = 'Asia/Jakarta';

export function storeClock(now: Date, en: boolean) {
  const locale = en ? 'en-GB' : 'id-ID';
  const day = new Intl.DateTimeFormat(locale, {
    timeZone: STORE_TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone: STORE_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(now)
    .replace('.', ':');
  return { day, time: `${time} WIB`, iso: now.toISOString() };
}

function StoreClock({ en }: { en: boolean }) {
  // Rendered after mount only, so the server HTML and the first client render always agree.
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!now) return <span className="topbar-clock" aria-hidden="true" />;
  const clock = storeClock(now, en);
  return (
    <time className="topbar-clock" dateTime={clock.iso}>
      <span className="topbar-day">{clock.day}</span>
      <strong className="topbar-time">{clock.time}</strong>
    </time>
  );
}

export function TopBar({
  permissions,
  en,
  bell,
}: {
  permissions: readonly string[];
  en: boolean;
  /** NOTIF-01: the notification bell, rendered by the page header (it reads the session). */
  bell?: ReactNode;
}) {
  const pathname = usePathname();
  const visible = quickLinks.filter((item) =>
    item.permissions.every((permission) => permissions.includes(permission)),
  );
  return (
    // A labelled region, so the clock (outside the quick-menu nav) still sits in a landmark.
    <section className="app-topbar" aria-label={en ? 'Top bar' : 'Bilah atas'}>
      {visible.length ? (
        <nav aria-label={en ? 'Quick menu' : 'Menu cepat'} className="topbar-links">
          {visible.map((item) => {
            const label = item.label[en ? 1 : 0];
            return (
              <Link
                key={item.href}
                href={item.href}
                className="topbar-link"
                data-area={areaOf(item.href)}
                aria-label={(en ? 'Quick: ' : 'Cepat: ') + label}
                aria-current={pathname === item.href ? 'page' : undefined}
              >
                <Icon name={item.icon} size={18} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
      ) : (
        <span />
      )}
      <div className="topbar-end">
        <StoreClock en={en} />
        {bell}
        {/* UI-TOP-02: language and theme sit beside the clock, as icons with their own select. */}
        <LanguageSwitch compact />
        <ThemeSwitch compact />
      </div>
    </section>
  );
}
