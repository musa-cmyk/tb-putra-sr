'use client';
import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { cashReadMessages } from '../cash-session-read-i18n';
import { CashSessionDetail } from '../cash-session-read-workspace';

function DetailRoute() {
  const params = useParams<{ sessionId: string }>();
  const { locale } = useLocale();
  return (
    <PageShell eyebrow="CSH-01" title={cashReadMessages[locale].detailTitle}>
      <CashSessionDetail
        id={typeof params.sessionId === 'string' ? params.sessionId : ''}
        enabled={false}
      />
    </PageShell>
  );
}
export default function CashSessionDetailPage() {
  const { locale } = useLocale();
  return (
    <Protected permission="cash.session.read">
      <AppHeader />
      <Suspense fallback={<p role="status">{cashReadMessages[locale].loading}</p>}>
        <DetailRoute />
      </Suspense>
    </Protected>
  );
}
