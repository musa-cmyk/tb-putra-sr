'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { CashContextForm } from './cash-context-form';
import { cashContextMessages } from './cash-context-i18n';
export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow="ADM / CASH" title={cashContextMessages[locale].title}>
        <CashContextForm enabled={false} />
      </PageShell>
    </Protected>
  );
}
