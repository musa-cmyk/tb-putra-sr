'use client';
import { PageShell } from '@tbpsr/ui';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { cashPaymentMessages } from '../cash-payment-i18n';
import { CashPaymentCreate } from '../cash-payment-workspace';
import { invoiceFromLink } from '../invoice-from-link';
function PaymentWorkspace() {
  const linked = invoiceFromLink(useSearchParams());
  const { locale } = useLocale();
  return (
    <Protected permission="payment.receipt.create">
      <AppHeader />
      <PageShell eyebrow="PAY-01" title={cashPaymentMessages[locale].newTitle}>
        <CashPaymentCreate enabled linked={linked} />
      </PageShell>
    </Protected>
  );
}
export default function PaymentPage() {
  return (
    <Suspense>
      <PaymentWorkspace />
    </Suspense>
  );
}
