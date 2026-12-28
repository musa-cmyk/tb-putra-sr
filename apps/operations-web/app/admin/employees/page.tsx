'use client';
import type { Route } from 'next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { type EmployeeRecord } from './employee-api';
import { EmployeeCreateForm } from './employee-create-form';
import { employeeMessages } from './employee-i18n';
import { IconButton, IconLink } from '../../components/tidy';
const empty = { search: '', active: '' };
export default function EmployeesPage() {
  const { profile } = useSession();
  const boundary = JSON.stringify([
    profile?.user.id,
    profile?.session,
    profile?.permissions,
    profile?.roles,
    profile?.effective_scopes,
  ]);
  return (
    <Protected permission="admin.employee.read">
      <AppHeader />
      <EmployeeWorkspace key={boundary} boundary={boundary} />
    </Protected>
  );
}
function EmployeeWorkspace({ boundary }: { boundary: string }) {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = employeeMessages[locale];
  const client = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const canRead = Boolean(
    accessToken && companyId && profile?.permissions.includes('admin.employee.read'),
  );
  const [draft, setDraft] = useState(empty),
    [view, setView] = useState({ filters: empty, cursors: [] as string[] }),
    [selected, setSelected] = useState<string | null>(null);
  const cursor = view.cursors.at(-1);
  const params = new URLSearchParams({ limit: '25' });
  if (view.filters.search) params.set('search', view.filters.search);
  if (view.filters.active) params.set('active', view.filters.active);
  if (cursor) params.set('cursor', cursor);
  const path = `/api/v1/employees?${params}`;
  const context = { accessToken: accessToken!, companyId: companyId! };
  const list = useQuery({
    queryKey: ['employees', boundary, path],
    enabled: canRead,
    retry: false,
    queryFn: () => apiRequest<EmployeeRecord[]>(path, context),
  });
  const detail = useQuery({
    queryKey: ['employee-detail', boundary, selected],
    enabled: canRead && Boolean(selected),
    retry: false,
    queryFn: () =>
      apiRequest<EmployeeRecord>(`/api/v1/employees/${encodeURIComponent(selected!)}`, context),
  });
  const rows = canRead && !list.isError ? list.data?.data : undefined;
  const record = canRead && !detail.isError && selected ? detail.data?.data : undefined;
  const next = list.data?.meta.next_cursor;
  const busy = !canRead || list.isFetching || list.isError;
  const feedback = (error: unknown) =>
    error instanceof ApiError && ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code)
      ? t.forbidden
      : error instanceof ApiError && error.status === 404
        ? t.missing
        : t.unavailable;
  return (
    <PageShell eyebrow="ADM-02 / Employees" title={t.title} help={t.notice}>
      <EmployeeCreateForm
        onCreated={(e) => {
          setSelected(e.id);
          void client.invalidateQueries({ queryKey: ['employees', boundary] });
        }}
      />
      <form
        className="card filter-form"
        onSubmit={(e) => {
          e.preventDefault();
          setSelected(null);
          setView({ filters: { ...draft, search: draft.search.trim() }, cursors: [] });
        }}
      >
        <div className="field">
          <label htmlFor="employee-search">{t.search}</label>
          <input
            id="employee-search"
            maxLength={160}
            value={draft.search}
            onChange={(e) => setDraft({ ...draft, search: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="employee-active">{t.active}</label>
          <select
            id="employee-active"
            value={draft.active}
            onChange={(e) => setDraft({ ...draft, active: e.target.value })}
          >
            <option value="">{t.all}</option>
            <option value="true">{t.active}</option>
            <option value="false">{t.inactive}</option>
          </select>
        </div>
        <div className="filter-actions">
          <IconButton icon="search" tone="primary" label={t.apply} type="submit" />
          <IconButton
            icon="close"
            label={t.clear}
            onClick={() => {
              setDraft(empty);
              setView({ filters: empty, cursors: [] });
              setSelected(null);
            }}
          />
        </div>
      </form>
      {list.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {list.isError ? (
        <Notice kind="error">
          {feedback(list.error)}
          <button
            type="button"
            className="secondary"
            disabled={list.isFetching}
            onClick={() => void list.refetch()}
          >
            {t.retry}
          </button>
        </Notice>
      ) : null}
      {rows?.length === 0 ? <Notice>{t.empty}</Notice> : null}
      {selected && detail.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {selected && detail.isError ? (
        <Notice kind="error">
          {feedback(detail.error)}
          <button
            type="button"
            className="secondary"
            disabled={detail.isFetching}
            onClick={() => void detail.refetch()}
          >
            {t.retry}
          </button>
        </Notice>
      ) : null}
      {record ? (
        <section className="card">
          <div className="section-head">
            <h2>
              {record.employee_no} — {record.full_name}
            </h2>
            <span className="row-actions">
              {profile?.permissions.includes('admin.employee.update') ? (
                <IconLink
                  icon="edit"
                  label={t.edit}
                  href={`/admin/employees/${encodeURIComponent(record.id)}/edit` as Route}
                />
              ) : null}
              <IconButton icon="close" label={t.close} onClick={() => setSelected(null)} />
            </span>
          </div>
          <dl>
            {(
              [
                [t.branch, record.branch_name ?? record.branch_code ?? t.unassigned],
                [t.phone, record.phone ?? '—'],
                [t.job, record.job_title ?? '—'],
                [t.status, t.statuses[record.employment_status] ?? record.employment_status],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {rows?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t.number}</th>
                <th>{t.name}</th>
                <th>{t.branch}</th>
                <th>{t.status}</th>
                <th>{t.active}</th>
                <th>
                  <span className="sr-only">{t.detail}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id}>
                  <td>{e.employee_no}</td>
                  <td>{e.full_name}</td>
                  <td>{e.branch_name ?? e.branch_code ?? t.unassigned}</td>
                  <td>{t.statuses[e.employment_status] ?? e.employment_status}</td>
                  <td>
                    <StatusBadge status={e.active}>{e.active ? t.active : t.inactive}</StatusBadge>
                  </td>
                  <td>
                    <IconButton
                      icon="open"
                      label={`${t.detail}: ${e.employee_no}`}
                      onClick={() => setSelected(e.id)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <nav className="page-actions" aria-label={t.pagination}>
        <IconButton
          icon="back"
          label={t.previous}
          disabled={busy || view.cursors.length === 0}
          onClick={() => {
            setSelected(null);
            setView((v) => ({ ...v, cursors: v.cursors.slice(0, -1) }));
          }}
        />
        <span>
          {t.page} {view.cursors.length + 1}
        </span>
        <IconButton
          icon="next"
          label={t.next}
          disabled={busy || !next || next === cursor}
          onClick={() => {
            if (!busy && next && next !== cursor) {
              setSelected(null);
              setView((v) => ({ ...v, cursors: [...v.cursors, next] }));
            }
          }}
        />
      </nav>
    </PageShell>
  );
}
