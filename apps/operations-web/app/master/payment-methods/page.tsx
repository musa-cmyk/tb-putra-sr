'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { PaymentMethodCreate } from './payment-method-create';
import { PaymentMethodList } from './payment-method-workspace';
import { paymentMethodMessages } from './payment-method-i18n';
export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected permission="master.payment_method.read">
      <AppHeader />
      <PageShell eyebrow="MST / Payment methods" title={paymentMethodMessages[locale].title}>
        <PaymentMethodCreate />
        <PaymentMethodList enabled />
      </PageShell>
    </Protected>
  );
}
