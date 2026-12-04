'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { PurchasingNavigation } from '../purchasing-workspace';
import { SupplierPayables } from './supplier-payables';

// AP-02: remaining supplier payables and supplier payments.
export default function SupplierPayablesPage() {
  const { locale } = useLocale();
  return (
    <Protected permission="payable.payment.read">
      <AppHeader />
      <PageShell
        eyebrow="AP-02"
        title={locale === 'en-US' ? 'Payables & supplier payments' : 'Hutang & bayar pemasok'}
      >
        <PurchasingNavigation locale={locale} />
        <SupplierPayables locale={locale} />
      </PageShell>
    </Protected>
  );
}
