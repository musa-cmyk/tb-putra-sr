'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from './components/app-header';
import { OwnerDashboard } from './owner-dashboard';
import { Protected } from './components/protected';
import { useLocale } from './lib/i18n';
import { useSession } from './providers';

interface Shortcut {
  href: Route;
  permission: string;
  id: [string, string];
  en: [string, string];
}

// Pintasan kerja harian; tampil hanya bila izinnya ada (otorisasi tetap di server).
const shortcuts: Shortcut[] = [
  {
    href: '/pos',
    permission: 'sales.order.create',
    id: ['Kasir', 'Cari barang dan buat pesanan untuk pelanggan.'],
    en: ['Cashier', 'Find items and create an order for a customer.'],
  },
  {
    href: '/cash/sessions',
    permission: 'cash.session.read',
    id: ['Kas', 'Buka kas di awal shift, tutup dan hitung uang di akhir.'],
    en: ['Cash', 'Open the drawer at shift start, count and close it at the end.'],
  },
  {
    href: '/sales/orders',
    permission: 'sales.order.read',
    id: ['Pesanan penjualan', 'Lihat, konfirmasi, dan bukukan pesanan.'],
    en: ['Sales orders', 'Review, confirm, and post orders.'],
  },
  {
    href: '/payments/receipts',
    permission: 'payment.receipt.read',
    id: ['Pembayaran', 'Catat struk tunai untuk tagihan yang sudah dibukukan.'],
    en: ['Payments', 'Record cash receipts for posted invoices.'],
  },
  {
    href: '/approvals',
    permission: 'approval.request.read',
    id: ['Persetujuan', 'Periksa permintaan yang menunggu keputusan Anda.'],
    en: ['Approvals', 'Review requests waiting for your decision.'],
  },
  {
    href: '/inventory',
    permission: 'inventory.balance.read',
    id: ['Stok barang', 'Cek jumlah stok per gudang.'],
    en: ['Stock', 'Check stock on hand per warehouse.'],
  },
  {
    href: '/inventory/adjustments',
    permission: 'inventory.adjustment.read',
    id: ['Penyesuaian stok', 'Koreksi stok dengan alasan dan persetujuan.'],
    en: ['Stock adjustments', 'Correct stock with a reason and approval.'],
  },
  {
    href: '/purchasing',
    permission: 'purchase.order.read',
    id: ['Pembelian', 'Pesanan ke pemasok dan penerimaan barang.'],
    en: ['Purchasing', 'Supplier orders and goods receipts.'],
  },
  {
    href: '/master/products',
    permission: 'master.product.read',
    id: ['Data barang', 'Daftar produk, satuan, dan barcode.'],
    en: ['Products', 'Products, units, and barcodes.'],
  },
];

export default function HomePage() {
  const { profile } = useSession();
  const { t, locale } = useLocale();
  const en = locale === 'en-US';
  const permissions = profile?.permissions ?? [];
  const available = shortcuts.filter((item) => permissions.includes(item.permission));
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
        actions={
          <Link className="button-link secondary-link" href="/select-context">
            {t('chooseOperationalContext')}
          </Link>
        }
      >
        {!branch ? (
          <p className="notice home-context-hint">
            {en
              ? 'Choose a branch and counter first so cashier and warehouse menus use the right place.'
              : 'Pilih cabang dan loket dulu agar menu kasir dan gudang memakai tempat yang benar.'}{' '}
            <Link href="/select-context">{t('chooseOperationalContext')}</Link>
          </p>
        ) : null}
        <OwnerDashboard />
        {available.length ? (
          <section aria-labelledby="shortcut-heading">
            <h2 id="shortcut-heading" className="section-title">
              {en ? 'Start working' : 'Mulai kerja'}
            </h2>
            <ul className="shortcut-grid">
              {available.map((item) => {
                const [title, body] = en ? item.en : item.id;
                return (
                  <li key={item.href}>
                    <Link className="shortcut" href={item.href}>
                      <strong>{title}</strong> <span>{body}</span>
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
      </PageShell>
    </Protected>
  );
}
