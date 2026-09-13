'use client';

import Link from 'next/link';
import { PageShell, StatusBadge } from '@tbpsr/ui';
import { AppHeader } from './components/app-header';
import { Protected } from './components/protected';
import { useLocale } from './lib/i18n';
import { useSession } from './providers';

export default function HomePage() {
  const { profile } = useSession();
  const { t } = useLocale();
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow="F0-A secure spine" title={t('spineTitle')}>
        <div className="three-grid">
          <section className="card stack">
            <h2>{t('identity')}</h2>
            <p>
              <strong>{profile?.user.username}</strong>
            </p>
            <StatusBadge>{profile?.user.account_status}</StatusBadge>
          </section>
          <section className="card stack">
            <h2>{t('session')}</h2>
            <p>
              MFA: <strong>{profile?.session.mfa_level}</strong>
            </p>
            <p className="muted mono">{profile?.session.id}</p>
          </section>
          <section className="card stack">
            <h2>{t('context')}</h2>
            <p>
              {profile?.session.context.branch_id
                ? t('contextActiveBranch')
                : t('contextActiveCompany')}
            </p>
            <Link href="/select-context">{t('chooseOperationalContext')}</Link>
          </section>
        </div>
        <section className="card stack" style={{ marginTop: '1rem' }}>
          <h2>{t('activeSliceBoundary')}</h2>
          <p>{t('activeSliceDescription')}</p>
        </section>
      </PageShell>
    </Protected>
  );
}
