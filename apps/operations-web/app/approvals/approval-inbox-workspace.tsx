'use client';

import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { ApprovalData, useApprovalNames } from './approval-data';
import {
  approvalStatuses,
  buildApprovalListPath,
  hasActiveApprovalFilters,
  initialApprovalFilters,
  statusMessageKeys,
  type ApprovalFilters,
  type ApprovalListItem,
  type ApprovalVisibility,
} from './approval-ui';
import { approvalActionCodes, useApprovalWords } from './approval-words';
import { IconButton } from '../components/tidy';
import { readableEntries } from './approval-view';

const visibilityModes: ApprovalVisibility[] = ['ASSIGNED', 'REQUESTED_BY_ME', 'ALL_VISIBLE'];

/** The inbox shows a few short facts per request; the lists and notes are on the request page. */
function shortFacts(summary: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    readableEntries(summary)
      .filter(
        ([key, value]) =>
          !['status', 'reason_code_id', 'notes', 'note', 'reason'].includes(key) &&
          ['string', 'number'].includes(typeof value) &&
          String(value).length <= 60,
      )
      .slice(0, 3),
  );
}

export function ApprovalInboxContent() {
  const { accessToken, profile } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const [draft, setDraft] = useState<ApprovalFilters>(initialApprovalFilters);
  const [filters, setFilters] = useState<ApprovalFilters>(initialApprovalFilters);
  const [cursorHistory, setCursorHistory] = useState<string[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [filterError, setFilterError] = useState<string | null>(null);
  const queryPath = useMemo(() => buildApprovalListPath(filters, cursor), [filters, cursor]);

  const inbox = useQuery({
    queryKey: ['approval-requests', companyId, queryPath],
    enabled: Boolean(accessToken && companyId),
    queryFn: async () => {
      const response = await apiRequest<ApprovalListItem[]>(queryPath, {
        accessToken: accessToken!,
        companyId: companyId!,
      });
      return { items: response.data, nextCursor: response.meta.next_cursor ?? null };
    },
  });

  function selectVisibility(visibility: ApprovalVisibility) {
    const next = { ...draft, visibility };
    setDraft(next);
    setFilters(next);
    setCursor(undefined);
    setCursorHistory([]);
  }

  function applyFilters() {
    if (draft.requestedFrom && draft.requestedTo) {
      const from = new Date(draft.requestedFrom);
      const to = new Date(draft.requestedTo);
      if (from > to) {
        setFilterError(t('approvalDateRangeInvalid'));
        return;
      }
    }
    setFilterError(null);
    setFilters({ ...draft });
    setCursor(undefined);
    setCursorHistory([]);
  }

  function clearFilters() {
    const next = { ...initialApprovalFilters, visibility: draft.visibility };
    setDraft(next);
    setFilters(next);
    setFilterError(null);
    setCursor(undefined);
    setCursorHistory([]);
  }

  const words = useApprovalWords();
  const names = useApprovalNames((inbox.data?.items ?? []).map((item) => item.subject_summary));
  const actionOptions = approvalActionCodes
    .map((code) => ({ code, label: words.action(code)! }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const apiError = inbox.error instanceof ApiError ? inbox.error : null;
  const forbidden = apiError?.code === 'FORBIDDEN' || apiError?.code === 'SCOPE_FORBIDDEN';

  return (
    <PageShell eyebrow="CTL-01 / APR-01" title={t('approvalInbox')}>
      <div className="approval-visibility" aria-label={t('approvalVisibility')}>
        {visibilityModes.map((mode) => (
          <button
            key={mode}
            type="button"
            className={draft.visibility === mode ? undefined : 'secondary'}
            aria-pressed={draft.visibility === mode}
            onClick={() => selectVisibility(mode)}
          >
            {t(
              mode === 'ASSIGNED'
                ? 'approvalAssigned'
                : mode === 'REQUESTED_BY_ME'
                  ? 'approvalRequestedByMe'
                  : 'approvalAllVisible',
            )}
          </button>
        ))}
      </div>

      <section className="card approval-filters filter-form" aria-label={t('approvalFilters')}>
        {filterError ? (
          <Notice kind="error">
            <span id="approval-filter-error">{filterError}</span>
          </Notice>
        ) : null}
        <div className="approval-filter-grid">
          <div className="field">
            <label htmlFor="approval-status-filter">{t('status')}</label>
            <select
              id="approval-status-filter"
              value={draft.status}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  status: event.target.value as ApprovalFilters['status'],
                }))
              }
            >
              <option value="">{t('approvalAllStatuses')}</option>
              {approvalStatuses.map((status) => (
                <option value={status} key={status}>
                  {t(statusMessageKeys[status])}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="approval-action-filter">{t('approvalKind')}</label>
            <select
              id="approval-action-filter"
              value={draft.actionCode}
              onChange={(event) =>
                setDraft((current) => ({ ...current, actionCode: event.target.value }))
              }
            >
              <option value="">{t('approvalAllKinds')}</option>
              {actionOptions.map(({ code, label }) => (
                <option value={code} key={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="approval-from-filter">{t('approvalRequestedFrom')}</label>
            <input
              id="approval-from-filter"
              type="datetime-local"
              value={draft.requestedFrom}
              aria-describedby={filterError ? 'approval-filter-error' : undefined}
              onChange={(event) =>
                setDraft((current) => ({ ...current, requestedFrom: event.target.value }))
              }
            />
          </div>
          <div className="field">
            <label htmlFor="approval-to-filter">{t('approvalRequestedTo')}</label>
            <input
              id="approval-to-filter"
              type="datetime-local"
              value={draft.requestedTo}
              aria-describedby={filterError ? 'approval-filter-error' : undefined}
              onChange={(event) =>
                setDraft((current) => ({ ...current, requestedTo: event.target.value }))
              }
            />
          </div>
        </div>
        <div className="filter-actions">
          <IconButton
            icon="search"
            tone="primary"
            label={t('approvalApplyFilters')}
            type="submit"
            onClick={applyFilters}
          />
          <IconButton icon="close" label={t('approvalClearFilters')} onClick={clearFilters} />
        </div>
        <details className="filter-more">
          <summary>{t('approvalTechnicalFilter')}</summary>
          <div className="field">
            <label htmlFor="approval-subject-filter">{t('approvalSubjectType')}</label>
            <input
              id="approval-subject-filter"
              value={draft.subjectType}
              onChange={(event) =>
                setDraft((current) => ({ ...current, subjectType: event.target.value }))
              }
            />
          </div>
        </details>
      </section>

      <section className="approval-results" aria-live="polite" aria-busy={inbox.isLoading}>
        {inbox.isLoading ? (
          <div className="loading" role="status">
            {t('approvalLoadingInbox')}
          </div>
        ) : null}
        {forbidden ? <Notice kind="error">{t('approvalForbidden')}</Notice> : null}
        {inbox.isError && !forbidden ? (
          <Notice kind="error">
            <span>{t('approvalInboxUnavailable')}</span>{' '}
            <button
              type="button"
              className="secondary inline-action"
              onClick={() => void inbox.refetch()}
            >
              {t('approvalRetry')}
            </button>
          </Notice>
        ) : null}
        {inbox.data?.items.length === 0 ? (
          <Notice>
            {hasActiveApprovalFilters(filters)
              ? t('approvalFilteredEmpty')
              : t('approvalInboxEmpty')}
          </Notice>
        ) : null}
        {inbox.data?.items.length ? (
          <ul className="row-list approval-rows" aria-label={t('approvalInbox')}>
            {inbox.data.items.map((item) => (
              <li key={item.id}>
                <div className="row-title">
                  <div>
                    {words.action(item.action_code) ? null : (
                      <p className="eyebrow">{item.action_code}</p>
                    )}
                    <h2>
                      <Link href={`/approvals/${item.id}` as Route}>
                        {words.action(item.action_code) ?? item.document_no}
                      </Link>
                    </h2>
                  </div>
                  <StatusBadge status={item.effective_status}>
                    {t(statusMessageKeys[item.effective_status])}
                  </StatusBadge>
                </div>
                <ApprovalData data={shortFacts(item.subject_summary)} names={names} empty={null} />
                <dl className="approval-who">
                  <div>
                    <dt>{t('approvalMaker')}</dt>
                    <dd>{item.maker.full_name ?? item.maker.username}</dd>
                  </div>
                  <div>
                    <dt>{t('approvalRequestedAt')}</dt>
                    <dd>{formatDateTime(item.requested_at)}</dd>
                  </div>
                  {item.expires_at ? (
                    <div>
                      <dt>{t('approvalExpiry')}</dt>
                      <dd>{formatDateTime(item.expires_at, 'medium')}</dd>
                    </div>
                  ) : null}
                </dl>
                {item.is_overdue ? (
                  <p className="approval-warning" role="status">
                    <span aria-hidden="true">⚠</span> {t('approvalOverdue')}
                  </p>
                ) : null}
                {item.is_expired ? (
                  <p className="approval-warning" role="status">
                    <span aria-hidden="true">⌛</span> {t('approvalExpiredNonActionable')}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {inbox.data?.items.length ? (
        <nav className="approval-pagination" aria-label={t('approvalPagination')}>
          <IconButton
            icon="back"
            label={t('approvalPreviousPage')}
            disabled={cursorHistory.length === 0}
            onClick={() => {
              const previous = cursorHistory.at(-1);
              setCursorHistory((current) => current.slice(0, -1));
              setCursor(previous || undefined);
            }}
          />
          <IconButton
            icon="next"
            label={t('approvalNextPage')}
            disabled={!inbox.data.nextCursor}
            onClick={() => {
              if (!inbox.data?.nextCursor) return;
              setCursorHistory((current) => [...current, cursor ?? '']);
              setCursor(inbox.data.nextCursor);
            }}
          />
        </nav>
      ) : null}
    </PageShell>
  );
}

export default function ApprovalInboxPage() {
  return (
    <Protected permission="approval.request.read">
      <AppHeader />
      <ApprovalInboxContent />
    </Protected>
  );
}
