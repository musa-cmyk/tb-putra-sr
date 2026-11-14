'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { ReceiptNumberingForm } from './receipt-numbering-form';
import { numberingMessages } from './receipt-numbering-i18n';
export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow="ADM / PAYMENT_RECEIPT" title={numberingMessages[locale].title}>
        <ReceiptNumberingForm enabled={false} />
      </PageShell>
    </Protected>
  );
}
