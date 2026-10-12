'use client';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useQuery } from '@tanstack/react-query';
import type { components } from '@tbpsr/api-client';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../../components/protected';
import { AppHeader } from '../../components/app-header';
import { useSession } from '../../providers';
import { apiRequest, ApiError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSalesMessages } from './sales-i18n';
import { formatSalesDecimal } from './sales-decimal';
type Detail = components['schemas']['SalesReadDetail'];
type Listing = components['schemas']['SalesReadList'];
function useContext() {
  const { profile, accessToken } = useSession();
  return {
    accessToken,
    companyId: profile?.session.context.company_id,
    key: JSON.stringify([profile?.session, profile?.permissions]),
  };
}
function error(value: unknown, m: ReturnType<typeof useSalesMessages>) {
  return value instanceof ApiError && value.code === 'RESOURCE_NOT_FOUND'
    ? m.scopedUnavailable
    : m.unavailable;
}
function Boundary({ children }: { children: ReactNode }) {
  const m = useSalesMessages();
  return (
    <Protected permission="sales.order.read">
      <AppHeader />
      <PageShell eyebrow={m.section} title={m.title}>
        <Notice>{m.boundary}</Notice>
        {children}
      </PageShell>
    </Protected>
  );
}
export function SalesList() {
  const m = useSalesMessages();
  const { locale, formatDateTime } = useLocale();
  const timeZone = new Intl.DateTimeFormat(locale).resolvedOptions().timeZone;
  const context = useContext(),
    [draftSearch, setDraftSearch] = useState(''),
    [search, setSearch] = useState(''),
    [status, setStatus] = useState(''),
    [cursor, setCursor] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['sales-read-list', context.key, search, status, cursor],
    enabled: Boolean(context.accessToken && context.companyId),
    queryFn: async () => {
      const params = new URLSearchParams({ page_size: '25' });
      if (search) params.set('search', search);
      if (status) params.set('status', status);
      if (cursor) params.set('cursor', cursor);
      return (
        await apiRequest<Listing>('/api/v1/sales-orders?' + params.toString(), {
          ...(context.accessToken ? { accessToken: context.accessToken } : {}),
          ...(context.companyId ? { companyId: context.companyId } : {}),
        })
      ).data;
    },
  });
  return (
    <Boundary>
      <section className="card">
        <h2>{m.documents}</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(draftSearch.trim());
            setCursor(null);
          }}
        >
          <Field
            id="sales-search"
            label={m.search}
            maxLength={160}
            value={draftSearch}
            onChange={(event) => setDraftSearch(event.target.value)}
          />
          <label htmlFor="sales-status">{m.status}</label>
          <select
            id="sales-status"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setCursor(null);
            }}
          >
            <option value="">{m.all}</option>
            {Object.entries(m.states).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <Button type="submit">{m.apply}</Button>
        </form>
        <Button
          className="secondary"
          disabled={query.isFetching}
          onClick={() => {
            void query.refetch();
          }}
        >
          {m.reload}
        </Button>
        {query.isPending && <p role="status">{m.loading}</p>}
        {query.isError && <Notice kind="error">{error(query.error, m)}</Notice>}
        {query.data && !query.data.items.length && <p role="status">{m.empty}</p>}
        {query.data?.items.length ? (
          <div role="region" aria-label={m.listRegion} tabIndex={0} style={{ overflowX: 'auto' }}>
            <table aria-label={m.listTable}>
              <thead>
                <tr>
                  <th>{m.number}</th>
                  <th>
                    {m.time} ({timeZone})
                  </th>
                  <th>{m.customer}</th>
                  <th>{m.branch}</th>
                  <th>{m.status}</th>
                  <th>{m.storedTotal}</th>
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <Link href={('/sales/orders/' + row.id) as Route}>{row.document_no}</Link>
                    </td>
                    <td>
                      <time dateTime={row.order_at} title={row.order_at}>
                        {formatDateTime(row.order_at)}
                      </time>
                    </td>
                    <td>{row.customer_name ?? m.walkIn}</td>
                    <td>{row.branch_name}</td>
                    <td>{m.states[row.status]}</td>
                    <td>
                      {row.currency_code} {formatSalesDecimal(row.grand_total, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="page-actions">
          {cursor && <Button onClick={() => setCursor(null)}>{m.start}</Button>}
          {query.data?.next_cursor && (
            <Button onClick={() => setCursor(query.data.next_cursor)}>{m.next}</Button>
          )}
        </div>
      </section>
    </Boundary>
  );
}
export function SalesDetail({ id }: { id: string }) {
  const m = useSalesMessages();
  const { locale, formatDateTime } = useLocale();
  const timeZone = new Intl.DateTimeFormat(locale).resolvedOptions().timeZone;
  const context = useContext();
  const query = useQuery({
    queryKey: ['sales-read-detail', context.key, id],
    enabled: Boolean(context.accessToken && context.companyId),
    queryFn: async () =>
      (
        await apiRequest<Detail>('/api/v1/sales-orders/' + encodeURIComponent(id), {
          ...(context.accessToken ? { accessToken: context.accessToken } : {}),
          ...(context.companyId ? { companyId: context.companyId } : {}),
        })
      ).data,
  });
  const data = query.data;
  return (
    <Boundary>
      <p>
        <Link href={{ pathname: '/sales/orders' }}>{m.back}</Link>
      </p>
      <Button
        className="secondary"
        disabled={query.isFetching}
        onClick={() => {
          void query.refetch();
        }}
      >
        {m.reload}
      </Button>
      {query.isPending && <p role="status">{m.loading}</p>}
      {query.isError && <Notice kind="error">{error(query.error, m)}</Notice>}
      {data && (
        <section className="card">
          <h2>{data.document_no}</h2>
          <p>
            {m.status}: {m.states[data.status]} · {m.version} {data.version_no}
          </p>
          <p>
            {m.branch}: {data.branch_name}
          </p>
          <p>
            {m.customer}: {data.customer_name ?? m.walkIn}
          </p>
          <p>
            {m.fulfillment}: {data.fulfillment_type === 'PICKUP' ? m.pickup : m.delivery}
          </p>
          <p>
            {m.time} ({timeZone}):{' '}
            <time dateTime={data.order_at} title={data.order_at}>
              {formatDateTime(data.order_at)}
            </time>
          </p>
          <div role="region" aria-label={m.lineRegion} tabIndex={0} style={{ overflowX: 'auto' }}>
            <table aria-label={m.lineTable}>
              <thead>
                <tr>
                  <th>{m.product}</th>
                  <th>{m.location}</th>
                  <th>{m.quantity}</th>
                  <th>{m.storedPrice}</th>
                  <th>{m.lineTotal}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td>
                      {row.product_name} / {row.sku}
                    </td>
                    <td>{row.location_name}</td>
                    <td>
                      {formatSalesDecimal(row.qty, locale)} {row.unit_code}
                    </td>
                    <td>{formatSalesDecimal(row.selling_price, locale)}</td>
                    <td>{formatSalesDecimal(row.line_total, locale)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            {m.storedTotal}: {data.currency_code} {formatSalesDecimal(data.grand_total, locale)}
          </p>
          <Notice>{m.integration}</Notice>
        </section>
      )}
    </Boundary>
  );
}
