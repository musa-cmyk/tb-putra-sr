'use client';

import { useQuery } from '@tanstack/react-query';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';

interface NamedItem {
  id: string;
  code: string;
  name: string;
}
interface ContextCombination {
  company_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  counter_id: string | null;
}
interface ContextCatalog {
  companies: NamedItem[];
  branches: NamedItem[];
  warehouses: NamedItem[];
  counters: NamedItem[];
  combinations: ContextCombination[];
}

export default function SelectContextPage() {
  const router = useRouter();
  const { accessToken, profile, setAccessToken } = useSession();
  const { t } = useLocale();
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const contexts = useQuery({
    queryKey: ['contexts', profile?.session.id],
    enabled: Boolean(accessToken && profile),
    queryFn: async () =>
      (await apiRequest<ContextCatalog>('/api/v1/me/contexts', { accessToken: accessToken! })).data,
  });
  const names = useMemo(() => {
    const data = contexts.data;
    return {
      branches: new Map(data?.branches.map((item) => [item.id, item]) ?? []),
      warehouses: new Map(data?.warehouses.map((item) => [item.id, item]) ?? []),
      counters: new Map(data?.counters.map((item) => [item.id, item]) ?? []),
    };
  }, [contexts.data]);

  async function select() {
    const choice = contexts.data?.combinations[selectedIndex];
    if (!choice || !accessToken || !profile) return;
    setSaving(true);
    setFailure(null);
    try {
      const response = await apiRequest<{ access_token: string }>('/api/v1/me/context', {
        method: 'POST',
        accessToken,
        idempotent: true,
        expectedVersion: profile.session.version_no,
        body: { ...choice, expected_version: profile.session.version_no },
      });
      await setAccessToken(response.data.access_token);
      router.replace('/');
    } catch (error) {
      setFailure(
        error instanceof ApiError
          ? `${error.message}${error.requestId ? ` (Request ID: ${error.requestId})` : ''}`
          : t('contextFailed'),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Protected>
      <AppHeader />
      <PageShell
        eyebrow="CTX-01"
        title={t('chooseContext')}
        actions={
          <Button
            type="button"
            disabled={saving || !contexts.data?.combinations.length}
            onClick={() => {
              void select();
            }}
          >
            {saving ? t('applying') : t('continue')}
          </Button>
        }
      >
        {failure ? <Notice kind="error">{failure}</Notice> : null}
        {contexts.isLoading ? (
          <div className="loading" role="status">
            {t('loadingContexts')}
          </div>
        ) : null}
        {contexts.isError ? <Notice kind="error">{t('contextsUnavailable')}</Notice> : null}
        {contexts.data?.combinations.length === 0 ? <Notice>{t('noContexts')}</Notice> : null}
        {contexts.data?.combinations.length ? (
          <fieldset className="stack card">
            <legend>
              <strong>{t('allowedCombinations')}</strong>
            </legend>
            {contexts.data.combinations.map((item, index) => (
              <label
                key={`${item.company_id}:${item.branch_id ?? ''}:${item.warehouse_id ?? ''}:${item.counter_id ?? ''}`}
                className="card"
                style={{ display: 'flex', gap: '.75rem', alignItems: 'start' }}
              >
                <input
                  style={{ width: 22, minHeight: 22 }}
                  type="radio"
                  name="context"
                  checked={selectedIndex === index}
                  onChange={() => setSelectedIndex(index)}
                />
                <span>
                  <strong>
                    {item.branch_id
                      ? (names.branches.get(item.branch_id)?.name ?? t('branch'))
                      : contexts.data.companies[0]?.name}
                  </strong>
                  <br />
                  <span className="muted">
                    {item.warehouse_id
                      ? names.warehouses.get(item.warehouse_id)?.name
                      : t('withoutWarehouse')}{' '}
                    ·{' '}
                    {item.counter_id
                      ? names.counters.get(item.counter_id)?.name
                      : t('withoutCounter')}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
      </PageShell>
    </Protected>
  );
}
