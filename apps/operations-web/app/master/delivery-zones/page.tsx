'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { DeliveryZoneWorkspace } from './delivery-zone-workspace';

export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected permission="master.delivery_zone.read">
      <AppHeader />
      <PageShell
        eyebrow={locale === 'en-US' ? 'Store setup' : 'Pengaturan toko'}
        title={locale === 'en-US' ? 'Delivery fee zones' : 'Zona ongkir'}
      >
        <DeliveryZoneWorkspace />
      </PageShell>
    </Protected>
  );
}
