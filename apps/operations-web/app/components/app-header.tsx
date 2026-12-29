'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { badgeText, menuBadges, useAttention } from '../lib/attention';
import { useLocale } from '../lib/i18n';
import { usePlaceNames } from '../lib/place-names';
import { areaOf } from './areas';
import { Icon, type IconName } from './icons';
import { MakerCredit } from './maker-credit';
import { TopBar } from './top-bar';
import { NotificationBell } from './notification-bell';
import { useSession } from '../providers';
import { menuHelp } from '../menu-help';
import { useCustomerMessages } from '../master/customers/customer-i18n';
import { organizationMessages } from '../admin/organization/organization-i18n';

interface NavItem {
  href: Route;
  label: string;
  icon: IconName;
  visible: boolean;
}
interface NavGroup {
  label: string;
  items: NavItem[];
}

const purchasingPermissions = [
  'purchase.order.read',
  'purchase.receipt.read',
  'master.supplier.read',
  'payable.invoice.read',
  'payable.payment.read',
  'purchase.return.read',
  'master.sku_receipt_policy.read',
];
const organizationPermissions = ['admin.branch.read', 'admin.warehouse.read', 'admin.counter.read'];

/** The longest nav href that prefixes the current path is the active page. */
export function activeNavHref(pathname: string | null, hrefs: string[]): string | null {
  if (!pathname) return null;
  let best: string | null = null;
  for (const href of hrefs) {
    const matches =
      href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
    if (matches && (!best || href.length > best.length)) best = href;
  }
  return best;
}

// UI-NAV-01: every page renders its own AppHeader, so the side menu is mounted anew on each
// navigation and its scroll position used to jump back to the top. The position is kept for the
// browser tab in sessionStorage and restored before paint; the open page's entry is then brought
// into view only if it would otherwise be hidden.
export const SIDEBAR_SCROLL_KEY = 'tbpsr-sidebar-scroll-v1';
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function readSavedScroll() {
  try {
    return Number(window.sessionStorage.getItem(SIDEBAR_SCROLL_KEY) ?? 0) || 0;
  } catch {
    return 0;
  }
}

export function useSidebarScroll() {
  const ref = useRef<HTMLElement | null>(null);
  useIsomorphicLayoutEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    nav.scrollTop = readSavedScroll();
    const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
    if (current) {
      const top = current.offsetTop - nav.offsetTop;
      if (top < nav.scrollTop || top + current.offsetHeight > nav.scrollTop + nav.clientHeight)
        nav.scrollTop = Math.max(0, top - nav.clientHeight / 3);
    }
    const remember = () => {
      try {
        window.sessionStorage.setItem(SIDEBAR_SCROLL_KEY, String(Math.round(nav.scrollTop)));
      } catch {
        // Storage can be unavailable (private mode); the menu still works, it just starts at the top.
      }
    };
    nav.addEventListener('scroll', remember, { passive: true });
    return () => {
      remember();
      nav.removeEventListener('scroll', remember);
    };
  }, []);
  return ref;
}

/** UI-BADGE-01: names the branch (and counter) in use, not just "selected branch". */
function PlaceInUse({ branchId, counterId }: { branchId: string; counterId?: string | null }) {
  const { t } = useLocale();
  const places = usePlaceNames(true, { people: false });
  const branch = places.branch(branchId) ?? t('selectedBranch');
  const counter = places.counter(counterId);
  return <span>{counter ? `${branch}, ${counter}` : branch}</span>;
}

