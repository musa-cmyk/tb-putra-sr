'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from './components/app-header';
import { OwnerDashboard } from './owner-dashboard';
import { Protected } from './components/protected';
import { useLocale } from './lib/i18n';
import { useSession } from './providers';
import { areaOf } from './components/areas';
import { Icon, type IconName } from './components/icons';
import { IconLink } from './components/tidy';

interface Shortcut {
  href: Route;
  permission: string;
  /** Also required, as in the side menu (the sales report needs both). */
  alsoPermission?: string;
  icon: IconName;
  id: [string, string];
  en: [string, string];
}

// UI-HOME-02: the main menu, the work opened most often, at the top of the home page. A tile shows
// only when the account holds its permission; the server checks again on every page.
const shortcuts: Shortcut[] = [
  {
    href: '/pos',
    permission: 'sales.order.create',
    icon: 'cashier',
    id: ['Kasir', 'Cari barang dan buat pesanan untuk pelanggan.'],
    en: ['Cashier', 'Find items and create an order for a customer.'],
  },
  {
    href: '/payments/receipts',
    permission: 'payment.receipt.read',
    icon: 'payment',
    id: ['Pembayaran', 'Terima pembayaran nota, termasuk nota lama.'],
    en: ['Payments', 'Take payment for invoices, old ones included.'],
  },
  {
    href: '/cash/sessions',
    permission: 'cash.session.read',
    icon: 'cash',
    id: ['Kas', 'Buka kas di awal shift, tutup dan hitung uang di akhir.'],
    en: ['Cash', 'Open the drawer at shift start, count and close it at the end.'],
  },
  {
    href: '/sales/orders',
    permission: 'sales.order.read',
    icon: 'orders',
    id: ['Pesanan penjualan', 'Lihat, konfirmasi, dan bukukan pesanan.'],
    en: ['Sales orders', 'Review, confirm, and post orders.'],
  },
  {
    href: '/delivery',
    permission: 'delivery.order.read',
    icon: 'truck',
    id: ['Pengiriman', 'Buat dan cetak surat jalan barang diantar.'],
    en: ['Deliveries', 'Create and print delivery notes.'],
  },
  {
    href: '/sales/returns',
    permission: 'return.sales.read',
    icon: 'returns',
    id: ['Retur', 'Catat barang yang dikembalikan pelanggan.'],
    en: ['Returns', 'Record goods a customer brings back.'],
  },
  {
    href: '/inventory',
    permission: 'inventory.balance.read',
    icon: 'search',
    id: ['Cek stok', 'Cari barang dan lihat stok per gudang.'],
    en: ['Check stock', 'Find an item and see stock per warehouse.'],
  },
  {
    href: '/purchasing/receiving',
    permission: 'purchase.receipt.read',
    icon: 'receive',
    id: ['Terima barang', 'Catat barang datang dari pemasok.'],
    en: ['Receive goods', 'Record goods arriving from a supplier.'],
  },
  {
    href: '/inventory/transfers',
    permission: 'transfer.read',
    icon: 'transfer',
    id: ['Mutasi gudang', 'Kirim dan terima barang antar gudang.'],
    en: ['Transfers', 'Send and receive goods between warehouses.'],
  },
  {
    href: '/inventory/adjustments',
    permission: 'inventory.adjustment.read',
    icon: 'sliders',
    id: ['Penyesuaian stok', 'Koreksi stok dengan alasan dan persetujuan.'],
    en: ['Stock adjustments', 'Correct stock with a reason and approval.'],
  },
  {
    href: '/purchasing',
    permission: 'purchase.order.read',
    icon: 'cart',
    id: ['Pembelian', 'Pesanan ke pemasok, tagihan, dan hutang.'],
    en: ['Purchasing', 'Supplier orders, invoices, and payables.'],
  },
  {
    href: '/approvals',
    permission: 'approval.request.read',
    icon: 'approve',
    id: ['Persetujuan', 'Periksa permintaan yang menunggu keputusan Anda.'],
    en: ['Approvals', 'Review requests waiting for your decision.'],
  },
  {
    href: '/reports/sales',
    permission: 'report.read',
    alsoPermission: 'sales.order.read',
    icon: 'chart',
    id: ['Laporan', 'Omzet, pembayaran, dan laba kotor.'],
    en: ['Reports', 'Sales, payments, and gross profit.'],
  },
  {
    href: '/master/products',
    permission: 'master.product.read',
    icon: 'package',
    id: ['Data barang', 'Daftar produk, satuan, dan barcode.'],
    en: ['Products', 'Products, units, and barcodes.'],
  },
];

export default function HomePage() {
  const { profile } = useSession();
  const { t, locale } = useLocale();
  const en = locale === 'en-US';
  const permissions = profile?.permissions ?? [];
  const available = shortcuts.filter(
    (item) =>
      permissions.includes(item.permission) &&
      (!item.alsoPermission || permissions.includes(item.alsoPermission)),
  );
  const branch = profile?.session.context.branch_id;
  return (
    <Protected>
      <AppHeader />
      <PageShell
        eyebrow={branch ? t('contextActiveBranch') : t('contextActiveCompany')}
        title={
          en
            ? `Welcome, ${profile?.user?.username ?? ''}`
            : `Selamat datang, ${profile?.user?.username ?? ''}`
        }
        help={branch ? t('contextActiveBranch') : t('contextActiveCompany')}
        actions={
          <IconLink icon="compass" href="/select-context" label={t('chooseOperationalContext')} />
        }
      >
        {!branch ? (
          <p className="notice home-context-hint">
            {en
              ? 'Choose a branch and counter first so cashier and warehouse menus use the right place.'
              : 'Pilih cabang dan loket dulu agar menu kasir dan gudang memakai tempat yang benar.'}{' '}
            <Link className="button-link secondary-link" href="/select-context">
              {t('chooseOperationalContext')}
            </Link>
          </p>
        ) : null}
        {available.length ? (
          <section aria-labelledby="shortcut-heading">
            <h2 id="shortcut-heading" className="section-title">
              {en ? 'Main menu' : 'Menu utama'}
            </h2>
            <ul className="shortcut-grid">
              {available.map((item) => {
                const [title, body] = en ? item.en : item.id;
                return (
                  <li key={item.href}>
                    <Link
                      className="shortcut"
                      href={item.href}
                      data-tip={body}
                      data-area={areaOf(item.href)}
                    >
                      <span className="shortcut-icon">
                        <Icon name={item.icon} size={22} />
                      </span>
                      <strong>{title}</strong>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : (
          <section className="card stack">
            <h2>{en ? 'No work menu yet' : 'Belum ada menu kerja'}</h2>
            <p>
              {en
                ? 'Your account has no work permissions yet. Ask the administrator to assign a role.'
                : 'Akun Anda belum punya izin kerja. Minta admin memberi peran.'}
            </p>
          </section>
        )}
        <OwnerDashboard />
      </PageShell>
    </Protected>
  );
}
