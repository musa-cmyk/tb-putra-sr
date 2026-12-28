'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Notice, StatusBadge } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { ApiError } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import {
  bankContextAllowed,
  listBankReferences,
  readBankReference,
  validBankId,
  bankFilters,
  emptyBankFilters,
} from './bank-reference-api';
import { bankReferenceMessages } from './bank-reference-i18n';
import { HeaderActions, IconButton, IconLink, PageHelp } from '../../components/tidy';
function useBoundary(enabled: boolean) {
  const s = useSession(),
    context = s.profile?.session.context;
  return {
    ...s,
    context,
    frame: JSON.stringify([
      s.status,
      s.profile?.user.id,
      s.profile?.session,
      s.profile?.roles,
      s.profile?.permissions,
      s.profile?.effective_scopes,
      enabled,
    ]),
    allowed: Boolean(
      s.status === 'authenticated' &&
      s.accessToken &&
      context &&
      s.profile?.permissions.includes('master.bank.read') &&
      bankContextAllowed(s.profile.effective_scopes, context),
    ),
  };
}
const denied = (e: unknown) => e instanceof ApiError && [401, 403].includes(e.status ?? 0);
export function BankReferenceList({ enabled = false }: { enabled?: boolean }) {
  const b = useBoundary(enabled);
  return <List key={b.frame} enabled={enabled} />;
}
function List({ enabled }: { enabled: boolean }) {
  const b = useBoundary(enabled),
    { locale } = useLocale(),
    t = bankReferenceMessages[locale];
  const [draft, setDraft] = useState({ ...emptyBankFilters }),
    [filters, setFilters] = useState<Record<string, string>>({}),
    [cursors, setCursors] = useState<Array<string | null>>([null]),
    [invalid, setInvalid] = useState(false),
    cursor = cursors.at(-1) ?? null;
  const q = useQuery({
    queryKey: ['bank-reference-list', b.frame, filters, cursor],
    queryFn: () =>
      listBankReferences(
        {
          accessToken: b.accessToken!,
          companyId: b.context!.company_id,
          scopes: b.profile!.effective_scopes,
        },
        filters,
        cursor,
      ),
    enabled: enabled && b.allowed,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const can = enabled && b.allowed && !denied(q.error),
    busy = q.isFetching,
    visible = can && !busy && q.isSuccess;
  function first() {
    if (!can || busy) return;
    setCursors([null]);
    if (!cursor) void q.refetch();
  }
  return (
    <section className="card stack" aria-busy={enabled && b.allowed && busy}>
      {!enabled ? <Notice>{t.inactiveFeature}</Notice> : null}
      <PageHelp>{t.boundary}</PageHelp>
      {!b.allowed ? <Notice kind="error">{t.forbidden}</Notice> : null}
      <form
        className="filter-form"
        aria-label={t.filter}
        onSubmit={(e) => {
          e.preventDefault();
          if (!can) return;
          const parsed = bankFilters(draft);
          setInvalid(!parsed);
          if (parsed) {
            const same = JSON.stringify(parsed) === JSON.stringify(filters) && cursor === null;
            setFilters(parsed);
            setCursors([null]);
            if (same && !busy) void q.refetch();
          }
        }}
      >
        <label>
          {t.search}
          <input
            type="search"
            value={draft.search}
            maxLength={160}
            disabled={!can}
            onChange={(e) => setDraft({ ...draft, search: e.target.value })}
          />
        </label>
        <label>
          {t.activeFilter}
          <select
            value={draft.active}
            disabled={!can}
            onChange={(e) => setDraft({ ...draft, active: e.target.value })}
          >
            <option value="">{t.all}</option>
            <option value="true">{t.active}</option>
            <option value="false">{t.inactive}</option>
          </select>
        </label>
        <div className="filter-actions">
          <IconButton icon="search" tone="primary" label={t.apply} type="submit" disabled={!can} />
          <IconButton
            icon="close"
            label={t.clear}
            disabled={!can}
            onClick={() => {
              if (!can) return;
              const same = !Object.keys(filters).length && cursor === null;
              setDraft({ ...emptyBankFilters });
              setFilters({});
              setCursors([null]);
              setInvalid(false);
              if (same && !busy) void q.refetch();
            }}
          />
        </div>
      </form>
      {invalid ? <Notice kind="error">{t.invalidFilter}</Notice> : null}
      {enabled && b.allowed && busy ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {enabled && b.allowed && q.isError ? (
        <Notice kind="error">
          <span>{denied(q.error) ? t.forbidden : t.unavailable}</span>{' '}
          {withErrorTrace('', q.error instanceof ApiError ? q.error : {})}
          <button
            type="button"
            disabled={!can || busy}
            onClick={() => {
              if (can && !busy) void q.refetch();
            }}
          >
            {t.retry}
          </button>
          <button type="button" disabled={!can || busy} onClick={first}>
            {t.first}
          </button>
        </Notice>
      ) : null}
      {visible ? (
        <>
          {q.data.freshness === 'STALE' ? <Notice>{t.stale}</Notice> : null}
          {q.data.items.length ? (
            <div className="table-wrap">
              <table>
                <caption>{t.title}</caption>
                <thead>
                  <tr>
                    {[t.code, t.name, t.branch, t.status].map((v) => (
                      <th key={v} scope="col">
                        {v}
                      </th>
                    ))}
                    <th scope="col">
                      <span className="sr-only">{t.detail}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.items.map((row) => (
                    <tr key={row.id}>
                      <td>{row.code}</td>
                      <td>{row.name}</td>
                      <td>
                        {row.branch_id ? `${row.branch_code} — ${row.branch_name}` : t.global}
                      </td>
                      <td>
                        <StatusBadge status={row.active}>
                          {row.active ? t.active : t.inactive}
                        </StatusBadge>
                      </td>
                      <td>
                        <IconLink
                          icon="open"
                          label={`${t.detail}: ${row.code}`}
                          href={{ pathname: `/master/banks/${row.id}` }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>{t.empty}</p>
          )}
        </>
      ) : null}
      <nav className="page-actions" aria-label={t.pagination}>
        <IconButton
          icon="back"
          label={t.previous}
          disabled={!can || busy || cursors.length < 2}
          onClick={() => setCursors(cursors.slice(0, -1))}
        />
        <span>
          {t.page} {cursors.length}
        </span>
        <IconButton
          icon="next"
          label={t.next}
          disabled={!can || busy || !q.isSuccess || !q.data.next}
          onClick={() => {
            if (can && !busy && q.data?.next) setCursors([...cursors, q.data.next]);
          }}
        />
      </nav>
    </section>
  );
}
export function BankReferenceDetail({ id, enabled = false }: { id: string; enabled?: boolean }) {
  const b = useBoundary(enabled);
  return <Detail key={b.frame + id.toLowerCase()} id={id} enabled={enabled} />;
}
function Detail({ id, enabled }: { id: string; enabled: boolean }) {
  const b = useBoundary(enabled),
    { locale } = useLocale(),
    t = bankReferenceMessages[locale],
    valid = validBankId(id);
  const q = useQuery({
    queryKey: ['bank-reference-detail', b.frame, id.toLowerCase()],
    queryFn: () =>
      readBankReference(
        {
          accessToken: b.accessToken!,
          companyId: b.context!.company_id,
          scopes: b.profile!.effective_scopes,
        },
        id,
      ),
    enabled: enabled && b.allowed && valid,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const can = enabled && b.allowed && valid && !denied(q.error),
    item = can && !q.isFetching && q.isSuccess ? q.data.item : null,
    message = denied(q.error)
      ? t.forbidden
      : q.error instanceof ApiError && q.error.status === 404
        ? t.missing
        : t.unavailable;
  return (
    <section className="card stack" aria-busy={enabled && b.allowed && q.isFetching}>
      <HeaderActions>
        <IconLink icon="back" label={t.back} href={{ pathname: '/master/banks' }} />
      </HeaderActions>
      <PageHelp>{t.boundary}</PageHelp>
      {!enabled ? <Notice>{t.inactiveFeature}</Notice> : null}
      {!b.allowed ? <Notice kind="error">{t.forbidden}</Notice> : null}
      {!valid ? <Notice kind="error">{t.invalidLink}</Notice> : null}
      {enabled && b.allowed && valid && q.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {enabled && b.allowed && valid && q.isError ? (
        <Notice kind="error">
          <span>{message}</span> {withErrorTrace('', q.error instanceof ApiError ? q.error : {})}
          <button
            type="button"
            disabled={!can || q.isFetching}
            onClick={() => {
              if (can && !q.isFetching) void q.refetch();
            }}
          >
            {t.retry}
          </button>
        </Notice>
      ) : null}
      {item && q.data ? (
        <>
          <h2>
            {item.code} — {item.name}
          </h2>
          {q.data.freshness === 'STALE' ? <Notice>{t.stale}</Notice> : null}
          {/* The STALE notice asks for a new read; offer it while data is shown. */}
          <HeaderActions>
            <IconButton
              icon="refresh"
              label={t.retry}
              disabled={!can || q.isFetching}
              onClick={() => {
                if (can && !q.isFetching) void q.refetch();
              }}
            />
          </HeaderActions>
          <dl>
            {[
              [t.code, item.code],
              [t.name, item.name],
              [t.branch, item.branch_id ? `${item.branch_code} — ${item.branch_name}` : t.global],
              [t.status, item.active ? t.active : t.inactive],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
    </section>
  );
}
