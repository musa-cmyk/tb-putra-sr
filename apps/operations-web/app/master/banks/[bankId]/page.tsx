'use client';
import { useParams } from 'next/navigation';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { BankReferenceDetail } from '../bank-reference-workspace';
import { bankReferenceMessages } from '../bank-reference-i18n';
export default function Page() {
  const { bankId } = useParams<{ bankId: string }>(),
    { locale } = useLocale();
  return (
    <Protected permission="master.bank.read">
      <AppHeader />
      <PageShell eyebrow="MST / Bank references" title={bankReferenceMessages[locale].detailTitle}>
        <BankReferenceDetail id={bankId} enabled={false} />
      </PageShell>
    </Protected>
  );
}
