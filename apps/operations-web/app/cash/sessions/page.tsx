'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { cashReadMessages } from './cash-session-read-i18n';
import { CashSessionList } from './cash-session-read-workspace';

export default function CashSessionsPage() {
  const { locale } = useLocale();
  return (
    <Protected permission="cash.session.read">
      <AppHeader />
      <PageShell eyebrow="CSH-01" title={cashReadMessages[locale].title}>
        <CashSessionList enabled={false} />
      </PageShell>
    </Protected>
  );
}
