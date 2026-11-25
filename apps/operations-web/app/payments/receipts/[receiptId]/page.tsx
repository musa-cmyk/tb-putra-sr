'use client';
import { PageShell } from '@tbpsr/ui';
import { Suspense } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { cashPaymentMessages } from '../cash-payment-i18n';
import { CashPaymentDetail } from '../cash-payment-workspace';
import { NonCashReceiptDetail } from '../noncash/noncash-receipt-detail';
import { useParams, useSearchParams } from 'next/navigation';
export default function PaymentPage() {
  return (
    <Suspense>
      <PaymentReceipt />
    </Suspense>
  );
}
function PaymentReceipt() {
  const { locale } = useLocale();
  const params = useParams<{ receiptId: string }>();
  // PAY-LIST-02: the list marks transfer/QRIS receipts; they have their own read view.
  const noncash = useSearchParams().get('kind') === 'noncash';
  const id = typeof params.receiptId === 'string' ? params.receiptId : '';
  return (
    <Protected permission="payment.receipt.read">
      <AppHeader />
      <PageShell
        eyebrow="PAY-01"
        title={
          noncash
            ? locale === 'en-US'
              ? 'Transfer / QRIS payment'
              : 'Pembayaran transfer / QRIS'
            : cashPaymentMessages[locale].title
        }
      >
        {noncash ? <NonCashReceiptDetail id={id} /> : <CashPaymentDetail id={id} enabled />}
      </PageShell>
    </Protected>
  );
}
