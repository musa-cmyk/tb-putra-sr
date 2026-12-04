'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { PurchasingNavigation } from '../purchasing-workspace';
import { PurchaseReturns } from './purchase-returns';

// AP-03: purchase returns to the supplier.
export default function PurchaseReturnsPage() {
  const { locale } = useLocale();
  return (
    <Protected permission="purchase.return.read">
      <AppHeader />
      <PageShell
        eyebrow="AP-03"
        title={locale === 'en-US' ? 'Purchase returns' : 'Retur pembelian'}
      >
        <PurchasingNavigation locale={locale} />
        <PurchaseReturns locale={locale} />
      </PageShell>
    </Protected>
  );
}
