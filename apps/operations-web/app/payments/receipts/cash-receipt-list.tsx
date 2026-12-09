'use client';
import { useState } from 'react';
import { ReceiptCustomerPicker } from './receipt-customer-picker';
import type { ReceiptCustomer } from './receipt-customer-api';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useSession } from '../../providers';
import { useLocale } from '../../lib/i18n';
import { withErrorTrace } from '../../lib/error-feedback';
import { ApiError } from '../../lib/api';
import { paymentScope } from './cash-payment-api';
import { listCashReceipts, receiptFilters, emptyFilters } from './cash-receipt-list-api';
import { receiptListMessages } from './cash-receipt-list-i18n';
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
    { locale } = useLocale(),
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
  return (
    <section className="card stack" aria-busy={visible && busy}>
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      {!can ? <Notice kind="error">{t.forbidden}</Notice> : null}
      <p>{t.coverage}</p>
      {enabled && can && s.profile?.permissions.includes('payment.receipt.create') ? (
        <Link className="button-link" href={{ pathname: '/payments/receipts/new' }}>
          {t.new}
        </Link>
      ) : null}
      <form
        aria-label={t.filter}
        className="stack"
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
        {(
          [
            'document_no',
            'invoice_document_no',
            'method_code',
            'received_from',
            'received_to',
          ] as const
        ).map((key) => (
          <label key={key}>
            {t[key]}
            <input
              value={draft[key]}
              type={key.startsWith('received_') ? 'datetime-local' : 'text'}
              disabled={!visible}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
            />
          </label>
        ))}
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
        <ReceiptCustomerPicker
          enabled={visible}
          frame={frame}
          selected={customer}
          onChange={(value) => {
            setCustomer(value);
            setDraft({ ...draft, customer_id: value?.id ?? '' });
          }}
        />
        <button disabled={!visible}>{t.apply}</button>
      </form>
      {invalid ? <Notice kind="error">{t.invalid}</Notice> : null}
      {visible && busy ? <p role="status">{t.loading}</p> : null}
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
          <p>
            {t.asOf}: {query.data.dataAsOf}
          </p>
          {query.data.items.length ? (
            <div className="table-scroll">
              <table>
                <caption>{t.title}</caption>
                <thead>
                  <tr>
                    {[t.document_no, t.invoice, t.method, t.received, t.status, t.amount].map(
                      (v) => (
                        <th key={v} scope="col">
                          {v}
                        </th>
                      ),
                    )}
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
                      <td>
                        {row.method_code} — {row.method_name}
                      </td>
                      <td>{row.received_at}</td>
                      <td>{t.states[row.status]}</td>
                      <td>{row.total_amount}</td>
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
        <button
          type="button"
          disabled={!visible || busy || cursors.length < 2}
          onClick={() => setCursors(cursors.slice(0, -1))}
        >
          {t.previous}
        </button>
        <button
          type="button"
          disabled={!visible || busy || !query.isSuccess || !query.data.next}
          onClick={() => {
            if (query.data?.next) setCursors([...cursors, query.data.next]);
          }}
        >
          {t.next}
        </button>
      </nav>
    </section>
  );
}
