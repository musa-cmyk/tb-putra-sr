'use client';

import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';

interface AuditRow {
  id: string;
  occurred_at: string;
  actor_type: string;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  request_id: string | null;
}

export default function AuditPage() {
  const { accessToken, profile } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const audit = useQuery({
    queryKey: ['audit', companyId],
    enabled: Boolean(accessToken && companyId),
    queryFn: async () =>
      (
        await apiRequest<AuditRow[]>('/api/v1/audit-logs?limit=50', {
          accessToken: accessToken!,
          companyId: companyId!,
        })
      ).data,
  });
  return (
    <Protected permission="audit.read">
      <AppHeader />
      <PageShell eyebrow="CTL-07 / AUD-01" title={t('auditTrail')}>
        <p className="muted">{t('auditImmutable')}</p>
        {audit.isLoading ? (
          <div className="loading" role="status">
            {t('loadingAudit')}
          </div>
        ) : null}
        {audit.isError ? <Notice kind="error">{t('auditUnavailable')}</Notice> : null}
        {audit.data?.length === 0 ? <Notice>{t('auditEmpty')}</Notice> : null}
        {audit.data?.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('time')}</th>
                  <th>{t('action')}</th>
                  <th>{t('entity')}</th>
                  <th>{t('actor')}</th>
                  <th>Request ID</th>
                </tr>
              </thead>
              <tbody>
                {audit.data.map((row) => (
                  <tr key={row.id}>
                    <td>{formatDateTime(row.occurred_at, 'medium')}</td>
                    <td className="mono">{row.action}</td>
                    <td>
                      {row.entity_type}
                      <br />
                      <span className="mono muted">{row.entity_id}</span>
                    </td>
                    <td>
                      {row.actor_type}
                      <br />
                      <span className="mono muted">{row.actor_user_id ?? 'SYSTEM'}</span>
                    </td>
                    <td className="mono">{row.request_id ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </PageShell>
    </Protected>
  );
}
