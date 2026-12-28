'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Notice, StatusBadge } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { ApiError } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import {
  globalMasterScope,
  listPaymentMethods,
  readPaymentMethod,
  validMethodId,
  methodFilters,
  emptyMethodFilters,
  methodKinds,
} from './payment-method-api';
import { paymentMethodMessages } from './payment-method-i18n';
import { PaymentMethodNameEditor } from './payment-method-name-editor';
import { HeaderActions, IconButton, IconLink, PageHelp } from '../../components/tidy';
function useBoundary(enabled: boolean) {
  const s = useSession(),
    context = s.profile?.session.context,
    frame = JSON.stringify([
      s.status,
      s.profile?.user.id,
      s.profile?.session,
      s.profile?.roles,
      s.profile?.permissions,
      s.profile?.effective_scopes,
      enabled,
    ]);
  return {
    ...s,
    context,
    frame,
    allowed: Boolean(
      s.status === 'authenticated' &&
      s.accessToken &&
      context &&
      s.profile?.permissions.includes('master.payment_method.read') &&
      globalMasterScope(context, s.profile.effective_scopes),
    ),
  };
}
const denied = (e: unknown) => e instanceof ApiError && [401, 403].includes(e.status ?? 0);
export function PaymentMethodList({ enabled = false }: { enabled?: boolean }) {
  const b = useBoundary(enabled);
  return <List key={b.frame} enabled={enabled} />;
}
function List({ enabled }: { enabled: boolean }) {
  const b = useBoundary(enabled),
    { locale } = useLocale(),
    t = paymentMethodMessages[locale];
  const [draft, setDraft] = useState({ ...emptyMethodFilters }),
    [filters, setFilters] = useState<Record<string, string>>({}),
    [cursors, setCursors] = useState<Array<string | null>>([null]),
    [invalid, setInvalid] = useState(false),
    cursor = cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: ['payment-method-master-list', b.frame, filters, cursor],
    queryFn: () =>
      listPaymentMethods(
        { accessToken: b.accessToken!, companyId: b.context!.company_id },
        filters,
        cursor,
      ),
    enabled: enabled && b.allowed,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const authorityLost = denied(query.error),
    can = enabled && b.allowed && !authorityLost,
    busy = query.isFetching;
  const visible = can && !busy && query.isSuccess;
  function retry() {
    if (can && !busy) void query.refetch();
  }
  function first() {
    if (!can || busy) return;
    setCursors([null]);
    if (!cursor) void query.refetch();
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
          const parsed = methodFilters(draft);
          setInvalid(!parsed);
          if (parsed) {
            const same = JSON.stringify(filters) === JSON.stringify(parsed) && cursor === null;
            setFilters(parsed);
            setCursors([null]);
            if (same && !busy) void query.refetch();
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
        <label>
          {t.typeFilter}
          <select
            value={draft.method_type}
            disabled={!can}
            onChange={(e) => setDraft({ ...draft, method_type: e.target.value })}
          >
            <option value="">{t.all}</option>
            {methodKinds.map((k) => (
              <option key={k} value={k}>
                {t.types[k]}
              </option>
            ))}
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
              setDraft({ ...emptyMethodFilters });
              setFilters({});
              setCursors([null]);
              setInvalid(false);
              if (same && !busy) void query.refetch();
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
      {enabled && b.allowed && query.isError ? (
        <Notice kind="error">
          <span>{authorityLost ? t.forbidden : t.unavailable}</span>{' '}
          {withErrorTrace('', query.error instanceof ApiError ? query.error : {})}
          <button type="button" disabled={!can || busy} onClick={retry}>
            {t.retry}
          </button>
          <button type="button" disabled={!can || busy} onClick={first}>
            {t.first}
          </button>
        </Notice>
      ) : null}
      {visible ? (
        <>
          {query.data.freshness === 'STALE' ? <Notice>{t.stale}</Notice> : null}
          {query.data.items.length ? (
            <div className="table-wrap">
              <table>
                <caption>{t.title}</caption>
                <thead>
                  <tr>
                    {[t.code, t.name, t.type, t.status].map((v) => (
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
                  {query.data.items.map((row) => (
                    <tr key={row.id}>
                      <td>{row.code}</td>
                      <td>{row.name}</td>
                      <td>{t.types[row.method_type]}</td>
                      <td>
                        <StatusBadge status={row.active}>
                          {row.active ? t.active : t.inactive}
                        </StatusBadge>
                      </td>
                      <td>
                        <IconLink
                          icon="open"
                          label={`${t.detail}: ${row.code}`}
                          href={{ pathname: `/master/payment-methods/${row.id}` }}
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
          disabled={!can || busy || !query.isSuccess || !query.data.next}
          onClick={() => {
            if (can && !busy && query.data?.next) setCursors([...cursors, query.data.next]);
          }}
        />
      </nav>
    </section>
  );
}
export function PaymentMethodDetail({ id, enabled = false }: { id: string; enabled?: boolean }) {
  return <Detail id={id} enabled={enabled} />;
}
function Detail({ id, enabled }: { id: string; enabled: boolean }) {
  const b = useBoundary(enabled),
    { locale } = useLocale(),
    t = paymentMethodMessages[locale],
    valid = validMethodId(id);
  const query = useQuery({
    queryKey: ['payment-method-master-detail', b.frame, id.toLowerCase()],
    queryFn: () =>
      readPaymentMethod({ accessToken: b.accessToken!, companyId: b.context!.company_id }, id),
    enabled: enabled && b.allowed && valid,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const authorityLost = denied(query.error),
    can = enabled && b.allowed && valid && !authorityLost;
  const item = can && !query.isFetching && query.isSuccess ? query.data.item : null;
  const message = authorityLost
    ? t.forbidden
    : query.error instanceof ApiError && query.error.status === 404
      ? t.missing
      : t.unavailable;
  return (
    <section className="card stack" aria-busy={enabled && b.allowed && query.isFetching}>
      <HeaderActions>
        <IconLink icon="back" label={t.back} href={{ pathname: '/master/payment-methods' }} />
      </HeaderActions>
      <PageHelp>{t.boundary}</PageHelp>
      {!enabled ? <Notice>{t.inactiveFeature}</Notice> : null}
      {!b.allowed ? <Notice kind="error">{t.forbidden}</Notice> : null}
      {!valid ? <Notice kind="error">{t.invalidLink}</Notice> : null}
      {enabled && b.allowed && valid && query.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {enabled && b.allowed && valid && query.isError ? (
        <Notice kind="error">
          <span>{message}</span>{' '}
          {withErrorTrace('', query.error instanceof ApiError ? query.error : {})}
          <button
            type="button"
            disabled={!can || query.isFetching}
            onClick={() => {
              if (can && !query.isFetching) void query.refetch();
            }}
          >
            {t.retry}
          </button>
        </Notice>
      ) : null}
      {item && query.data ? (
        <>
          <h2>
            {item.code} — {item.name}
          </h2>
          {query.data.freshness === 'STALE' ? <Notice>{t.stale}</Notice> : null}
          <dl>
            {(
              [
                [t.code, item.code],
                [t.name, item.name],
                [t.type, t.types[item.method_type]],
                [t.status, item.active ? t.active : t.inactive],
                [t.reference, item.requires_reference ? t.yes : t.no],
                [t.receivable, item.creates_receivable ? t.yes : t.no],
                [t.deposit, item.creates_deposit ? t.yes : t.no],
                [t.account, item.settlement_account_code ?? t.unset],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </>
      ) : null}
      <PaymentMethodNameEditor
        canReadApproval={Boolean(b.profile?.permissions.includes('approval.request.read'))}
        record={item}
        enabled={enabled}
        allowed={Boolean(can && b.profile?.permissions.includes('master.payment_method.update'))}
        busy={query.isFetching || query.data?.freshness !== 'CURRENT'}
        frame={b.frame + id.toLowerCase()}
        accessToken={b.accessToken}
        companyId={b.context?.company_id}
        onReload={() => query.refetch()}
      />
    </section>
  );
}
