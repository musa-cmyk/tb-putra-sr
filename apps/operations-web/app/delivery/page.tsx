'use client';
import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { deliveryMessages, deliveryStatusLabels, type DeliverySummary } from './delivery-read';

const emptyFilters = {
  search: '',
  status: '',
  warehouse_id: '',
  scheduled_from: '',
  scheduled_to: '',
};
export default function DeliveryPage() {
  const { profile } = useSession();
  const boundary = JSON.stringify([
    profile?.user.id,
    profile?.session,
    profile?.permissions,
    profile?.roles,
    profile?.effective_scopes,
  ]);
  return (
    <Protected permission="delivery.order.read">
      <AppHeader />
      <DeliveryBoard key={boundary} boundary={boundary} />
    </Protected>
  );
}
function DeliveryBoard({ boundary }: { boundary: string }) {
  const { accessToken, profile } = useSession();
  const { locale, formatDateTime } = useLocale();
  const text = deliveryMessages[locale];
  const companyId = profile?.session.context.company_id;
  const enabled = Boolean(
    accessToken && companyId && profile?.permissions.includes('delivery.order.read'),
  );
  const [draft, setDraft] = useState(emptyFilters);
  const [view, setView] = useState({ filters: emptyFilters, cursors: [] as string[] });
  const [invalidDate, setInvalidDate] = useState(false);
  const cursor = view.cursors.at(-1);
  const params = new URLSearchParams({ limit: '25' });
  for (const [key, value] of Object.entries(view.filters)) if (value) params.set(key, value);
  if (cursor) params.set('cursor', cursor);
  const path = `/api/v1/delivery-orders?${params}`;
  const query = useQuery({
    queryKey: ['delivery-read', boundary, companyId, path],
    enabled,
    retry: false,
    queryFn: () =>
      apiRequest<DeliverySummary[]>(path, { accessToken: accessToken!, companyId: companyId! }),
  });
  const rows = enabled && !query.isError ? query.data?.data : undefined;
  const denied =
    query.error instanceof ApiError && ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(query.error.code);
  const next = query.data?.meta.next_cursor;
  const busy = !enabled || query.isFetching || query.isError;
  return (
    <PageShell eyebrow="DLV-01" title={text.title}>
      <Notice>{text.notice}</Notice>
      <form
        className="card stack"
        aria-label={text.filters}
        onSubmit={(event) => {
          event.preventDefault();
          if (
            draft.scheduled_from &&
            draft.scheduled_to &&
            draft.scheduled_from > draft.scheduled_to
          ) {
            setInvalidDate(true);
            return;
          }
          setInvalidDate(false);
          setView({
            filters: {
              ...draft,
              search: draft.search.trim(),
              warehouse_id: draft.warehouse_id.trim(),
            },
            cursors: [],
          });
        }}
      >
        <div className="approval-filter-grid">
          <div className="field">
            <label htmlFor="delivery-search">{text.search}</label>
            <input
              id="delivery-search"
              maxLength={64}
              value={draft.search}
              onChange={(e) => setDraft({ ...draft, search: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="delivery-status">{text.status}</label>
            <select
              id="delivery-status"
              value={draft.status}
              onChange={(e) => setDraft({ ...draft, status: e.target.value })}
            >
              <option value="">{text.all}</option>
              {Object.entries(deliveryStatusLabels[locale]).map(([state, label]) => (
                <option key={state} value={state}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="delivery-warehouse">{text.warehouse}</label>
            <input
              id="delivery-warehouse"
              value={draft.warehouse_id}
              maxLength={36}
              pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
              onChange={(e) => setDraft({ ...draft, warehouse_id: e.target.value })}
            />
          </div>
          {(['scheduled_from', 'scheduled_to'] as const).map((key) => (
            <div className="field" key={key}>
              <label htmlFor={`delivery-${key}`}>
                {key === 'scheduled_from' ? text.from : text.to}
              </label>
              <input
                id={`delivery-${key}`}
                type="date"
                aria-describedby={invalidDate ? 'delivery-date-error' : undefined}
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </div>
          ))}
        </div>
        {invalidDate ? (
          <p role="alert" id="delivery-date-error">
            {text.invalidDate}
          </p>
        ) : null}
        <div className="page-actions">
          <button type="submit">{text.apply}</button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setDraft(emptyFilters);
              setView({ filters: emptyFilters, cursors: [] });
              setInvalidDate(false);
            }}
          >
            {text.clear}
          </button>
        </div>
      </form>
      {query.isFetching ? <p role="status">{text.loading}</p> : null}
      {query.isError ? (
        <Notice kind="error">
          {denied ? text.forbidden : text.error}
          {!denied ? (
            <button
              type="button"
              className="secondary"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {text.retry}
            </button>
          ) : null}
        </Notice>
      ) : null}
      {rows?.length === 0 ? <Notice>{text.empty}</Notice> : null}
      {rows?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{text.search}</th>
                <th>{text.status}</th>
                <th>{text.schedule}</th>
                <th>{text.warehouse}</th>
                <th>{text.open}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.document_no}</td>
                  <td>
                    <StatusBadge>{deliveryStatusLabels[locale][row.status]}</StatusBadge>
                  </td>
                  <td>{row.scheduled_date ?? text.unscheduled}</td>
                  <td>
                    {row.warehouse_code} — {row.warehouse_name}
                  </td>
                  <td>
                    <a
                      href={`/delivery/${encodeURIComponent(row.id)}`}
                      aria-label={`${text.open}: ${row.document_no}`}
                    >
                      {text.open}
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {rows && query.data?.meta.data_as_of ? (
        <p className="muted">
          {text.captured}: {formatDateTime(query.data.meta.data_as_of, 'medium')}
        </p>
      ) : null}
      <nav className="page-actions" aria-label={text.pagination}>
        <button
          type="button"
          className="secondary"
          disabled={busy || view.cursors.length === 0}
          onClick={() => setView((v) => ({ ...v, cursors: v.cursors.slice(0, -1) }))}
        >
          {text.previous}
        </button>
        <span>
          {text.page} {view.cursors.length + 1}
        </span>
        <button
          type="button"
          className="secondary"
          disabled={busy || !next || next === cursor}
          onClick={() => {
            if (!busy && next && next !== cursor)
              setView((v) => ({ ...v, cursors: [...v.cursors, next] }));
          }}
        >
          {text.next}
        </button>
      </nav>
    </PageShell>
  );
}
