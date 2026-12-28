'use client';
import { useState } from 'react';
import { ReceiptCustomerPicker } from './receipt-customer-picker';
import type { ReceiptCustomer } from './receipt-customer-api';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Notice, StatusBadge } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { withErrorTrace } from '../../lib/error-feedback';
import { ApiError } from '../../lib/api';
import { paymentScope } from './cash-payment-api';
import { listCashReceipts, receiptFilters, emptyFilters } from './cash-receipt-list-api';
import { rupiah } from '../../finance/receivables/receivables-model';
import { receiptListMessages } from './cash-receipt-list-i18n';
import { HeaderActions, IconButton, PageHelp } from '../../components/tidy';
export function CashReceiptList({ enabled = false }: { enabled?: boolean }) {
  const s = useSession();
  const frame = JSON.stringify([
    s.status,
    s.profile?.user.id,
    s.profile?.session,
    s.profile?.permissions,
    s.profile?.effective_scopes,
    enabled,
  ]);
  return <ReceiptList key={frame} enabled={enabled} frame={frame} />;
}
function ReceiptList({ enabled, frame }: { enabled: boolean; frame: string }) {
  const s = useSession(),
    { locale, formatDateTime } = useLocale(),
    t = receiptListMessages[locale],
    context = s.profile?.session.context;
  const can = Boolean(
    s.status === 'authenticated' &&
    s.accessToken &&
    context?.company_id &&
    s.profile?.permissions.includes('payment.receipt.read'),
  );
  const [customer, setCustomer] = useState<ReceiptCustomer | null>(null);
  const [draft, setDraft] = useState({ ...emptyFilters }),
    [filters, setFilters] = useState<Record<string, string>>({}),
    [cursors, setCursors] = useState<Array<string | null>>([null]),
    [invalid, setInvalid] = useState(false);
  const cursor = cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: ['cash-receipts', frame, filters, cursor],
    queryFn: async () => {
      const result = await listCashReceipts(
        { accessToken: s.accessToken!, companyId: context!.company_id },
        filters,
        cursor,
      );
      if (
        result.items.some(
          (row) =>
            !paymentScope(
              {
                company_id: context!.company_id,
                branch_id: row.branch_id,
                counter_id: row.counter_id,
              },
              s.profile!.effective_scopes,
            ),
        )
      )
        throw new ApiError('INVALID_RESPONSE', 'Receipt scope unavailable');
      return result;
    },
    enabled: enabled && can,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const busy = query.isFetching,
    visible = enabled && can;
  const field = (
    key: 'document_no' | 'invoice_document_no' | 'method_code' | 'received_from' | 'received_to',
  ) => (
    <label key={key}>
      {t[key]}
      <input
        value={draft[key]}
        type={key.startsWith('received_') ? 'datetime-local' : 'text'}
        disabled={!visible}
        onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <section className="card stack" aria-busy={visible && busy}>
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      {!can ? <Notice kind="error">{t.forbidden}</Notice> : null}
      <PageHelp>{t.coverage}</PageHelp>
      {enabled && can && s.profile?.permissions.includes('payment.receipt.create') ? (
        <HeaderActions>
          <Link className="button-link" href={{ pathname: '/payments/receipts/new' }}>
            {t.new}
          </Link>
        </HeaderActions>
      ) : null}
      <form
        aria-label={t.filter}
        className="card filter-form"
        onSubmit={(e) => {
          e.preventDefault();
          const p = receiptFilters(draft);
          setInvalid(!p);
          if (p) {
            setFilters(p);
            setCursors([null]);
          }
        }}
      >
        {(['document_no', 'invoice_document_no'] as const).map(field)}
        <label>
          {t.status}
          <select
            value={draft.status}
            disabled={!visible}
            onChange={(e) => setDraft({ ...draft, status: e.target.value })}
          >
            <option value="">{t.all}</option>
            {Object.entries(t.states).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <div className="filter-actions">
          <IconButton
            icon="search"
            tone="primary"
            label={t.apply}
            type="submit"
            disabled={!visible}
          />
        </div>
        <details className="filter-more">
          <summary>{t.moreFilters}</summary>
          <div className="filter-form">
            {(['method_code', 'received_from', 'received_to'] as const).map(field)}
          </div>
          <ReceiptCustomerPicker
            enabled={visible}
            frame={frame}
            selected={customer}
            onChange={(value) => {
              setCustomer(value);
              setDraft({ ...draft, customer_id: value?.id ?? '' });
            }}
          />
        </details>
      </form>
      {invalid ? <Notice kind="error">{t.invalid}</Notice> : null}
      {visible && busy ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {visible && query.isError ? (
        <Notice kind="error">
          {withErrorTrace(t.error, query.error instanceof ApiError ? query.error : {})}{' '}
          <button type="button" disabled={busy} onClick={() => void query.refetch()}>
            {t.retry}
          </button>{' '}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setCursors([null]);
              if (!cursor) void query.refetch();
            }}
          >
            {t.refresh}
          </button>
        </Notice>
      ) : null}
      {visible && !busy && query.isSuccess ? (
        <>
          {query.data.items.length ? (
            <div className="table-wrap">
              <table>
                <caption>{t.title}</caption>
                <thead>
                  <tr>
                    {[t.document_no, t.invoice, t.method, t.received, t.status].map((v) => (
                      <th key={v} scope="col">
                        {v}
                      </th>
                    ))}
                    <th scope="col" className="num">
                      {t.amount}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.items.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link
                          href={{
                            pathname: `/payments/receipts/${row.id}`,
                            ...(row.payment_kind === 'NONCASH'
                              ? { query: { kind: 'noncash' } }
                              : {}),
                          }}
                        >
                          {row.document_no}
                        </Link>
                      </td>
                      <td>{row.invoice_document_no}</td>
                      <td>{row.method_name}</td>
                      <td>{formatDateTime(row.received_at)}</td>
                      <td>
                        <StatusBadge status={row.status}>{t.states[row.status]}</StatusBadge>
                      </td>
                      <td className="num">{rupiah(row.total_amount, locale)}</td>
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
      <nav aria-label={t.title}>
        <IconButton
          icon="back"
          label={t.previous}
          disabled={!visible || busy || cursors.length < 2}
          onClick={() => setCursors(cursors.slice(0, -1))}
        />
        <IconButton
          icon="next"
          label={t.next}
          disabled={!visible || busy || !query.isSuccess || !query.data.next}
          onClick={() => {
            if (query.data?.next) setCursors([...cursors, query.data.next]);
          }}
        />
      </nav>
    </section>
  );
}
