'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import {
  updateEmployeeMetadata,
  type EmployeeRecord,
  type EmployeeCreated,
  type EmployeeMetadataIntent,
} from './employee-api';
import { employeeMessages } from './employee-i18n';
import { IconButton, PageHelp } from '../../components/tidy';

function draftOf(r: EmployeeRecord) {
  return {
    employee_no: r.employee_no,
    full_name: r.full_name,
    phone: r.phone ?? '',
    job_title: r.job_title ?? '',
  };
}
type Draft = ReturnType<typeof draftOf>;
const normalized = (d: Draft) => ({
  employee_no: d.employee_no.normalize('NFC').trim(),
  full_name: d.full_name.normalize('NFC').trim(),
  phone: d.phone.normalize('NFC').trim() || null,
  job_title: d.job_title.normalize('NFC').trim() || null,
});

export function EmployeeMetadataPage({ id }: { id: string }) {
  const { profile } = useSession();
  const boundary = JSON.stringify([
    profile?.user.id,
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
    profile?.roles,
    profile?.effective_scopes,
  ]);
  return (
    <Protected permission="admin.employee.read">
      <AppHeader />
      <EmployeeMetadataEntry key={`${boundary}:${id}`} id={id} boundary={boundary} />
    </Protected>
  );
}
function EmployeeMetadataEntry({ id, boundary }: { id: string; boundary: string }) {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = employeeMessages[locale];
  const client = useQueryClient();
  const [visit] = useState(() => crypto.randomUUID());
  const enabled = Boolean(
    accessToken &&
    profile?.session.context.company_id &&
    profile.permissions.includes('admin.employee.read') &&
    profile.permissions.includes('admin.employee.update'),
  );
  const valid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
    id,
  );
  const context = {
    accessToken: accessToken!,
    companyId: profile?.session.context.company_id as string,
  };
  const load = () =>
    apiRequest<EmployeeRecord>(`/api/v1/employees/${encodeURIComponent(id)}`, context).then(
      (r) => r.data,
    );
  const query = useQuery({
    queryKey: ['employee-metadata-entry', boundary, id, visit],
    enabled: enabled && valid,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
    gcTime: 0,
    queryFn: load,
  });
  const forbidden =
    query.error instanceof ApiError && ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(query.error.code);
  return (
    <PageShell eyebrow="ADM-02 / Employees" title={t.editTitle}>
      {!enabled ? <Notice kind="error">{t.forbidden}</Notice> : null}
      {!valid ? <Notice>{t.missing}</Notice> : null}
      {query.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {query.isError ? (
        <Notice kind="error">
          {forbidden
            ? t.forbidden
            : query.error instanceof ApiError && query.error.status === 404
              ? t.missing
              : t.unavailable}
        </Notice>
      ) : null}
      {query.data ? (
        <EmployeeMetadataEditor
          employee={query.data}
          permitted={enabled && !query.isError}
          reload={load}
          onSaved={() => {
            void client.invalidateQueries({ queryKey: ['employees'] });
            void client.invalidateQueries({ queryKey: ['employee-detail'] });
          }}
        />
      ) : enabled && valid && query.isError && !forbidden ? (
        <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {t.retry}
        </button>
      ) : null}
    </PageShell>
  );
}

