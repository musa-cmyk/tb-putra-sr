'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { ApiError } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { cashReadMessages } from './cash-session-read-i18n';
import { CashSessionCloseForm, type CashCloseReceipt } from './cash-session-close-form';
import {
  cashStatuses,
  emptyCashFilters,
  readCashDetail,
  readCashPage,
  validCashFilters,
  validCashSessionId,
  type CashFilters,
} from './cash-session-read';

function useCashReader(enabled: boolean) {
  const { profile, accessToken, status } = useSession();
  const boundary = JSON.stringify([
    profile?.user.id,
    profile?.session,
    profile?.permissions,
    profile?.effective_scopes,
  ]);
  const companyId = profile?.session.context.company_id;
  const scopes = profile?.effective_scopes ?? [];
  const canRead = Boolean(
    status === 'authenticated' &&
    accessToken &&
    companyId &&
    profile?.permissions.includes('cash.session.read') &&
    scopes.some(
      (scope) =>
        scope.effect === 'ALLOW' &&
        ((scope.scope_type === 'COMPANY' && scope.scope_id === companyId) ||
          scope.scope_type === 'BRANCH' ||
          scope.scope_type === 'COUNTER'),
    ),
  );
  return {
    boundary,
    canRead,
    active: enabled && canRead,
    authority: { accessToken: accessToken!, companyId: companyId!, scopes },
  };
}
const queryPolicy = {
  retry: false,
  retryOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;

function ReadNotice({ enabled, canRead }: { enabled: boolean; canRead: boolean }) {
  const { locale } = useLocale();
  const t = cashReadMessages[locale];
  return (
    <>
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      {!canRead ? <Notice kind="error">{t.forbidden}</Notice> : null}
      <Notice>{t.coverage}</Notice>
    </>
  );
}
function ErrorFeedback({
  error,
  retry,
  restart,
}: {
  error: unknown;
  retry: () => void;
  restart?: () => void;
}) {
  const { locale } = useLocale();
  const t = cashReadMessages[locale];
  const badCursor =
    error instanceof ApiError &&
    error.fieldErrors.some((field) => field.field === 'cursor' && field.code === 'INVALID_CURSOR');
  const message =
    error instanceof ApiError
      ? error.status === 401 || error.status === 403
        ? t.forbidden
        : error.status === 404
          ? t.missing
          : error.code === 'INVALID_RESPONSE'
            ? t.invalidResponse
            : badCursor
              ? t.cursorChanged
              : t.unavailable
      : t.unavailable;
  return (
    <Notice kind="error">
      <p>{error instanceof ApiError ? withErrorTrace(message, error) : message}</p>
      <button type="button" className="secondary" onClick={badCursor && restart ? restart : retry}>
        {badCursor && restart ? t.first : t.retry}
      </button>
    </Notice>
  );
}
function Capture({ meta }: { meta: { data_as_of: string; request_id: string } }) {
  const { locale, formatDateTime } = useLocale();
  const t = cashReadMessages[locale];
  return (
    <p className="muted">
      {t.dataAsOf}: {formatDateTime(meta.data_as_of)}{' '}
      {withErrorTrace('', { requestId: meta.request_id })}
    </p>
  );
}

export function CashSessionList({ enabled = false }: { enabled?: boolean }) {
  const { boundary } = useCashReader(enabled);
  return <CashList key={boundary} enabled={enabled} />;
}
function CashList({ enabled }: { enabled: boolean }) {
  const { locale } = useLocale();
  const t = cashReadMessages[locale];
  const { boundary, canRead, active, authority } = useCashReader(enabled);
  const [draft, setDraft] = useState<CashFilters>(emptyCashFilters);
  const [invalid, setInvalid] = useState(false);
  const [view, setView] = useState({ filters: emptyCashFilters, cursors: [] as string[] });
  const cursor = view.cursors.at(-1);
  const list = useQuery({
    queryKey: ['cash-headers', boundary, view.filters, cursor],
    enabled: active,
    queryFn: () => readCashPage(authority, view.filters, cursor),
    ...queryPolicy,
  });
  const data = active && !list.isFetching && !list.isError ? list.data : undefined;
  const busy = !active || list.isFetching || list.isError;
  const next = data?.meta.next_cursor;
  return (
    <div className="stack">
      <ReadNotice enabled={enabled} canRead={canRead} />
      <form
        aria-label={t.filterForm}
        className="card stack"
        onSubmit={(event) => {
          event.preventDefault();
          if (!active) return;
          if (!validCashFilters(draft)) {
            setInvalid(true);
            return;
          }
          setInvalid(false);
          setView({ filters: { ...draft }, cursors: [] });
        }}
      >
        <fieldset disabled={!active} className="approval-filter-grid">
          {(
            [
              ['branch_id', t.branch],
              ['counter_id', t.counter],
              ['cashier_id', t.cashier],
            ] as const
          ).map(([field, label]) => (
            <div className="field" key={field}>
              <label htmlFor={`cash-filter-${field}`}>{label}</label>
              <input
                id={`cash-filter-${field}`}
                value={draft[field]}
                maxLength={36}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            </div>
          ))}
          <div className="field">
            <label htmlFor="cash-filter-status">{t.status}</label>
            <select
              id="cash-filter-status"
              value={draft.status}
              onChange={(event) => setDraft({ ...draft, status: event.target.value })}
            >
              <option value="">{t.all}</option>
              {cashStatuses.map((status) => (
                <option key={status} value={status}>
                  {t.statuses[status]}
                </option>
              ))}
            </select>
          </div>
        </fieldset>
        <div className="page-actions">
          <button type="submit" disabled={!active}>
            {t.apply}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!active}
            onClick={() => {
              setDraft(emptyCashFilters);
              setView({ filters: emptyCashFilters, cursors: [] });
              setInvalid(false);
            }}
          >
            {t.clear}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!active || list.isFetching}
            onClick={() => void list.refetch()}
          >
            {t.refresh}
          </button>
        </div>
        {invalid ? <Notice kind="error">{t.invalidFilter}</Notice> : null}
      </form>
      {active && list.isFetching ? <p role="status">{t.loading}</p> : null}
      {active && list.isError ? (
        <ErrorFeedback
          error={list.error}
          retry={() => void list.refetch()}
          restart={() => setView((v) => ({ ...v, cursors: [] }))}
        />
      ) : null}
      {data ? <Capture meta={data.meta} /> : null}
      {data?.data.length === 0 ? <Notice>{t.empty}</Notice> : null}
      {data?.data.length ? (
        <div className="table-wrap">
          <table>
            <caption>{t.title}</caption>
            <thead>
              <tr>
                {[t.document, t.status, t.branch, t.counter, t.cashier, t.opening, t.detail].map(
                  (label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {data.data.map((row) => (
                <tr key={row.id}>
                  <td>{row.document_no}</td>
                  <td>{t.statuses[row.status]}</td>
                  <td className="mono">{row.branch_id}</td>
                  <td className="mono">{row.counter_id}</td>
                  <td className="mono">{row.cashier_id}</td>
                  <td>{row.opening_amount}</td>
                  <td>
                    <Link
                      className="button-link secondary-link compact"
                      prefetch={false}
                      href={{ pathname: `/cash/sessions/${encodeURIComponent(row.id)}` }}
                      aria-label={`${t.detail}: ${row.document_no}`}
                    >
                      {t.detail}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <nav className="page-actions" aria-label={t.pagination}>
        <button
          type="button"
          className="secondary"
          disabled={busy || view.cursors.length === 0}
          onClick={() => setView((v) => ({ ...v, cursors: v.cursors.slice(0, -1) }))}
        >
          {t.previous}
        </button>
        <span>
          {t.page} {view.cursors.length + 1}
        </span>
        <button
          type="button"
          className="secondary"
          disabled={busy || !next || view.cursors.includes(next)}
          onClick={() => {
            if (!busy && next && !view.cursors.includes(next))
              setView((v) => ({ ...v, cursors: [...v.cursors, next] }));
          }}
        >
          {t.next}
        </button>
      </nav>
    </div>
  );
}

export function CashSessionDetail({ id, enabled = false }: { id: string; enabled?: boolean }) {
  const { boundary } = useCashReader(enabled);
  return <CashDetail key={JSON.stringify([boundary, id])} id={id} enabled={enabled} />;
}
function CashDetail({ id, enabled }: { id: string; enabled: boolean }) {
  const { locale, formatDateTime } = useLocale();
  const t = cashReadMessages[locale];
  const { boundary, canRead, active, authority } = useCashReader(enabled);
  const valid = validCashSessionId(id);
  const detail = useQuery({
    queryKey: ['cash-header', boundary, id],
    enabled: active && valid,
    queryFn: () => readCashDetail(authority, id),
    ...queryPolicy,
  });
  const value = active && valid && !detail.isFetching && !detail.isError ? detail.data : undefined;
  const row = value?.data;
  const [closed, setClosed] = useState<CashCloseReceipt | null>(null);
  return (
    <div className="stack">
      <ReadNotice enabled={enabled} canRead={canRead} />
      <Link
        className="button-link secondary-link"
        prefetch={false}
        href={{ pathname: '/cash/sessions' }}
      >
        {t.back}
      </Link>
      {!valid ? <Notice kind="error">{t.invalidId}</Notice> : null}
      {active && valid && detail.isFetching ? <p role="status">{t.loading}</p> : null}
      {active && valid && detail.isError ? (
        <ErrorFeedback error={detail.error} retry={() => void detail.refetch()} />
      ) : null}
      {value ? <Capture meta={value.meta} /> : null}
      {row ? (
        <section className="card stack">
          <h2>{row.document_no}</h2>
          <dl>
            {(
              [
                [t.status, t.statuses[row.status]],
                [t.version, String(row.version_no)],
                [t.branch, row.branch_id],
                [t.counter, row.counter_id],
                [t.cashier, row.cashier_id],
                [t.openedAt, formatDateTime(row.opened_at)],
                [t.opening, row.opening_amount],
                [t.expected, row.expected_amount_cache],
                [t.actual, row.actual_amount_cache ?? t.notRecorded],
                [t.variance, row.variance_amount_cache ?? t.notRecorded],
                [t.closedAt, row.closed_at ? formatDateTime(row.closed_at) : t.notRecorded],
                [t.closedBy, row.closed_by ?? t.notRecorded],
                [t.reopens, String(row.reopen_count)],
              ] as const
            ).map(([label, text]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {closed ? (
        <Notice kind={closed.status === 'CLOSED' ? 'success' : 'info'}>
          <p>
            {closed.status === 'CLOSED'
              ? `Kas ditutup. Diharapkan ${closed.expected_amount}, dihitung ${closed.actual_amount}, selisih ${closed.variance_amount}.`
              : `Selisih ${closed.variance_amount} diajukan ke pemeriksa. Kas tertutup setelah disetujui.`}
          </p>
        </Notice>
      ) : null}
      {row ? (
        <CashSessionCloseForm
          key={`${row.id}:${row.version_no}`}
          session={row}
          onDone={(receipt) => {
            setClosed(receipt);
            void detail.refetch();
          }}
        />
      ) : null}
      <button
        type="button"
        className="secondary"
        disabled={!active || !valid || detail.isFetching}
        onClick={() => void detail.refetch()}
      >
        {t.refresh}
      </button>
    </div>
  );
}
