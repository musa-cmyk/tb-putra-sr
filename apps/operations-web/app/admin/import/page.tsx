'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { ImportWorkspace } from './import-workspace';

export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected permission="migration.read">
      <AppHeader />
      <PageShell
        eyebrow={locale === 'en-US' ? 'Store setup' : 'Pengaturan toko'}
        title={locale === 'en-US' ? 'Import old data' : 'Impor data lama'}
      >
        <ImportWorkspace />
      </PageShell>
    </Protected>
  );
}
