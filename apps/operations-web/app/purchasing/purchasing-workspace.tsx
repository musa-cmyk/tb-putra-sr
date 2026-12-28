'use client';

import Link from 'next/link';
import type { Route } from 'next';
import { usePathname } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '../providers';
import type { Locale } from '../lib/i18n';
import { supplierMessages } from './supplier-messages';
import styles from './purchasing-workspace.module.css';

export const purchasingWorkspaces = [
  {
    href: '/purchasing/suppliers',
    icon: 'users',
    short: { 'id-ID': 'Pemasok', 'en-US': 'Suppliers' },
    title: 'Pemasok',
    permission: 'master.supplier.read',
    description: 'Profil, termin dan kontak pemasok.',
  },
  {
    href: '/purchasing/orders',
    icon: 'cart',
    short: { 'id-ID': 'Pesanan (PO)', 'en-US': 'Orders (PO)' },
    title: 'Pesanan pembelian (PO)',
    permission: 'purchase.order.read',
    description: 'Konsep, catatan harga saat itu, persetujuan, dan progres penerimaan.',
  },
  {
    href: '/purchasing/receiving',
    icon: 'clock',
    short: { 'id-ID': 'Antrean', 'en-US': 'Queue' },
    title: 'Antrean penerimaan',
    permission: 'purchase.order.read',
    description: 'PO disetujui dengan sisa penerimaan terbuka.',
  },
  {
    href: '/purchasing/goods-receipts',
    icon: 'receive',
    short: { 'id-ID': 'Penerimaan', 'en-US': 'Receipts' },
    title: 'Penerimaan barang (GR)',
    permission: 'purchase.receipt.read',
    description: 'Penerimaan, pembukuan stok dan pembalikan tertaut.',
  },
  {
    href: '/purchasing/invoices',
    icon: 'report',
    short: { 'id-ID': 'Tagihan', 'en-US': 'Invoices' },
    title: 'Tagihan pemasok',
    permission: 'payable.invoice.read',
    description: 'Tagihan pemasok, pencocokan dengan PO, dan pembukuan hutang.',
  },
  {
    href: '/purchasing/returns',
    icon: 'returns',
    short: { 'id-ID': 'Retur', 'en-US': 'Returns' },
    title: 'Retur pembelian',
    permission: 'purchase.return.read',
    description: 'Barang dikembalikan ke pemasok; stok keluar dan hutang berkurang.',
  },
  {
    href: '/purchasing/payables',
    icon: 'payment',
    short: { 'id-ID': 'Hutang', 'en-US': 'Payables' },
    title: 'Hutang & bayar pemasok',
    permission: 'payable.payment.read',
    description: 'Sisa hutang per tagihan dan pembayaran ke pemasok.',
  },
  {
    href: '/purchasing/receipt-policies',
    icon: 'clipboard',
    short: { 'id-ID': 'Kedaluwarsa', 'en-US': 'Expiry rules' },
    title: 'Aturan batch & kedaluwarsa',
    permission: 'master.sku_receipt_policy.read',
    description: 'Persyaratan eksplisit per SKU dan interval efektif.',
  },
] as const;

export function PurchasingNavigation({ locale = 'id-ID' }: { locale?: Locale }) {
  const { profile } = useSession();
  const text = supplierMessages(locale);
  const titles: Record<string, string> = text.navigationTitles;
  const pathname = usePathname();
  const client = useQueryClient();
  return (
    <nav className={styles.navigation} aria-label={text.navigation}>
      <Link href="/purchasing">{text.overview}</Link>
      {purchasingWorkspaces
        .filter((item) => profile?.permissions.includes(item.permission))
        .map((item) => (
          <Link
            key={item.href}
            href={item.href as Route}
            aria-current={pathname?.startsWith(item.href) ? 'page' : undefined}
            aria-label={titles[item.href] ?? item.title}
            data-tip={titles[item.href] ?? item.title}
            onClick={() => {
              // Cached Next.js routes can remain mounted: refresh server state on navigation.
              void client.invalidateQueries({
                predicate: (query) =>
                  ['purchasing', 'purchase-detail', 'receipt-policies'].includes(
                    String(query.queryKey[0]),
                  ),
                refetchType: 'all',
              });
            }}
          >
            {item.short[locale]}
          </Link>
        ))}
    </nav>
  );
}
