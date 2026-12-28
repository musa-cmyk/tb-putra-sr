'use client';

import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { auditEntityMessages, auditEntityTarget } from './audit-entity-target';
import { IconButton, ShortId } from '../../components/tidy';
import { usePlaceNames } from '../../lib/place-names';
import { Icon } from '../../components/icons';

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

const emptyFilters = { action: '', entity_type: '', entity_id: '', actor_user_id: '' };
const filterFields = [
  ['action', 'auditActionFilter', false],
  ['entity_type', 'auditEntityTypeFilter', false],
  ['entity_id', 'auditEntityIdFilter', true],
  ['actor_user_id', 'auditActorFilter', true],
] as const;

export default function AuditPage() {
  const { profile } = useSession();
  const scope = JSON.stringify([
    profile?.user.id,
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
    profile?.roles,
    profile?.effective_scopes,
  ]);
  return (
    <Protected permission="audit.read">
      <AppHeader />
      <AuditWorkspace key={scope} scope={scope} />
    </Protected>
  );
}

function AuditWorkspace({ scope }: { scope: string }) {
  const { accessToken, profile } = useSession();
  const { t, formatDateTime, locale } = useLocale();
  const places = usePlaceNames(true, { places: false });
  const entityText = auditEntityMessages(locale);
  const companyId = profile?.session.context.company_id;
  const canRead = Boolean(profile?.permissions.includes('audit.read'));
  const [draft, setDraft] = useState({ ...emptyFilters });
  const [view, setView] = useState({ filters: { ...emptyFilters }, cursors: [] as string[] });
  const cursor = view.cursors.at(-1);
  const params = new URLSearchParams({ limit: '50' });
  for (const [field, value] of Object.entries(view.filters)) if (value) params.set(field, value);
  if (cursor) params.set('cursor', cursor);
  const path = `/api/v1/audit-logs?${params.toString()}`;
  const audit = useQuery({
    queryKey: ['audit', companyId, scope, path],
    enabled: Boolean(accessToken && companyId && canRead),
    queryFn: async () => {
      const response = await apiRequest<AuditRow[]>(path, {
        accessToken: accessToken!,
        companyId: companyId!,
      });
      return { items: response.data, nextCursor: response.meta.next_cursor ?? null };
    },
  });
  const rows = canRead && !audit.isError ? audit.data?.items : undefined;
  const nextCursor = audit.data?.nextCursor;
  const forbidden =
    audit.error instanceof ApiError && ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(audit.error.code);
  const pagingDisabled = !canRead || audit.isFetching || audit.isError;
  const filtered = Object.values(view.filters).some(Boolean);
  return (
    <PageShell eyebrow="CTL-07 / AUD-01" title={t('auditTrail')} help={t('auditImmutable')}>
      <form
        className="card filter-form"
        aria-label={t('auditFilters')}
        onSubmit={(event) => {
          event.preventDefault();
          setView({
            filters: {
              action: draft.action.trim(),
              entity_type: draft.entity_type.trim(),
              entity_id: draft.entity_id.trim(),
              actor_user_id: draft.actor_user_id.trim(),
            },
            cursors: [],
          });
        }}
      >
        <div className="approval-filter-grid">
          {filterFields.map(([field, label, uuid]) => (
            <div className="field" key={field}>
              <label htmlFor={`audit-${field}`}>{t(label)}</label>
              <input
                id={`audit-${field}`}
                value={draft[field]}
                maxLength={uuid ? 36 : 64}
                {...(uuid
                  ? {
                      pattern:
                        '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}',
                    }
                  : {})}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, [field]: event.target.value }))
                }
              />
            </div>
          ))}
        </div>
        <div className="filter-actions">
          <IconButton icon="search" tone="primary" label={t('auditApply')} type="submit" />
          <IconButton
            icon="close"
            label={t('auditClear')}
            onClick={() => {
              setDraft({ ...emptyFilters });
              setView({ filters: { ...emptyFilters }, cursors: [] });
            }}
          />
        </div>
      </form>
      {audit.isFetching ? (
        <div className="loading" role="status">
          {t('loadingAudit')}
        </div>
      ) : null}
      {audit.isError ? (
        <Notice kind="error">
          <span>{t(forbidden ? 'auditForbidden' : 'auditUnavailable')}</span>{' '}
          {!forbidden ? (
            <button
              type="button"
              className="secondary inline-action"
              disabled={audit.isFetching}
              onClick={() => void audit.refetch()}
            >
              {t('auditRetry')}
            </button>
          ) : null}
        </Notice>
      ) : null}
      {rows?.length === 0 ? (
        <Notice>{t(filtered ? 'auditFilteredEmpty' : 'auditEmpty')}</Notice>
      ) : null}
      {rows?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('time')}</th>
                <th>{t('action')}</th>
                <th>{t('entity')}</th>
                <th>{entityText.column}</th>
                <th>{t('actor')}</th>
                <th>Request ID</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="nowrap">{formatDateTime(row.occurred_at, 'medium')}</td>
                  <td>{row.action}</td>
                  <td>
                    {row.entity_type} {row.entity_id ? <ShortId value={row.entity_id} /> : null}
                  </td>
                  <td>
                    <AuditEntityLink
                      row={row}
                      permissions={profile?.permissions ?? []}
                      locale={locale}
                    />
                  </td>
                  <td>
                    {row.actor_user_id
                      ? (places.person(row.actor_user_id) ?? <ShortId value={row.actor_user_id} />)
                      : 'SYSTEM'}
                  </td>
                  <td className="mono">
                    <AuditRequestId key={row.request_id ?? ''} requestId={row.request_id} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <nav className="page-actions" aria-label={t('auditPagination')}>
        <IconButton
          icon="back"
          label={t('auditPrevious')}
          disabled={pagingDisabled || view.cursors.length === 0}
          onClick={() =>
            setView((current) => ({ ...current, cursors: current.cursors.slice(0, -1) }))
          }
        />
        <span>
          {t('auditPage')} {view.cursors.length + 1}
        </span>
        <IconButton
          icon="next"
          label={t('auditNext')}
          disabled={pagingDisabled || !nextCursor || nextCursor === cursor}
          onClick={() => {
            if (!pagingDisabled && nextCursor && nextCursor !== cursor)
              setView((current) => ({ ...current, cursors: [...current.cursors, nextCursor] }));
          }}
        />
      </nav>
    </PageShell>
  );
}

