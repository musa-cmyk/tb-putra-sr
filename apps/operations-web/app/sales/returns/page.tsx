'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { SalesReturns } from './sales-returns';

// RET-01/02: sales returns (request from the invoice; the Pemeriksa approves in Persetujuan).
export default function SalesReturnsPage() {
  const { locale, formatDateTime } = useLocale();
  return (
    <Protected permission="return.sales.read">
      <AppHeader />
      <PageShell eyebrow="RET-01" title={locale === 'en-US' ? 'Sales returns' : 'Retur penjualan'}>
        <SalesReturns locale={locale} formatDateTime={formatDateTime} />
      </PageShell>
    </Protected>
  );
}
