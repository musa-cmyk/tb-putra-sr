'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { cashPaymentMessages } from '../cash-payment-i18n';
import { CashPaymentDetail } from '../cash-payment-workspace';
import { useParams } from 'next/navigation';
export default function PaymentPage() {
  const { locale } = useLocale();
  const params = useParams<{ receiptId: string }>();
  return (
    <Protected permission="payment.receipt.read">
      <AppHeader />
      <PageShell eyebrow="PAY-01" title={cashPaymentMessages[locale].title}>
        <CashPaymentDetail
          id={typeof params.receiptId === 'string' ? params.receiptId : ''}
          enabled={false}
        />
      </PageShell>
    </Protected>
  );
}