function AuditEntityLink({
  row,
  permissions,
  locale,
}: {
  row: AuditRow;
  permissions: readonly string[];
  locale: Parameters<typeof auditEntityMessages>[0];
}) {
  const target = auditEntityTarget(row.entity_type, row.entity_id, permissions);
  const text = auditEntityMessages(locale);
  return target ? (
    <a
      href={target}
      target="_blank"
      rel="noopener noreferrer"
      className="icon-button secondary"
      aria-label={`${text.open}: ${row.entity_type} ${row.entity_id}`}
      data-tip={text.open}
    >
      <Icon name="open" size={18} />
    </a>
  ) : (
    <span className="muted">{text.unavailable}</span>
  );
}

function AuditRequestId({ requestId }: { requestId: AuditRow['request_id'] }) {
  const { t } = useLocale();
  const [state, setState] = useState<'idle' | 'pending' | 'success' | 'failed' | 'unavailable'>(
    'idle',
  );
  const copying = useRef(false);
  // audit_logs.request_id is nullable varchar(96), not a UUID-only field.
  const copyable =
    typeof requestId === 'string' &&
    requestId.length <= 192 &&
    Array.from(requestId).length <= 96 &&
    requestId.trim().length > 0 &&
    !Array.from(requestId).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });

  async function copy() {
    if (!copyable || typeof requestId !== 'string' || copying.current) return;
    copying.current = true;
    try {
      const clipboard = navigator.clipboard;
      if (typeof clipboard?.writeText !== 'function') {
        setState('unavailable');
        return;
      }
      setState('pending');
      await clipboard.writeText(requestId);
      setState('success');
    } catch {
      setState('failed');
    } finally {
      copying.current = false;
    }
  }

  const feedback = {
    pending: 'auditCopyPending',
    success: 'auditCopySuccess',
    failed: 'auditCopyFailed',
    unavailable: 'auditCopyUnavailable',
  } as const;
  return (
    <>
      <span className="compact-actions">
        {typeof requestId === 'string' && requestId.length ? <ShortId value={requestId} /> : '-'}
        <IconButton
          icon="copy"
          label={copyable ? `${t('auditCopy')} ${requestId}` : t('auditCopy')}
          title={copyable ? undefined : t('auditCopyInvalid')}
          disabled={!copyable || state === 'pending'}
          onClick={() => void copy()}
        />
      </span>
      {state !== 'idle' ? (
        <span role="status" aria-live="polite" aria-atomic="true">
          {t(feedback[state])}
        </span>
      ) : null}
    </>
  );
}
