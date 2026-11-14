'use client';
import { useParams } from 'next/navigation';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { PaymentMethodDetail } from '../payment-method-workspace';
import { paymentMethodMessages } from '../payment-method-i18n';
export default function Page() {
  const { methodId } = useParams<{ methodId: string }>(),
    { locale } = useLocale();
  return (
    <Protected permission="master.payment_method.read">
      <AppHeader />
      <PageShell eyebrow="MST / Payment methods" title={paymentMethodMessages[locale].detailTitle}>
        <PaymentMethodDetail id={methodId} enabled={false} />
      </PageShell>
    </Protected>
  );
}
