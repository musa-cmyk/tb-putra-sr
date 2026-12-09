'use client';

import Link from 'next/link';
import { Button, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { ApiError, apiRequest } from '../../../lib/api';
import { useLocale, type Locale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import { receivableMessages, rupiah, type CustomerLedger } from '../receivables-model';
import { DepositPay } from './deposit-pay';

// CRD-01c (Lock API PAY-08): one customer's immutable receivable sub-ledger with open invoices.

export function LedgerView({
  data,
  locale,
  formatDateTime,
  canPay,
}: {
  data: CustomerLedger;
  locale: Locale;
  formatDateTime: (value: string) => string;
  canPay: boolean;
}) {
  const t = receivableMessages(locale);
  const money = (v: string) => rupiah(v, locale);
  return (
    <section className="stack">
      <dl className="master-definition-grid">
        <div>
          <dt>{t.customer}</dt>
          <dd>
            <strong>{data.customer.name}</strong>
            <span className="inventory-secondary">{data.customer.customer_no}</span>
          </dd>
        </div>
        <div>
          <dt>{t.balance}</dt>
          <dd>
            <strong>{money(data.balance)}</strong>
          </dd>
        </div>
        <div>
          <dt>{t.limit}</dt>
          <dd>{data.credit ? money(data.credit.credit_limit) : t.noProfile}</dd>
        </div>
        <div>
          <dt>{t.term}</dt>
          <dd>{data.credit ? `${data.credit.payment_term_days} ${t.days}` : t.noProfile}</dd>
        </div>
      </dl>
      <p className="muted">
        {t.asOf} {data.as_of_date}.
      </p>
      {canPay && data.open_invoices.length ? (
        <div className="page-actions">
          <Link className="button-link" href={{ pathname: '/payments/receipts/new' }}>
            {t.pay}
          </Link>
        </div>
      ) : null}

      <h2 className="section-title">{t.openInvoices}</h2>
      {data.open_invoices.length ? (
        <div className="table-wrap" tabIndex={0}>
          <table aria-label={t.openInvoices}>
            <thead>
              <tr>
                <th scope="col">{t.invoice}</th>
                <th scope="col">{t.invoiceDate}</th>
                <th scope="col">{t.dueDate}</th>
                <th scope="col">{t.original}</th>
                <th scope="col">{t.remaining}</th>
                <th scope="col">{t.daysLate}</th>
              </tr>
            </thead>
            <tbody>
              {data.open_invoices.map((i) => (
                <tr key={i.id}>
                  <td className="mono">{i.document_no}</td>
                  <td>{i.invoice_date}</td>
                  <td>{i.due_date}</td>
                  <td>{money(i.original_amount)}</td>
                  <td>
                    <strong>{money(i.balance)}</strong>
                  </td>
                  <td>
                    {i.bucket ? <StatusBadge>{t.buckets[i.bucket]}</StatusBadge> : null}
                    {i.days_past_due ? ` ${i.days_past_due} ${t.days}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t.noOpen}</p>
      )}

      <h2 className="section-title">{t.history}</h2>
      <p className="muted">{t.historyNote}</p>
      {data.entries.length ? (
        <div className="table-wrap" tabIndex={0}>
          <table aria-label={t.history}>
            <thead>
              <tr>
                <th scope="col">{t.when}</th>
                <th scope="col">{t.kind}</th>
                <th scope="col">{t.invoice}</th>
                <th scope="col">{t.receipt}</th>
                <th scope="col">{t.change}</th>
                <th scope="col">{t.after}</th>
              </tr>
            </thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.id}>
                  <td>{formatDateTime(e.occurred_at)}</td>
                  <td>{t.entries[e.entry_type] ?? e.entry_type}</td>
                  <td className="mono">{e.invoice_document_no ?? '–'}</td>
                  <td className="mono">{e.receipt_document_no ?? '–'}</td>
                  <td>{money(e.amount_delta)}</td>
                  <td>
                    <strong>{money(e.running_balance)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t.noHistory}</p>
      )}
    </section>
  );
}

export function CustomerReceivableLedger({ customerId }: { customerId: string }) {
  const { locale, formatDateTime } = useLocale();
  const t = receivableMessages(locale);
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const [data, setData] = useState<CustomerLedger | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!accessToken || !companyId) return;
    setLoading(true);
    setProblem(null);
    try {
      const response = await apiRequest<CustomerLedger>(
        `/api/v1/customers/${encodeURIComponent(customerId)}/receivable-ledger`,
        { accessToken, companyId },
      );
      setData(response.data);
    } catch (error) {
      setData(null);
      setProblem(
        error instanceof ApiError
          ? error.code === 'SCOPE_FORBIDDEN'
            ? t.scope
            : error.message
          : t.unknown,
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, companyId, customerId, t.scope, t.unknown]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Protected permission="finance.receivable.read">
      <AppHeader />
      <PageShell eyebrow="PAY-08" title={data ? data.customer.name : t.title}>
        <p>
          <Link className="button-link secondary-link" href="/finance/receivables">
            {t.back}
          </Link>
        </p>
        <div className="page-actions">
          <Button type="button" disabled={loading} onClick={() => void load()}>
            {t.refresh}
          </Button>
        </div>
        {loading ? <p role="status">{t.loading}</p> : null}
        {problem ? <Notice kind="error">{problem}</Notice> : null}
        {data ? (
          <LedgerView
            data={data}
            locale={locale}
            formatDateTime={(v) => formatDateTime(v, 'medium')}
            canPay={Boolean(profile?.permissions.includes('payment.receipt.create'))}
          />
        ) : null}
        {data ? (
          <DepositPay
            locale={locale}
            customerId={customerId}
            invoices={data.open_invoices}
            onDone={() => void load()}
          />
        ) : null}
      </PageShell>
    </Protected>
  );
}
