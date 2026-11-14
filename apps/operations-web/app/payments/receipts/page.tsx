'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { CashReceiptList } from './cash-receipt-list';
import { receiptListMessages } from './cash-receipt-list-i18n';
export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected permission="payment.receipt.read">
      <AppHeader />
      <PageShell eyebrow="PAY-01" title={receiptListMessages[locale].title}>
        <CashReceiptList enabled={false} />
      </PageShell>
    </Protected>
  );
}
