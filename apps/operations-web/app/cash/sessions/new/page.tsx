'use client';

import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { CashSessionOpenForm } from '../cash-session-open-form';
import { cashOpeningMessages } from '../cash-session-i18n';

export default function CashSessionOpeningPage() {
  const { locale } = useLocale();
  return (
    <Protected permission="cash.session.open">
      <AppHeader />
      <PageShell eyebrow="CSH-02" title={cashOpeningMessages[locale].title}>
        <CashSessionOpenForm enabled={false} />
      </PageShell>
    </Protected>
  );
}
