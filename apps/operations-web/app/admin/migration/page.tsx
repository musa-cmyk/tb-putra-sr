'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { apiRequest, ApiError } from '../../lib/api';
import { useSession } from '../../providers';
import { withErrorTrace } from '../../lib/error-feedback';
import { useMigrationText } from './migration-i18n';
import { IconButton } from '../../components/tidy';

interface Batch {
  id: string;
  status: string;
  version_no: number;
  created_by: string;
  file_id: string | null;
  approval_request_id: string | null;
  summary: Record<string, unknown>;
}
interface Preview extends Batch {
  rows: {
    row_ref: string;
    entity_type: string;
    source_record_id: string;
    normalized: Record<string, unknown>;
    validation_status: string;
    issues: string[];
    target_id: string | null;
  }[];
}
interface Report {
  id: string;
  status: string;
  output_attachment_id: string | null;
}
const displayText = (value: unknown) => (typeof value === 'string' ? value : '');

function Workspace({ identity }: { identity: string }) {
  const t = useMigrationText();
  const labels: Record<string, string> = {
    DRAFT: t('draft'),
    FILE_UPLOADED: t('uploaded'),
    MAPPED: t('mapped'),
    VALIDATING: t('validating'),
    VALIDATED: t('validated'),
    NEEDS_REVIEW: t('needsReview'),
    APPROVED: t('approved'),
    COMMITTING: t('committing'),
    COMMITTED: t('committed'),
    RECONCILING: t('reconciling'),
    RECONCILED: t('reconciled'),
    FAILED: t('failed'),
    CANCELLED: t('cancelled'),
    SUPERSEDED: t('superseded'),
  };
  const { profile, accessToken } = useSession();
  const queryClient = useQueryClient();
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
  };
  const can = (code: string) => Boolean(profile?.permissions.includes(code));
  const [selected, setSelected] = useState<string | null>(null);
  const [source, setSource] = useState<File | null>(null);
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | null>(null);
  const batches = useQuery({
    queryKey: ['migration', identity],
    queryFn: () => apiRequest<Batch[]>('/api/v1/migration-batches', context),
  });
  const preview = useQuery({
    queryKey: ['migration', identity, selected],
    enabled: Boolean(selected),
    queryFn: () => apiRequest<Preview>(`/api/v1/migration-batches/${selected}/preview`, context),
    refetchInterval: (query) => (query.state.data?.data.status === 'VALIDATING' ? 1500 : false),
  });
  const report = useQuery({
    queryKey: ['migration-report', identity, job],
    enabled: Boolean(job),
    queryFn: () => apiRequest<Report>(`/api/v1/report-jobs/${job}`, context),
    refetchInterval: (query) =>
      ['QUEUED', 'RUNNING'].includes(query.state.data?.data.status ?? '') ? 1500 : false,
  });
  const batch = preview.data?.data;
  async function action(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await operation();
      await queryClient.invalidateQueries({ queryKey: ['migration', identity] });
    } catch (error) {
      setFailure({ error });
    } finally {
      setBusy(false);
    }
  }
  const post = <T,>(path: string, body: unknown) =>
    apiRequest<T>(path, { ...context, method: 'POST', body, idempotent: true, csrf: true });
  async function command(name: string, extra: Record<string, unknown> = {}) {
    if (!batch) return;
    await post(`/api/v1/migration-batches/${batch.id}/${name}`, {
      expected_version: batch.version_no,
      ...extra,
    });
  }
  async function upload() {
    if (!source || !batch) return;
    if (!/\.json$/i.test(source.name) || source.size < 1 || source.size > 1048576)
      throw new Error('Pilih file JSON berukuran 1 byte sampai 1 MiB.');
    // Bytes tidak diparse di browser sebelum scan server.
    const bytes = await source.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('');
    const intent = await post<{ id: string; upload_url: string }>(
      `/api/v1/migration-batches/${batch.id}/files`,
      {
        expected_version: batch.version_no,
        file_name: source.name,
        mime_type: 'application/json',
        classification: 'DEMO_INTERNAL',
        byte_size: bytes.byteLength,
        sha256: hash,
      },
    );
    await apiRequest(intent.data.upload_url, {
      ...context,
      method: 'PUT',
      rawBody: bytes,
      csrf: true,
    });
    await post('/api/v1/attachments/complete', { file_id: intent.data.id });
    setSource(null);
  }
  async function download(id: string) {
    const instruction = await apiRequest<{ download_url: string }>(
      `/api/v1/attachments/${id}/download`,
      context,
    );
    const result = await apiRequest<Blob>(instruction.data.download_url, {
      ...context,
      responseType: 'blob',
    });
    const url = URL.createObjectURL(result.data),
      link = document.createElement('a');
    link.href = url;
    link.download = 'hasil-impor-demo.csv';
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <>
      <AppHeader />
      <PageShell eyebrow={t('eyebrow')} title={t('title')} help={t('guidance')}>
        {(failure || batches.isError || preview.isError) && (
          <Notice kind="error">
            {failure ? migrationError(failure.error, t) : t('unavailable')}
          </Notice>
        )}
        <div className="page-actions">
          <Button
            disabled={busy || !can('migration.manage')}
            onClick={() =>
              void action(async () => {
                const created = await post<Batch>('/api/v1/migration-batches', {
                  source_system: 'DEMO',
                  source_version: '1',
                  import_type: 'PRODUCT_SKU',
                });
                setSelected(created.data.id);
                setJob(null);
              })
            }
          >
            {t('create')}
          </Button>
          <IconButton
            icon="refresh"
            label={t('reload')}
            disabled={busy}
            onClick={() =>
              void action(async () => {
                await batches.refetch();
                if (selected) await preview.refetch();
              })
            }
          />
        </div>
        <div className="field">
          <label htmlFor="demo-batch">{t('batch')}</label>
          <select
            id="demo-batch"
            value={selected ?? ''}
            disabled={busy}
            onChange={(event) => {
              setSelected(event.target.value || null);
              setJob(null);
              setSource(null);
            }}
          >
            <option value="">{t('selectBatch')}</option>
            {batches.data?.data.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id.slice(0, 8)} -{' '}
                {labels[item.id === batch?.id ? batch.status : item.status] ?? item.status}
              </option>
            ))}
          </select>
        </div>
        {batch && !preview.isError && (
          <section aria-label={t('detail')} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <h2>{labels[batch.status] ?? batch.status}</h2>
            <p>
              {t('version')} {batch.version_no} · {t('batchWord')} {batch.id}
            </p>
            {can('migration.manage') &&
              ['DRAFT', 'FILE_UPLOADED', 'MAPPED', 'FAILED'].includes(batch.status) && (
                <div>
                  <Field
                    id="demo-source"
                    label={t('file')}
                    type="file"
                    accept=".json,application/json"
                    disabled={busy}
                    onChange={(event) => setSource(event.target.files?.[0] ?? null)}
                  />
                  <Button disabled={busy || !source} onClick={() => void action(upload)}>
                    {t('upload')}
                  </Button>
                  <Button
                    disabled={busy || !batch.file_id}
                    onClick={() =>
                      void action(() =>
                        command('map', { profile: 'DEMO_PRODUCT_SKU_JSON_v1', mapping_version: 1 }),
                      )
                    }
                  >
                    {t('map')}
                  </Button>
                </div>
              )}
            {can('migration.validate') && ['MAPPED', 'FAILED'].includes(batch.status) && (
              <Button disabled={busy} onClick={() => void action(() => command('validate'))}>
                {t('validate')}
              </Button>
            )}
            {can('attachment.create') && batch.status === 'FILE_UPLOADED' && batch.file_id && (
              <Button
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    await post('/api/v1/attachments/complete', { file_id: batch.file_id });
                  })
                }
              >
                {t('checkFile')}
              </Button>
            )}
            {batch.status === 'VALIDATING' && <p role="status">{t('validatingSource')}</p>}
            {batch.approval_request_id && (
              <p>
                <Link
                  className="button-link secondary-link"
                  href={`/approvals/${batch.approval_request_id}` as Route}
                >
                  {t('approval')}
                </Link>
              </p>
            )}
            {can('migration.commit') && batch.status === 'APPROVED' && (
              <Button disabled={busy} onClick={() => void action(() => command('commit'))}>
                {t('commit')}
              </Button>
            )}
            {can('reconciliation.run') && batch.status === 'COMMITTED' && (
              <Button disabled={busy} onClick={() => void action(() => command('reconcile'))}>
                {t('reconcile')}
              </Button>
            )}
            {Boolean(batch.summary.reconciliation) && (
              <Notice>{JSON.stringify(batch.summary.reconciliation)}</Notice>
            )}
            <div
              className="table-scroll"
              role="region"
              aria-label={t('rows')}
              tabIndex={0}
              style={{ overflowX: 'auto', maxWidth: '100%' }}
            >
              <table style={{ minWidth: 600, overflowWrap: 'normal' }}>
                <caption>{t('preview')}</caption>
                <thead>
                  <tr>
                    <th>{t('source')}</th>
                    <th>{t('type')}</th>
                    <th>{t('codeName')}</th>
                    <th>{t('result')}</th>
                    <th>{t('issues')}</th>
                  </tr>
                </thead>
                <tbody>
                  {batch.rows.map((row) => (
                    <tr key={row.row_ref}>
                      <td>{row.source_record_id}</td>
                      <td>{row.entity_type === 'product' ? t('product') : t('sku')}</td>
                      <td>
                        {displayText(row.normalized.code ?? row.normalized.sku)}{' '}
                        {displayText(row.normalized.name)}
                      </td>
                      <td>
                        {row.validation_status === 'VALID'
                          ? t('valid')
                          : row.validation_status === 'ERROR'
                            ? t('needsCorrection')
                            : row.validation_status}
                      </td>
                      <td>{row.issues.join(', ') || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {can('report.generate') &&
              ['VALIDATED', 'NEEDS_REVIEW', 'APPROVED', 'COMMITTED', 'RECONCILED'].includes(
                batch.status,
              ) && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      const receipt = await post<Report>('/api/v1/report-jobs', {
                        report_code: 'MIGRATION_DEMO_PRODUCT_SKU_V1',
                        format: 'CSV',
                        parameters_json: {
                          batch_id: batch.id,
                          expected_version: batch.version_no,
                          definition_version: 1,
                        },
                      });
                      setJob(receipt.data.id);
                    })
                  }
                >
                  {t('generateReport')}
                </Button>
              )}
            {report.data?.data.status === 'FAILED' && (
              <Notice kind="error">{t('reportFailed')}</Notice>
            )}
            {report.data?.data.output_attachment_id && (
              <Button
                disabled={busy}
                onClick={() => void action(() => download(report.data.data.output_attachment_id!))}
              >
                {t('download')}
              </Button>
            )}
          </section>
        )}
      </PageShell>
    </>
  );
}
function migrationError(error: unknown, t: ReturnType<typeof useMigrationText>) {
  if (!(error instanceof ApiError)) {
    return error instanceof Error &&
      error.message === 'Pilih file JSON berukuran 1 byte sampai 1 MiB.'
      ? t('fileInvalid')
      : t('actionFailed');
  }
  let message = t('actionFailed');
  if (error.status === 422) message = t('validationError');
  else if (error.status === 403) message = t('actionForbidden');
  else if (
    error.status === 401 ||
    ['AUTH_SESSION_CHANGED', 'AUTH_CSRF_FAILED'].includes(error.code)
  )
    message = t('sessionExpired');
  else if (error.status === 409) message = t('conflict');
  else if (error.status === 404) message = t('unavailable');
  return withErrorTrace(message, error);
}
export default function Page() {
  const { profile } = useSession();
  const identity = JSON.stringify([
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
  ]);
  return (
    <Protected permission="migration.read">
      <Workspace key={identity} identity={identity} />
    </Protected>
  );
}
