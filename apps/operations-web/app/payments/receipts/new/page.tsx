'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { cashPaymentMessages } from '../cash-payment-i18n';
import { CashPaymentCreate } from '../cash-payment-workspace';
export default function PaymentPage() {
  const { locale } = useLocale();
  return (
    <Protected permission="payment.receipt.create">
      <AppHeader />
      <PageShell eyebrow="PAY-01" title={cashPaymentMessages[locale].newTitle}>
        <CashPaymentCreate enabled={false} />
      </PageShell>
    </Protected>
  );
}