export function AppHeader() {
  const sidebarNav = useSidebarScroll();
  const { profile, logout } = useSession();
  const { t, locale } = useLocale();
  const customerMessages = useCustomerMessages();
  const pathname = usePathname();
  const attention = useAttention();
  const badges = menuBadges(attention.entries);
  const [open, setOpen] = useState(false);
  const context = profile?.session.context;
  const permissions = profile?.permissions ?? [];
  const has = (permission: string) => permissions.includes(permission);
  const en = locale === 'en-US';
  // CRD-01c: receivable aging is company-wide; the API refuses branch-limited or DENY scopes.
  const scopes = profile?.effective_scopes ?? [];
  const wholeCompany =
    scopes.some(
      (s) =>
        s.scope_type === 'COMPANY' && s.effect === 'ALLOW' && s.scope_id === context?.company_id,
    ) && !scopes.some((s) => s.effect === 'DENY');

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  const groups: NavGroup[] = [
    {
      label: en ? 'Sales' : 'Penjualan',
      items: [
        {
          href: '/pos',
          icon: 'cashier',
          label: en ? 'Cashier' : 'Kasir',
          visible: has('sales.order.create'),
        },
        {
          href: '/sales/orders',
          icon: 'orders',
          label: t('salesOrders'),
          visible: has('sales.order.read'),
        },
        {
          href: '/sales/manual-pricing',
          icon: 'tag',
          label: en ? 'Draft prices' : 'Harga konsep',
          visible: has('sales.price.override'),
        },
        {
          href: '/delivery',
          icon: 'truck',
          label: en ? 'Deliveries' : 'Pengiriman',
          visible: has('delivery.order.read'),
        },
        {
          href: '/sales/returns',
          icon: 'returns',
          label: en ? 'Returns' : 'Retur',
          visible: has('return.sales.read'),
        },
      ],
    },
    {
      label: en ? 'Cash & payments' : 'Kas & pembayaran',
      items: [
        {
          href: '/cash/sessions',
          icon: 'cash',
          label: en ? 'Cash' : 'Kas',
          visible: has('cash.session.read'),
        },
        {
          href: '/payments/receipts',
          icon: 'payment',
          label: en ? 'Payments' : 'Pembayaran',
          visible: has('payment.receipt.read'),
        },
        {
          href: '/payments/receipts/noncash',
          icon: 'qr',
          label: en ? 'Transfer / QRIS' : 'Bayar transfer / QRIS',
          visible: has('payment.receipt.create'),
        },
        {
          href: '/finance/receivables',
          icon: 'clock',
          label: en ? 'Receivable aging' : 'Umur piutang',
          visible: has('finance.receivable.read') && wholeCompany,
        },
      ],
    },
    {
      label: en ? 'Warehouse' : 'Gudang',
      items: [
        {
          href: '/inventory',
          icon: 'boxes',
          label: t('inventory'),
          visible: has('inventory.balance.read'),
        },
        {
          href: '/inventory/minimum',
          icon: 'restock',
          label: en ? 'Minimum stock' : 'Stok minimum',
          visible: has('inventory.balance.read'),
        },
        {
          href: '/inventory/ledger',
          icon: 'ledger',
          label: t('inventoryLedger'),
          visible: has('inventory.ledger.read'),
        },
        {
          href: '/inventory/reservations',
          icon: 'bookmark',
          label: t('inventoryReservations'),
          visible: has('inventory.reservation.read'),
        },
        {
          href: '/inventory/adjustments',
          icon: 'sliders',
          label: t('stockAdjustments'),
          visible: has('inventory.adjustment.read'),
        },
        {
          href: '/inventory/opname',
          icon: 'clipboard',
          label: t('stockOpname'),
          visible: has('inventory.opname.read'),
        },
        {
          href: '/inventory/transfers',
          icon: 'transfer',
          label: t('warehouseTransfers'),
          visible: has('transfer.read'),
        },
        {
          href: '/admin/stock-locations',
          icon: 'pin',
          label: en ? 'Stock locations' : 'Lokasi stok',
          visible: has('admin.stock_location.read'),
        },
      ],
    },
    {
      label: en ? 'Purchasing' : 'Pembelian',
      items: [
        {
          href: '/purchasing',
          icon: 'cart',
          label: en ? 'Purchasing' : 'Pembelian',
          visible: permissions.some((permission) => purchasingPermissions.includes(permission)),
        },
      ],
    },
    {
      label: en ? 'Master data' : 'Data induk',
      items: [
        {
          href: '/master/products',
          icon: 'package',
          label: t('masterData'),
          visible: permissions.some((permission) => permission.startsWith('master.')),
        },
        {
          href: '/master/customers',
          icon: 'users',
          label: customerMessages.title,
          visible: has('master.customer.read'),
        },
        {
          href: '/master/pricing',
          icon: 'priceList',
          label: en ? 'Price lists' : 'Daftar harga',
          visible: has('master.price_list.read'),
        },
        {
          href: '/master/pricing/manual-limits',
          icon: 'percent',
          label: en ? 'Discount limits' : 'Batas potongan',
          visible: has('pricing.manual_limit.manage'),
        },
      ],
    },
    {
      label: en ? 'Review' : 'Pemeriksaan',
      items: [
        {
          href: '/approvals',
          icon: 'approve',
          label: t('approvals'),
          visible: has('approval.request.read'),
        },
        {
          href: '/reports/sales',
          icon: 'chart',
          label: en ? 'Sales report' : 'Laporan penjualan',
          visible: has('report.read') && has('sales.order.read'),
        },
        {
          href: '/reports',
          icon: 'report',
          label: en ? 'Stock report' : 'Laporan stok',
          visible: has('report.read'),
        },
        { href: '/admin/audit', icon: 'audit', label: t('audit'), visible: has('audit.read') },
      ],
    },
    {
      label: en ? 'Settings' : 'Pengaturan',
      items: [
        {
          href: '/admin/access',
          icon: 'key',
          label: t('access'),
          visible: permissions.some((permission) => permission.startsWith('admin.')),
        },
        {
          href: '/admin/organization',
          icon: 'building',
          label: organizationMessages[locale].navigation,
          visible: permissions.some((permission) => organizationPermissions.includes(permission)),
        },
        {
          href: '/admin/employees',
          icon: 'badge',
          label: en ? 'Employees' : 'Karyawan',
          visible: has('admin.employee.read'),
        },
        {
          href: '/admin/reason-codes',
          icon: 'list',
          label: en ? 'Reason codes' : 'Kode alasan',
          visible: has('admin.reason_code.read'),
        },
        // SETUP-01: store setup pages that existed without a menu entry.
        {
          href: '/master/payment-methods',
          icon: 'wallet',
          label: en ? 'Payment methods' : 'Metode bayar',
          visible: has('master.payment_method.read'),
        },
        {
          href: '/master/banks',
          icon: 'bank',
          label: en ? 'Bank accounts' : 'Rekening bank',
          visible: has('master.bank.read'),
        },
        {
          href: '/master/return-fees',
          icon: 'restock',
          label: en ? 'Return restocking fee' : 'Biaya restocking retur',
          visible: has('master.return_fee.manage'),
        },
        {
          href: '/master/delivery-zones',
          icon: 'map',
          label: en ? 'Delivery fee zones' : 'Zona ongkir',
          visible: has('master.delivery_zone.read'),
        },
        {
          href: '/payments/configuration/cash-context',
          icon: 'counter',
          label: en ? 'Methods per counter' : 'Metode bayar per loket',
          visible: has('master.payment_method.update'),
        },
        {
          href: '/payments/configuration/receipt-numbering',
          icon: 'hash',
          label: en ? 'Document numbering' : 'Penomoran dokumen',
          visible: has('admin.document_sequence.create'),
        },
        {
          href: '/admin/sales-runtime',
          icon: 'power',
          label: en ? 'Sales activation' : 'Aktivasi penjualan',
          visible: has('sales.runtime.configure'),
        },
        {
          // IMP-01: the store's old data from CSV templates.
          href: '/admin/import',
          icon: 'upload',
          label: en ? 'Import old data' : 'Impor data lama',
          visible: has('migration.read'),
        },
        {
          href: '/admin/migration',
          icon: 'database',
          label: en ? 'Demo import' : 'Impor demo',
          visible: has('migration.read'),
        },
        {
          href: '/admin/publication/site',
          icon: 'globe',
          label: en ? 'Website settings' : 'Pengaturan situs',
          visible: has('public.site.read'),
        },
        {
          href: '/admin/publication/products',
          icon: 'image',
          label: en ? 'Catalog publishing' : 'Publikasi katalog',
          visible: has('public.product.read'),
        },
        {
          href: '/admin/publication/branches',
          icon: 'storefront',
          label: en ? 'Branch publishing' : 'Publikasi cabang',
          visible: has('public.branch.read'),
        },
      ],
    },
  ];
  const visibleGroups = groups
    .map((group) => ({ ...group, items: group.items.filter((item) => item.visible) }))
    .filter((group) => group.items.length > 0);
  const accountLinks: { href: Route; label: string; icon: IconName }[] = [
    { href: '/select-context', label: t('context'), icon: 'compass' },
    { href: '/security', label: t('security'), icon: 'shield' },
  ];
  const active = activeNavHref(pathname, [
    '/',
    ...visibleGroups.flatMap((group) => group.items.map((item) => item.href)),
    ...accountLinks.map((item) => item.href),
  ]);
  const link = (item: { href: Route; label: string; icon: IconName }) => {
    const badge = badges.get(item.href);
    const note = badge ? `menu-note${item.href.replaceAll('/', '-')}` : undefined;
    return (
      <Link
        key={item.href}
        href={item.href}
        className="sidebar-link"
        data-area={item.href === '/' ? undefined : areaOf(item.href)}
        aria-current={active === item.href ? 'page' : undefined}
        data-tip={menuHelp[item.href]?.[en ? 1 : 0]}
        data-tip-side="right"
        aria-describedby={note}
      >
        <Icon name={item.icon} size={18} />
        <span>{item.label}</span>
        {badge ? (
          <>
            <span className="menu-badge" data-tone={badge.tone} aria-hidden="true">
              {badgeText(badge.count)}
            </span>
            {/* Hidden from view and from the link's name, read as its description. */}
            <span id={note} hidden>
              {badge.text}
            </span>
          </>
        ) : null}
      </Link>
    );
  };

  return (
    <>
      <header className="app-sidebar" data-open={open ? 'true' : 'false'}>
        <div className="sidebar-bar">
          <Link href="/" className="brand-mark" aria-label="TB Putra SR — Beranda">
            <img
              className="brand-logo"
              src="/brand/mark-putra-sr.png"
              alt=""
              width="44"
              height="39"
            />
            <span className="brand-words">
              <span>TB Putra</span>
              <span>SR</span>
            </span>
          </Link>
          <button
            type="button"
            className="sidebar-toggle"
            aria-expanded={open}
            aria-controls="app-sidebar-panel"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? (en ? 'Close' : 'Tutup') : 'Menu'}
          </button>
        </div>
        <div className="sidebar-panel" id="app-sidebar-panel">
          <div className="sidebar-who">
            <strong className="sidebar-user">{profile?.user?.username}</strong>
            <span className="sidebar-context" aria-label={t('context')}>
              <Icon name={context?.branch_id ? 'storefront' : 'building'} size={16} />
              {context?.branch_id ? (
                <PlaceInUse branchId={context.branch_id} counterId={context.counter_id} />
              ) : (
                <span>{t('company')}</span>
              )}
            </span>
          </div>
          <nav aria-label="Primary navigation" className="sidebar-nav" ref={sidebarNav}>
            <div className="sidebar-group">
              {link({ href: '/', label: t('home'), icon: 'home' })}
            </div>
            {visibleGroups.map((group) => (
              <div className="sidebar-group" key={group.label}>
                <p className="sidebar-group-label">{group.label}</p>
                {group.items.map(link)}
              </div>
            ))}
            <div className="sidebar-group">
              <p className="sidebar-group-label">{en ? 'Account' : 'Akun'}</p>
              {accountLinks.map(link)}
            </div>
          </nav>
          <div className="sidebar-footer">
            <button
              className="sidebar-logout"
              type="button"
              onClick={() => {
                void logout();
              }}
            >
              {t('logout')}
            </button>
            <MakerCredit en={en} />
          </div>
        </div>
      </header>
      <TopBar permissions={permissions} en={en} bell={<NotificationBell {...attention} />} />
    </>
  );
}
