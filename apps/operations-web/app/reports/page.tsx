'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../components/protected';
import { AppHeader } from '../components/app-header';
import { WarehouseSelect } from '../inventory/stock-lookup';
import { useSession } from '../providers';
import { apiRequest, ApiError } from '../lib/api';
import { withErrorTrace } from '../lib/error-feedback';
import { useStockReportText } from './report-i18n';
import { useLocale } from '../lib/i18n';
interface Definition {
  code: string;
  name: string;
}
interface Job {
  id: string;
  status: string;
  output_available: boolean;
  output_attachment_id: string | null;
  row_count: string | null;
  as_of_at: string;
  generated_at?: string;
  freshness_status?: string;
}
function Workspace() {
  const t = useStockReportText();
  const { formatDateTime } = useLocale();
  const { profile, accessToken } = useSession();
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
  };
  const can = (p: string) => Boolean(profile?.permissions.includes(p));
  const [q, setQ] = useState(''),
    [warehouse, setWarehouse] = useState(''),
    [includeZero, setZero] = useState(false),
    [anomaly, setAnomaly] = useState(false),
    [id, setId] = useState<string | null>(null),
    [failure, setFailure] = useState<{ error: unknown } | null>(null),
    [busy, setBusy] = useState(false);
  const catalog = useQuery({
    queryKey: ['stock-reports', profile?.user.id, profile?.session.context],
    queryFn: () => apiRequest<Definition[]>('/api/v1/reports/catalog', context),
    retry: false,
    gcTime: 0,
  });
  const available =
    !catalog.isFetching &&
    !catalog.isError &&
    catalog.data?.data.some((d) => d.code === 'INVENTORY_STOCK_QUANTITY_V1');
  const job = useQuery({
    queryKey: ['stock-report-job', profile?.user.id, profile?.session.context, id],
    queryFn: () => apiRequest<Job>(`/api/v1/report-jobs/${id}`, context),
    enabled: Boolean(id),
    retry: false,
    gcTime: 0,
    refetchInterval: (query) =>
      ['QUEUED', 'RUNNING'].includes(query.state.data?.data.status ?? '') ? 1500 : false,
  });
  const report = job.isError || job.isFetching ? undefined : job.data?.data;
  const labels: Record<string, string> = {
    QUEUED: t('queued'),
    RUNNING: t('running'),
    COMPLETED: t('completed'),
    FAILED: t('failed'),
  };
  async function action(operation: () => Promise<void>) {
    setBusy(true);
    setFailure(null);
    try {
      await operation();
    } catch (e) {
      setFailure({ error: e });
    } finally {
      setBusy(false);
    }
  }
  async function generate() {
    if (!available || !can('report.generate') || !can('inventory.balance.read')) return;
    await action(async () => {
      const result = await apiRequest<{ id: string }>('/api/v1/report-jobs', {
        ...context,
        method: 'POST',
        csrf: true,
        idempotent: true,
        body: {
          report_code: 'INVENTORY_STOCK_QUANTITY_V1',
          format: 'CSV',
          parameters_json: {
            definition_version: 1,
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(warehouse ? { warehouse_id: warehouse } : {}),
            include_zero: includeZero,
            anomaly_only: anomaly,
          },
        },
      });
      setId(result.data.id);
    });
  }
  async function download() {
    if (!report?.output_available || !report.output_attachment_id || !can('attachment.read'))
      return;
    await action(async () => {
      const instruction = await apiRequest<{ download_url: string }>(
        `/api/v1/attachments/${report.output_attachment_id}/download`,
        context,
      );
      const result = await apiRequest<Blob>(instruction.data.download_url, {
        ...context,
        responseType: 'blob',
      });
      const url = URL.createObjectURL(result.data),
        link = document.createElement('a');
      link.href = url;
      link.download = 'kuantitas-stok-demo.csv';
      link.click();
      URL.revokeObjectURL(url);
    });
  }
  return (
    <PageShell title={t('title')} eyebrow={t('summary')} help={t('limits')}>
      {catalog.isPending ? (
        <p>{t('loadingCatalog')}</p>
      ) : catalog.isError ? (
        <Notice>
          {t('catalogUnavailable')}{' '}
          <Button onClick={() => void catalog.refetch()}>{t('retry')}</Button>
        </Notice>
      ) : !available ? (
        <Notice>{t('unavailable')}</Notice>
      ) : null}
      {failure ? <Notice>{reportError(failure.error, t)}</Notice> : null}
      <form
        className="card form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <Field
          id="stock-report-query"
          label={t('search')}
          value={q}
          maxLength={160}
          onChange={(e) => setQ(e.target.value)}
        />
        <WarehouseSelect any label={t('warehouse')} value={warehouse} onChange={setWarehouse} />
        <div className="check-row wide">
          <label>
            <input
              type="checkbox"
              checked={includeZero}
              onChange={(e) => setZero(e.target.checked)}
            />{' '}
            {t('includeZero')}
          </label>
          <label>
            <input
              type="checkbox"
              checked={anomaly}
              onChange={(e) => setAnomaly(e.target.checked)}
            />{' '}
            {t('anomaly')}
          </label>
        </div>
        <Button
          type="submit"
          disabled={busy || !available || !can('report.generate') || !can('inventory.balance.read')}
        >
          {t('generate')}
        </Button>
      </form>
      {id ? (
        <section className="card stack" aria-label={t('result')}>
          {job.isError ? (
            <Notice>
              {t('jobUnavailable')}{' '}
              <Button onClick={() => void job.refetch()}>{t('checkAgain')}</Button>
            </Notice>
          ) : report ? (
            <>
              <p role="status">{labels[report.status] ?? t('unknownStatus')}</p>
              <p>
                {t('asOf')} {formatDateTime(report.as_of_at)}
              </p>
              {report.generated_at ? (
                <p>
                  {t('generatedAt')} {formatDateTime(report.generated_at)}
                </p>
              ) : null}
              <p>{t('postingSnapshot')}</p>
              {report.row_count !== null ? (
                <p>
                  {report.row_count === '0'
                    ? t('emptyRows')
                    : `${report.row_count} ${t(report.row_count === '1' ? 'row' : 'rows')}`}
                </p>
              ) : null}
              <Button
                onClick={() => void download()}
                disabled={busy || !report.output_available || !can('attachment.read')}
              >
                {t('download')}
              </Button>
            </>
          ) : (
            <p>{t('loadingResult')}</p>
          )}
        </section>
      ) : null}
    </PageShell>
  );
}

function reportError(error: unknown, t: ReturnType<typeof useStockReportText>) {
  if (!(error instanceof ApiError)) return t('actionFailed');
  let message = t('actionFailed');
  if (error.status === 403) message = t('actionForbidden');
  else if (
    error.status === 401 ||
    ['AUTH_SESSION_CHANGED', 'AUTH_CSRF_FAILED'].includes(error.code)
  )
    message = t('sessionExpired');
  else if (error.status === 422) message = t('validation');
  else if (
    error.code === 'STATE_CONFLICT' &&
    error.message === 'Hasil melebihi 100 DATA; persempit filter'
  )
    message = t('rowLimit');
  else if (error.code === 'STATE_CONFLICT' && error.message === 'CSV melampaui batas 1 MiB')
    message = t('byteLimit');
  else if (error.status === 409) message = t('stateConflict');
  else if (error.status === 404) message = t('jobUnavailable');
  return withErrorTrace(message, error);
}
export default function ReportsPage() {
  const { profile } = useSession();
  const identity = JSON.stringify([
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
  ]);
  return (
    <Protected permission="report.read">
      <AppHeader />
      <Workspace key={identity} />
    </Protected>
  );
}