export function EmployeeMetadataEditor({
  employee,
  reload,
  onSaved,
  permitted = true,
}: {
  employee: EmployeeRecord;
  reload: () => Promise<EmployeeRecord>;
  onSaved: (receipt: EmployeeCreated) => void;
  permitted?: boolean;
}) {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = employeeMessages[locale];
  const [base, setBase] = useState(employee),
    [draft, setDraft] = useState(() => draftOf(employee));
  const [intent, setIntent] = useState<EmployeeMetadataIntent | null>(null);
  const [mode, setMode] = useState<
    | 'idle'
    | 'pending'
    | 'unknown'
    | 'conflict'
    | 'review'
    | 'success'
    | 'error'
    | 'duplicate'
    | 'approval'
  >('idle');
  const [receipt, setReceipt] = useState<EmployeeCreated | null>(null),
    [requestId, setRequestId] = useState<string | undefined>();
  const [readBusy, setReadBusy] = useState(false),
    [reloadError, setReloadError] = useState(false),
    [invalidSnapshot, setInvalidSnapshot] = useState(false),
    [lost, setLost] = useState(false);
  const mutex = useRef(false);
  const authorized =
    permitted &&
    !lost &&
    Boolean(
      accessToken &&
      profile?.session.context.company_id &&
      profile.permissions.includes('admin.employee.read') &&
      profile.permissions.includes('admin.employee.update'),
    );
  const locked = mode === 'pending' || mode === 'unknown' || readBusy;
  const newer = employee.version_no > base.version_no;
  const dirty = JSON.stringify(normalized(draft)) !== JSON.stringify(normalized(draftOf(base)));
  const canSave =
    authorized &&
    !mutex.current &&
    (mode === 'unknown' ||
      (!newer &&
        !invalidSnapshot &&
        base.version_no < 2147483647 &&
        mode !== 'conflict' &&
        mode !== 'success' &&
        dirty));
  async function submit() {
    if (mutex.current || !canSave) return;
    const command =
      intent ??
      Object.freeze({
        key: crypto.randomUUID(),
        body: Object.freeze({ ...normalized(draft), expected_version: base.version_no }),
      });
    setIntent(command);
    mutex.current = true;
    setMode('pending');
    setRequestId(undefined);
    let result: EmployeeCreated;
    try {
      const response = await updateEmployeeMetadata(
        { accessToken: accessToken!, companyId: profile!.session.context.company_id },
        base.id,
        command,
      );
      if (
        response.data.id.toLowerCase() !== base.id.toLowerCase() ||
        response.data.version_no !== command.body.expected_version + 1 ||
        response.data.employee_no !== command.body.employee_no
      )
        throw new Error('Receipt binding is unavailable');
      result = response.data;
    } catch (error) {
      setRequestId(error instanceof ApiError ? error.requestId : undefined);
      if (
        error instanceof ApiError &&
        ([
          'FORBIDDEN',
          'SCOPE_FORBIDDEN',
          'AUTH_SESSION_REVOKED',
          'AUTHENTICATION_REQUIRED',
        ].includes(error.code) ||
          error.status === 404 ||
          error.status === 401)
      ) {
        setLost(true);
        return;
      }
      if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500) {
        setMode('unknown');
        return;
      }
      setIntent(null);
      setMode(
        error.code === 'VERSION_CONFLICT'
          ? 'conflict'
          : error.fieldErrors.some((f) => f.code === 'APPROVAL_REQUIRED')
            ? 'approval'
            : error.fieldErrors.some((f) => f.field === 'employee_no' && f.code === 'NOT_AVAILABLE')
              ? 'duplicate'
              : 'error',
      );
      return;
    } finally {
      mutex.current = false;
    }
    setReceipt(result);
    setMode('success');
    onSaved(result);
  }
  async function refresh() {
    if (mutex.current || locked || !authorized) return;
    mutex.current = true;
    setReadBusy(true);
    setReloadError(false);
    setRequestId(undefined);
    try {
      const latest = await reload();
      if (
        latest.id.toLowerCase() !== base.id.toLowerCase() ||
        !Number.isInteger(latest.version_no) ||
        latest.version_no < base.version_no
      ) {
        setInvalidSnapshot(true);
        return;
      }
      setBase(latest);
      setIntent(null);
      setInvalidSnapshot(false);
      setMode('review');
      // Proposed values deliberately survive conflict reload; adopting reference values is explicit.
    } catch (error) {
      setRequestId(error instanceof ApiError ? error.requestId : undefined);
      if (error instanceof ApiError && [401, 403, 404].includes(error.status ?? 0)) setLost(true);
      else setReloadError(true);
    } finally {
      mutex.current = false;
      setReadBusy(false);
    }
  }
  if (!authorized)
    return (
      <Notice kind="error">
        {t.forbidden}
        {requestId ? <p>Request ID: {requestId}</p> : null}
      </Notice>
    );
  const message =
    mode === 'conflict'
      ? t.conflict
      : mode === 'review'
        ? t.review
        : mode === 'duplicate'
          ? t.duplicate
          : mode === 'approval'
            ? t.approval
            : mode === 'error'
              ? t.error
              : null;
  return (
    <section className="card stack">
      <PageHelp>{t.editNotice}</PageHelp>
      <p>
        {t.reference}: {base.version_no} — {base.employee_no} — {base.full_name}
      </p>
      <dl aria-label={t.reference}>
        {(
          [
            [t.number, base.employee_no],
            [t.name, base.full_name],
            [t.phone, base.phone ?? '—'],
            [t.job, base.job_title ?? '—'],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {newer && mode !== 'unknown' && mode !== 'pending' ? <Notice>{t.stale}</Notice> : null}
      <form
        aria-label={t.editTitle}
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={locked || mode === 'success'} className="approval-filter-grid">
          {(
            [
              ['employee_no', t.number, 32, true],
              ['full_name', t.name, 160, true],
              ['phone', t.phone, 32, false],
              ['job_title', t.job, 96, false],
            ] as const
          ).map(([key, label, max, required]) => (
            <div className="field" key={key}>
              <label htmlFor={`employee-edit-${key}`}>{label}</label>
              <input
                id={`employee-edit-${key}`}
                required={required}
                maxLength={max}
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </div>
          ))}
        </fieldset>
        <button type="submit" disabled={!canSave || mode === 'pending' || readBusy}>
          {mode === 'pending' ? t.saving : mode === 'unknown' ? t.retrySame : t.save}
        </button>
      </form>
      {mode === 'unknown' ? (
        <Notice>
          <span role="status">{t.unknown}</span>
        </Notice>
      ) : null}
      {message ? (
        <Notice>
          <span role="status">{message}</span>
        </Notice>
      ) : null}
      {receipt && mode === 'success' ? (
        <Notice>
          <span role="status">
            {t.saved} {receipt.version_no}
          </span>
        </Notice>
      ) : null}
      {invalidSnapshot ? (
        <Notice kind="error">{t.invalidSnapshot}</Notice>
      ) : reloadError ? (
        <Notice kind="error">{t.unavailable}</Notice>
      ) : null}
      {requestId ? <p className="mono">Request ID: {requestId}</p> : null}
      <div className="page-actions">
        <IconButton
          icon="refresh"
          label={t.reload}
          disabled={locked}
          onClick={() => void refresh()}
        />
        <button
          type="button"
          className="secondary"
          disabled={locked || newer || invalidSnapshot || mode === 'conflict' || mode === 'success'}
          onClick={() => {
            setDraft(draftOf(base));
            setIntent(null);
            setMode('idle');
          }}
        >
          {t.adopt}
        </button>
        {locked ? <span>{t.leaveBlocked}</span> : <a href="/admin/employees">{t.back}</a>}
      </div>
    </section>
  );
}
