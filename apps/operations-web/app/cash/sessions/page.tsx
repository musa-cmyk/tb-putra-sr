'use client';
import { PageShell } from '@tbpsr/ui';
import Link from 'next/link';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { cashReadMessages } from './cash-session-read-i18n';
import { CashSessionList } from './cash-session-read-workspace';
import { HeaderActions } from '../../components/tidy';

export default function CashSessionsPage() {
  const { locale } = useLocale();
  const { profile } = useSession();
  // CASH-OPEN-01 (Owner 2026-12-16): the opening form had no way in except its address.
  const canOpen = profile?.permissions.includes('cash.session.open') ?? false;
  return (
    <Protected permission="cash.session.read">
      <AppHeader />
      <PageShell
        eyebrow={locale === 'en-US' ? 'Cash and payments' : 'Kas & pembayaran'}
        title={cashReadMessages[locale].title}
      >
        {canOpen ? (
          <HeaderActions>
            <Link className="button-link" href={{ pathname: '/cash/sessions/new' }}>
              {locale === 'en-US' ? 'Open cash drawer' : 'Buka kas'}
            </Link>
          </HeaderActions>
        ) : null}
        <CashSessionList enabled />
      </PageShell>
    </Protected>
  );
}
