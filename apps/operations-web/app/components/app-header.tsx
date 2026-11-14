'use client';

import Link from 'next/link';
import { LanguageSwitch, useLocale } from '../lib/i18n';
import { ThemeSwitch } from '../lib/theme';
import { useSession } from '../providers';
import { useCustomerMessages } from '../master/customers/customer-i18n';
import { organizationMessages } from '../admin/organization/organization-i18n';

export function AppHeader() {
  const { profile, logout } = useSession();
  const { t, locale } = useLocale();
  const customerMessages = useCustomerMessages();
  const context = profile?.session.context;
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <strong>TB Putra SR</strong>
        <nav aria-label="Primary navigation">
          {profile?.permissions.includes('sales.order.create') ? (
            <Link href={{ pathname: '/pos' }}>Kasir</Link>
          ) : null}
          {profile?.permissions.includes('sales.order.read') ? (
            <Link href={{ pathname: '/sales/orders' }}>{t('salesOrders')}</Link>
          ) : null}
          {profile?.permissions.includes('cash.session.read') ? (
            <Link href={{ pathname: '/cash/sessions' }}>Kas</Link>
          ) : null}
          {profile?.permissions.includes('payment.receipt.read') ? (
            <Link href={{ pathname: '/payments/receipts' }}>Pembayaran</Link>
          ) : null}
          {profile?.permissions.includes('delivery.order.read') ? (
            <Link href={{ pathname: '/delivery' }}>
              {locale === 'en-US' ? 'Deliveries' : 'Pengiriman'}
            </Link>
          ) : null}
          {profile?.permissions.includes('admin.employee.read') ? (
            <Link href={{ pathname: '/admin/employees' }}>
              {locale === 'en-US' ? 'Employees' : 'Karyawan'}
            </Link>
          ) : null}
          {profile?.permissions.includes('sales.runtime.configure') ? (
            <Link href={{ pathname: '/admin/sales-runtime' }}>Aktivasi penjualan</Link>
          ) : null}
          {profile?.permissions.includes('admin.reason_code.read') ? (
            <Link href={{ pathname: '/admin/reason-codes' }}>
              {locale === 'en-US' ? 'Reason codes' : 'Kode alasan'}
            </Link>
          ) : null}
          {profile?.permissions.includes('sales.price.override') ? (
            <Link href={{ pathname: '/sales/manual-pricing' }}>Harga draf</Link>
          ) : null}
          {profile?.permissions.includes('pricing.manual_limit.manage') ? (
            <Link href={{ pathname: '/master/pricing/manual-limits' }}>
              {locale === 'en-US' ? 'Discount limits' : 'Batas potongan'}
            </Link>
          ) : null}
          {profile?.permissions.some((permission) =>
            [
              'purchase.order.read',
              'purchase.receipt.read',
              'master.supplier.read',
              'payable.invoice.read',
              'master.sku_receipt_policy.read',
            ].includes(permission),
          ) ? (
            <Link href={{ pathname: '/purchasing' }}>Purchasing</Link>
          ) : null}
          <Link href="/">{t('home')}</Link>
          {profile?.permissions.includes('report.read') ? (
            <Link href={{ pathname: '/reports' }}>Laporan stok</Link>
          ) : null}
          {profile?.permissions.includes('migration.read') ? (
            <Link href={{ pathname: '/admin/migration' }}>Impor demo</Link>
          ) : null}
          {profile?.permissions.includes('public.site.read') ? (
            <Link href={{ pathname: '/admin/publication/site' }}>Pengaturan situs</Link>
          ) : null}
          {profile?.permissions.includes('public.product.read') ? (
            <Link href={{ pathname: '/admin/publication/products' }}>Publikasi katalog</Link>
          ) : null}
          {profile?.permissions.includes('public.branch.read') ? (
            <Link href={{ pathname: '/admin/publication/branches' }}>Publikasi cabang</Link>
          ) : null}
          {profile?.permissions.includes('master.price_list.read') ? (
            <Link href={{ pathname: '/master/pricing' }}>Pricing</Link>
          ) : null}
          {profile?.permissions.includes('master.customer.read') ? (
            <Link href={{ pathname: '/master/customers' }}>{customerMessages.title}</Link>
          ) : null}
          <Link href="/select-context">{t('context')}</Link>
          <Link href="/security">{t('security')}</Link>
          {profile?.permissions.includes('approval.request.read') ? (
            <Link href={{ pathname: '/approvals' }}>{t('approvals')}</Link>
          ) : null}
          {profile?.permissions.some((permission) => permission.startsWith('master.')) ? (
            <Link href={{ pathname: '/master/products' }}>{t('masterData')}</Link>
          ) : null}
          {profile?.permissions.includes('inventory.balance.read') ? (
            <Link href={{ pathname: '/inventory' }}>{t('inventory')}</Link>
          ) : null}
          {profile?.permissions.includes('inventory.ledger.read') ? (
            <Link href={{ pathname: '/inventory/ledger' }}>{t('inventoryLedger')}</Link>
          ) : null}
          {profile?.permissions.includes('inventory.reservation.read') ? (
            <Link href={{ pathname: '/inventory/reservations' }}>{t('inventoryReservations')}</Link>
          ) : null}
          {profile?.permissions.includes('inventory.adjustment.read') ? (
            <Link href={{ pathname: '/inventory/adjustments' }}>{t('stockAdjustments')}</Link>
          ) : null}
          {profile?.permissions.includes('inventory.opname.read') ? (
            <Link href={{ pathname: '/inventory/opname' }}>{t('stockOpname')}</Link>
          ) : null}
          {profile?.permissions.includes('transfer.read') ? (
            <Link href={{ pathname: '/inventory/transfers' }}>{t('warehouseTransfers')}</Link>
          ) : null}
          {profile?.permissions.some((permission) => permission.startsWith('admin.')) ? (
            <Link href="/admin/access">{t('access')}</Link>
          ) : null}
          {profile?.permissions.some((permission) =>
            ['admin.branch.read', 'admin.warehouse.read', 'admin.counter.read'].includes(
              permission,
            ),
          ) ? (
            <Link href={{ pathname: '/admin/organization' }}>
              {organizationMessages[locale].navigation}
            </Link>
          ) : null}
          {profile?.permissions.includes('audit.read') ? (
            <Link href="/admin/audit">{t('audit')}</Link>
          ) : null}
        </nav>
        <span className="context-chip" aria-label={t('context')}>
          {context?.branch_id ? t('selectedBranch') : t('company')}
        </span>
        <LanguageSwitch />
        <ThemeSwitch />
        <button
          className="secondary"
          type="button"
          onClick={() => {
            void logout();
          }}
        >
          {t('logout')}
        </button>
      </div>
    </header>
  );
}
