'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { reasonMessages } from './reason-code-i18n';
import { ReasonCodeCreateForm } from './reason-code-create-form';

type Record = components['schemas']['ReasonCodeRecord'];
const empty = { search: '', module: '', active: '' };
export default function ReasonCodesPage() {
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
    <Protected permission="admin.reason_code.read">
      <AppHeader />
      <Workspace key={boundary} boundary={boundary} />
    </Protected>
  );
}
function Workspace({ boundary }: { boundary: string }) {
  const client = useQueryClient();
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = reasonMessages[locale];
  const companyId = profile?.session.context.company_id;
  const enabled = Boolean(
    accessToken && companyId && profile?.permissions.includes('admin.reason_code.read'),
  );
  const [draft, setDraft] = useState(empty);
  const [view, setView] = useState({ filters: empty, cursors: [] as string[] });
  const [selected, setSelected] = useState<string | null>(null);
  const cursor = view.cursors.at(-1);
  const query = new URLSearchParams({ limit: '25' });
  for (const [key, value] of Object.entries(view.filters)) if (value) query.set(key, value);
  if (cursor) query.set('cursor', cursor);
  const path = `/api/v1/reason-codes?${query}`;
  const context = { accessToken: accessToken!, companyId: companyId! };
  const list = useQuery({
    queryKey: ['reason-codes', boundary, path],
    enabled,
    retry: false,
    queryFn: () => apiRequest<Record[]>(path, context),
  });
  const detail = useQuery({
    queryKey: ['reason-code-detail', boundary, selected],
    enabled: enabled && Boolean(selected),
    retry: false,
    queryFn: () =>
      apiRequest<Record>(`/api/v1/reason-codes/${encodeURIComponent(selected!)}`, context),
  });
  const authorityLost = [list.error, detail.error].some(
    (e) => e instanceof ApiError && [401, 403].includes(e.status ?? 0),
  );
  const rows = enabled && !authorityLost && !list.isError ? list.data?.data : undefined;
  const record =
    enabled && !authorityLost && !list.isError && !detail.isError && selected
      ? detail.data?.data
      : undefined;
  const next = list.data?.meta.next_cursor;
  const busy = !enabled || authorityLost || list.isFetching || list.isError;
  const feedback = (error: unknown, retry: () => void, fetching: boolean) => {
    const message =
      error instanceof ApiError && [401, 403].includes(error.status ?? 0)
        ? t.forbidden
        : error instanceof ApiError && error.status === 404
          ? t.missing
          : t.unavailable;
    const request =
      error instanceof ApiError && /^[\w-]{1,96}$/.test(error.requestId ?? '')
        ? error.requestId
        : undefined;
    return (
      <Notice kind="error">
        <p>{message}</p>
        {request ? (
          <p>
            {t.request}: {request}
          </p>
        ) : null}
        <button type="button" className="secondary" disabled={fetching || !enabled} onClick={retry}>
          {t.retry}
        </button>
      </Notice>
    );
  };
  const changePage = (cursors: string[]) => {
    setSelected(null);
    setView((v) => ({ ...v, cursors }));
  };
  return (
    <PageShell eyebrow="ADM / Reason codes" title={t.title}>
      <Notice>{t.notice}</Notice>
      <ReasonCodeCreateForm
        onCreated={(r) => {
          setSelected(r.id);
          void client.invalidateQueries({ queryKey: ['reason-codes', boundary] });
        }}
      />
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          setSelected(null);
          setView({
            filters: { ...draft, search: draft.search.trim(), module: draft.module.trim() },
            cursors: [],
          });
        }}
      >
        <div className="field">
          <label htmlFor="reason-search">{t.search}</label>
          <input
            id="reason-search"
            maxLength={120}
            value={draft.search}
            onChange={(e) => setDraft({ ...draft, search: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="reason-module">{t.module}</label>
          <input
            id="reason-module"
            maxLength={48}
            value={draft.module}
            onChange={(e) => setDraft({ ...draft, module: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="reason-active">{t.active}</label>
          <select
            id="reason-active"
            value={draft.active}
            onChange={(e) => setDraft({ ...draft, active: e.target.value })}
          >
            <option value="">{t.all}</option>
            <option value="true">{t.active}</option>
            <option value="false">{t.inactive}</option>
          </select>
        </div>
        <div className="page-actions">
          <button type="submit">{t.apply}</button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setDraft(empty);
              setView({ filters: empty, cursors: [] });
              setSelected(null);
            }}
          >
            {t.clear}
          </button>
        </div>
      </form>
      {list.isFetching ? <p role="status">{t.loading}</p> : null}
      {list.isError ? feedback(list.error, () => void list.refetch(), list.isFetching) : null}
      {rows?.length === 0 ? <Notice>{t.empty}</Notice> : null}
      {rows?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.module}</th>
                <th>{t.code}</th>
                <th>{t.name}</th>
                <th>{t.active}</th>
                <th>{t.detail}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.module}</td>
                  <td>{r.code}</td>
                  <td>{r.name}</td>
                  <td>{r.active ? t.active : t.inactive}</td>
                  <td>
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => setSelected(r.id)}
                      aria-label={`${t.detail}: ${r.module}/${r.code}`}
                    >
                      {t.detail}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {rows && list.data?.meta.data_as_of ? (
        <p>
          {t.asOf}: <time dateTime={list.data.meta.data_as_of}>{list.data.meta.data_as_of}</time>
        </p>
      ) : null}
      <nav className="page-actions" aria-label={t.pagination}>
        <button
          type="button"
          className="secondary"
          disabled={busy || !view.cursors.length}
          onClick={() => changePage(view.cursors.slice(0, -1))}
        >
          {t.previous}
        </button>
        <span>
          {t.page} {view.cursors.length + 1}
        </span>
        <button
          type="button"
          className="secondary"
          disabled={busy || !next || next === cursor}
          onClick={() => {
            if (!busy && next && next !== cursor) changePage([...view.cursors, next]);
          }}
        >
          {t.next}
        </button>
      </nav>
      {selected && detail.isFetching ? <p role="status">{t.loading}</p> : null}
      {selected && detail.isError
        ? feedback(detail.error, () => void detail.refetch(), detail.isFetching)
        : null}
      {record ? (
        <section className="card" aria-label={`${t.detail}: ${record.code}`}>
          <h2>
            {record.module}/{record.code} — {record.name}
          </h2>
          <dl>
            {[
              [t.note, record.requires_note ? t.yes : t.no],
              [t.attachment, record.requires_attachment ? t.yes : t.no],
              [t.active, record.active ? t.active : t.inactive],
              [t.version, String(record.version_no)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="secondary" onClick={() => setSelected(null)}>
            {t.close}
          </button>
        </section>
      ) : null}
    </PageShell>
  );
}
