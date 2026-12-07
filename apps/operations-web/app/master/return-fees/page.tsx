'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { ReturnFeeForm } from './return-fee-form';

export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected permission="return.sales.read">
      <AppHeader />
      <PageShell
        eyebrow={locale === 'en-US' ? 'Store setup' : 'Pengaturan toko'}
        title={locale === 'en-US' ? 'Return restocking fee' : 'Biaya restocking retur'}
      >
        <ReturnFeeForm />
      </PageShell>
    </Protected>
  );
}
