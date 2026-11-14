'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { SalesRuntimeWorkspace } from './sales-runtime-workspace';
export default function Page() {
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow="ADM / SALES RUNTIME" title="Aktivasi penjualan usaha">
        <SalesRuntimeWorkspace />
      </PageShell>
    </Protected>
  );
}
