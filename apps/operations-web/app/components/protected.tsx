'use client';

import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { Notice } from '@tbpsr/ui';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';

export function Protected({ permission, children }: { permission?: string; children: ReactNode }) {
  const router = useRouter();
  const { status, profile } = useSession();
  const { t } = useLocale();
  useEffect(() => {
    if (status === 'anonymous') router.replace('/login');
  }, [router, status]);
  if (status === 'loading' || status === 'anonymous')
    return (
      <div className="loading" role="status">
        {t('checkingSession')}
      </div>
    );
  if (permission && !profile?.permissions.includes(permission)) {
    return (
      <main className="page-shell">
        <Notice kind="error">{t('pageForbidden')}</Notice>
      </main>
    );
  }
  return children;
}
