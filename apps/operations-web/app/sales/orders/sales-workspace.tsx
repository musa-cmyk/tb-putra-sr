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
import styles from './sales-workspace.module.css';
import {
  emptySalesFilters,
  salesFilterParams,
  SalesDateError,
  type SalesFilters,
} from './sales-filters';
type Detail = components['schemas']['SalesReadDetail'];
type Listing = components['schemas']['SalesReadList'];
function useContext() {
  const { profile, accessToken } = useSession();
  return {
    accessToken,
    companyId: profile?.session.context.company_id,
    key: JSON.stringify([profile?.session, profile?.permissions]),
    canRead: profile?.permissions.includes('sales.order.read') ?? false,
  };
}
function error(value: unknown, m: ReturnType<typeof useSalesMessages>) {
  if ((typeof navigator !== 'undefined' && !navigator.onLine) || value instanceof TypeError)
    return m.offline;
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
function Facts({ items }: { items: Array<[string, ReactNode]> }) {
  return (
    <dl className={styles.facts}>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
export function SalesList() {
  const context = useContext();
  return <SalesListContent key={context.key} context={context} />;
}
function SalesListContent({ context }: { context: ReturnType<typeof useContext> }) {
  const m = useSalesMessages();
  const { locale, formatDateTime } = useLocale();
  const timeZone = new Intl.DateTimeFormat(locale).resolvedOptions().timeZone;
  const [draft, setDraft] = useState<SalesFilters>(emptySalesFilters);
  const [applied, setApplied] = useState<SalesFilters>(emptySalesFilters);
  const [validation, setValidation] = useState<'INVALID_DATE' | 'INVALID_RANGE' | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['sales-read-list', context.key, applied, cursor],
    enabled: Boolean(context.accessToken && context.companyId && context.canRead),
    retry: false,
    queryFn: async () => {
      const params = salesFilterParams(applied, cursor);
      return (
        await apiRequest<Listing>('/api/v1/sales-orders?' + params.toString(), {
          ...(context.accessToken ? { accessToken: context.accessToken } : {}),
          ...(context.companyId ? { companyId: context.companyId } : {}),
        })
      ).data;
    },
  });
  const data = query.isSuccess && !query.isFetching ? query.data : undefined;
  const options = data?.filter_options;
  return (
    <Boundary>
      <section className="card">
        <h2>{m.documents}</h2>
        <form
          className="filter-form"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              salesFilterParams(draft, null);
              setValidation(null);
              setApplied({ ...draft, search: draft.search.trim() });
              setCursor(null);
            } catch (value) {
              setValidation(value instanceof SalesDateError ? value.code : 'INVALID_DATE');
            }
          }}
        >
          <Field
            id="sales-search"
            label={m.search}
            maxLength={160}
            value={draft.search}
            onChange={(event) => setDraft({ ...draft, search: event.target.value })}
          />
          <div className="field">
            <label htmlFor="sales-status">{m.status}</label>
            <select
              id="sales-status"
              value={draft.status}
              onChange={(event) => {
                setDraft({ ...draft, status: event.target.value });
              }}
            >
              <option value="">{m.all}</option>
              {Object.entries(m.states).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sales-branch">{m.branchFilter}</label>
            <select
              id="sales-branch"
              value={draft.branch_id}
              disabled={query.isFetching}
              onChange={(event) => setDraft({ ...draft, branch_id: event.target.value })}
            >
              <option value="">{m.allBranches}</option>
              {draft.branch_id &&
                !options?.branches.some((option) => option.id === draft.branch_id) && (
                  <option value={draft.branch_id}>{m.selectionPreserved}</option>
                )}
              {options?.branches.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="sales-customer">{m.customerFilter}</label>
            <select
              id="sales-customer"
              value={draft.customer_id}
              disabled={query.isFetching}
              onChange={(event) => setDraft({ ...draft, customer_id: event.target.value })}
            >
              <option value="">{m.allCustomers}</option>
              {draft.customer_id &&
                !options?.customers.some((option) => option.id === draft.customer_id) && (
                  <option value={draft.customer_id}>{m.selectionPreserved}</option>
                )}
              {options?.customers.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
          <Field
            id="sales-from"
            type="datetime-local"
            label={m.from}
            value={draft.from}
            onChange={(event) => setDraft({ ...draft, from: event.target.value })}
          />
          <Field
            id="sales-to"
            type="datetime-local"
            label={m.to}
            value={draft.to}
            onChange={(event) => setDraft({ ...draft, to: event.target.value })}
          />
          <p className="muted">{m.filterHelp}</p>
          {(options?.branches_truncated || options?.customers_truncated) && (
            <Notice>{m.optionsLimited}</Notice>
          )}
          {validation && (
            <p role="alert">{validation === 'INVALID_RANGE' ? m.invalidRange : m.invalidDate}</p>
          )}
          <div className="filter-actions">
            <Button type="submit">{m.apply}</Button>
            <Button
              type="button"
              className="secondary"
              onClick={() => {
                setDraft(emptySalesFilters);
                setApplied(emptySalesFilters);
                setCursor(null);
                setValidation(null);
              }}
            >
              {m.clearFilters}
            </Button>
          </div>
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
        {query.isFetching && <p role="status">{m.loading}</p>}
        {query.isError && <Notice kind="error">{error(query.error, m)}</Notice>}
        {data && !data.items.length && <p role="status">{m.empty}</p>}
        {data?.items.length ? (
          <div role="region" aria-label={m.listRegion} tabIndex={0} className={styles.view}>
            <ul role="list" className={styles.cards} aria-label={m.listCards}>
              {data.items.map((row) => (
                <li className={styles.card} key={row.id}>
                  <h3>
                    <Link
                      className={styles.documentLink}
                      href={('/sales/orders/' + row.id) as Route}
                    >
                      {row.document_no}
                    </Link>
                  </h3>
                  <Facts
                    items={[
                      [
                        m.time + ' (' + timeZone + ')',
                        <time key="time" dateTime={row.order_at} title={row.order_at}>
                          {formatDateTime(row.order_at)}
                        </time>,
                      ],
                      [m.customer, row.customer_name ?? m.walkIn],
                      [m.branch, row.branch_name],
                      [m.status, m.states[row.status]],
                      [
                        m.storedTotal,
                        row.currency_code + ' ' + formatSalesDecimal(row.grand_total, locale),
                      ],
                    ]}
                  />
                </li>
              ))}
            </ul>
            <table className={styles.table} aria-label={m.listTable}>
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
                {data.items.map((row) => (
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
          {data?.next_cursor && (
            <Button onClick={() => setCursor(data.next_cursor)}>{m.next}</Button>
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
    enabled: Boolean(context.accessToken && context.companyId && context.canRead),
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<Detail>('/api/v1/sales-orders/' + encodeURIComponent(id), {
          ...(context.accessToken ? { accessToken: context.accessToken } : {}),
          ...(context.companyId ? { companyId: context.companyId } : {}),
        })
      ).data,
  });
  const data = query.isSuccess && !query.isFetching ? query.data : undefined;
  const permissions = useSession().profile?.permissions ?? [];
  const canPrint = permissions.includes('sales.invoice.print');
  const canVoid = permissions.includes('sales.order.void');
  return (
    <Boundary>
      <p>
        <Link className="button-link secondary-link" href={{ pathname: '/sales/orders' }}>
          {m.back}
        </Link>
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
      {query.isFetching && <p role="status">{m.loading}</p>}
      {query.isError && <Notice kind="error">{error(query.error, m)}</Notice>}
      {data && (
        <section className="card">
          <h2>{data.document_no}</h2>
          {data.customer_id === null &&
          data.fulfillment_type === 'PICKUP' &&
          data.allowed_commands.includes('sales.order.update') ? (
            <p>
              <Link
                className="button-link secondary-link"
                href={{ pathname: '/pos', query: { order_id: data.id } }}
              >
                Buka konsep di kasir
              </Link>
            </p>
          ) : null}
          <p>
            {m.status}: {m.states[data.status]} · {m.version} {data.version_no}
          </p>
          {['DRAFT', 'RETURNED', 'CONFIRMED', 'APPROVED'].includes(data.status) && (
            <p>
              <Link
                className="button-link"
                href={{ pathname: '/sales/confirm', query: { order: data.id } }}
              >
                {m.confirmOrPost}
              </Link>
            </p>
          )}
          {/* PRINT-01: a posted sale can be printed or reprinted (every copy is recorded). */}
          {data.status === 'POSTED' && canPrint ? (
            <p>
              <Link
                className="button-link secondary-link"
                href={{ pathname: `/sales/orders/${data.id}/print` }}
              >
                {m.printReceipt}
              </Link>
            </p>
          ) : null}
          {/* DLV-02b: a posted delivery sale gets its surat jalan (partial deliveries allowed). */}
          {data.status === 'POSTED' &&
          data.fulfillment_type === 'DELIVERY' &&
          permissions.includes('delivery.order.create') ? (
            <p>
              <Link
                className="button-link secondary-link"
                href={{ pathname: '/delivery/new', query: { order: data.id } }}
              >
                {m.createDelivery}
              </Link>
            </p>
          ) : null}
          {/* VOID-01: same-day void request; the Pemeriksa approves it in Persetujuan. */}
          {data.status === 'POSTED' && canVoid ? (
            <p>
              <Link
                className="button-link secondary-link"
                href={{ pathname: `/sales/orders/${data.id}/void` }}
              >
                {m.voidSale}
              </Link>
            </p>
          ) : null}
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
          <div role="region" aria-label={m.lineRegion} tabIndex={0} className={styles.view}>
            <ul role="list" className={styles.cards} aria-label={m.lineCards}>
              {data.items.map((row) => (
                <li className={styles.card} key={row.id}>
                  <h3>
                    {row.product_name} / {row.sku}
                  </h3>
                  <Facts
                    items={[
                      [m.location, row.location_name],
                      [m.quantity, formatSalesDecimal(row.qty, locale) + ' ' + row.unit_code],
                      [m.storedPrice, formatSalesDecimal(row.selling_price, locale)],
                      [m.lineTotal, formatSalesDecimal(row.line_total, locale)],
                    ]}
                  />
                </li>
              ))}
            </ul>
            <table className={styles.table} aria-label={m.lineTable}>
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
          <p>
            {locale === 'id-ID' ? 'Selisih pembulatan' : 'Rounding difference'}:{' '}
            {data.currency_code} {formatSalesDecimal(data.rounding_adjustment, locale)}
          </p>
          <Notice>{m.integration}</Notice>
        </section>
      )}
    </Boundary>
  );
}
