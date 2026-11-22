'use client';
import { PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { BankReferenceList } from './bank-reference-workspace';
import { BankCreate } from './bank-create';
import { bankReferenceMessages } from './bank-reference-i18n';
export default function Page() {
  const { locale } = useLocale();
  return (
    <Protected permission="master.bank.read">
      <AppHeader />
      <PageShell eyebrow="MST / Bank references" title={bankReferenceMessages[locale].title}>
        <BankCreate />
        <BankReferenceList enabled />
      </PageShell>
    </Protected>
  );
}
