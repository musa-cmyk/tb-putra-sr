'use client';

import { Button, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale, type Locale } from '../../lib/i18n';
import { useSession } from '../../providers';
import {
  BUCKETS,
  agingCsv,
  receivableMessages,
  rupiah,
  type Aging,
  type AgingCustomer,
  type AgingFilter,
} from './receivables-model';
import { Icon } from '../../components/icons';
import { HeaderActions, IconButton, IconLink, PageHelp } from '../../components/tidy';

// CRD-01c (REC-01 /finance/receivables, Lock API PAY-07). Read only: who owes what and how late.

function downloadCsv(data: Aging, locale: Locale) {
  const blob = new Blob([agingCsv(data, receivableMessages(locale))], {
    type: 'text/csv;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `umur-piutang-${data.as_of_date}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function Late({ row, locale }: { row: AgingCustomer; locale: Locale }) {
  const t = receivableMessages(locale);
  return (
    <>
      {row.open_invoices}
      {row.overdue_invoices ? ` (${row.overdue_invoices} ${t.late})` : ''}
    </>
  );
}

export function AgingView({
  data,
  locale,
  onDownload,
}: {
  data: Aging;
  locale: Locale;
  onDownload?: () => void;
}) {
  const t = receivableMessages(locale);
  const money = (v: string) => rupiah(v, locale);
  const detail = (row: AgingCustomer) => (
    <IconLink
      icon="open"
      label={`${t.detail} ${row.name}`}
      href={{ pathname: `/finance/receivables/${row.customer_id}` }}
    />
  );
  return (
    <section className="stack" aria-label={t.title}>
      <dl className="card fact-row">
        <div>
          <dt>{t.outstanding}</dt>
          <dd>
            <strong>{money(data.totals.outstanding)}</strong>
          </dd>
        </div>
        {BUCKETS.map((b) => (
          <div key={b}>
            <dt>{t.buckets[b]}</dt>
            <dd>{money(data.totals[b])}</dd>
          </div>
        ))}
      </dl>
      <PageHelp>{`${t.intro} ${t.holdNote.replace('{days}', String(data.grace_days))}`}</PageHelp>
      {onDownload && data.customers.length ? (
        <HeaderActions>
          <Button type="button" className="secondary" onClick={onDownload}>
            <Icon name="download" size={18} />
            {t.csv}
          </Button>
        </HeaderActions>
      ) : null}
      {!data.customers.length ? <p>{t.empty}</p> : null}
      {data.customers.length ? (
        <>
          <div className="table-wrap inventory-ledger-table" tabIndex={0}>
            <table aria-label={t.title}>
              <thead>
                <tr>
                  <th scope="col">{t.customer}</th>
                  {BUCKETS.map((b) => (
                    <th scope="col" className="num" key={b}>
                      {t.buckets[b]}
                    </th>
                  ))}
                  <th scope="col" className="num">
                    {t.outstanding}
                  </th>
                  <th scope="col">{t.status}</th>
                  <th scope="col">
                    <span className="sr-only">{t.detail}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.customers.map((row) => (
                  <tr key={row.customer_id}>
                    <td>
                      <strong>{row.name}</strong>
                      <span className="inventory-secondary">{row.customer_no}</span>
                    </td>
                    {BUCKETS.map((b) => (
                      <td className="num" key={b}>
                        {row.buckets[b] === '0.00' ? '–' : money(row.buckets[b])}
                      </td>
                    ))}
                    <td className="num">
                      <strong>{money(row.outstanding)}</strong>
                      <span className="inventory-secondary">
                        <Late row={row} locale={locale} /> {t.invoiceUnit}
                      </span>
                      {row.credit_balance !== '0.00' ? (
                        <span className="inventory-secondary">
                          {t.overpaid} {money(row.credit_balance)}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      <StatusBadge status={row.state}>{t.states[row.state]}</StatusBadge>
                    </td>
                    <td>{detail(row)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t.total}</th>
                  {BUCKETS.map((b) => (
                    <td className="num" key={b}>
                      {money(data.totals[b])}
                    </td>
                  ))}
                  <td className="num">
                    <strong>{money(data.totals.outstanding)}</strong>
                  </td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
          <ul className="inventory-ledger-cards" aria-label={t.title}>
            {data.customers.map((row) => (
              <li className="card inventory-ledger-card" key={row.customer_id}>
                <div className="inventory-card-heading">
                  <div>
                    <strong>{row.name}</strong>
                    <span className="inventory-secondary">{row.customer_no}</span>
                  </div>
                  <StatusBadge status={row.state}>{t.states[row.state]}</StatusBadge>
                </div>
                <dl className="card fact-row">
                  <div>
                    <dt>{t.outstanding}</dt>
                    <dd>
                      <strong>{money(row.outstanding)}</strong>
                    </dd>
                  </div>
                  {BUCKETS.filter((b) => row.buckets[b] !== '0.00').map((b) => (
                    <div key={b}>
                      <dt>{t.buckets[b]}</dt>
                      <dd>{money(row.buckets[b])}</dd>
                    </div>
                  ))}
                  <div>
                    <dt>{t.invoices}</dt>
                    <dd>
                      <Late row={row} locale={locale} />
                    </dd>
                  </div>
                  {row.oldest_due_date ? (
                    <div>
                      <dt>{t.oldest}</dt>
                      <dd>{row.oldest_due_date}</dd>
                    </div>
                  ) : null}
                </dl>
                {detail(row)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export function ReceivableAging() {
  const { locale } = useLocale();
  const t = receivableMessages(locale);
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const [only, setOnly] = useState<AgingFilter>('OUTSTANDING');
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState<Aging | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!accessToken || !companyId) return;
    setLoading(true);
    setProblem(null);
    try {
      const params = new URLSearchParams({ only, ...(q ? { q } : {}) });
      const response = await apiRequest<Aging>(`/api/v1/receivables?${params}`, {
        accessToken,
        companyId,
      });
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
  }, [accessToken, companyId, only, q, t.scope, t.unknown]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Protected permission="finance.receivable.read">
      <AppHeader />
      <PageShell eyebrow="REC-01" title={t.title}>
        <form
          className="card filter-form"
          aria-label={t.filterForm}
          onSubmit={(event) => {
            event.preventDefault();
            setQ(draft.trim().slice(0, 100));
          }}
        >
          <label className="field">
            <span>{t.filter}</span>
            <select value={only} onChange={(e) => setOnly(e.target.value as AgingFilter)}>
              {(['OUTSTANDING', 'OVERDUE', 'ALL'] as const).map((k) => (
                <option key={k} value={k}>
                  {t.filters[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t.search}</span>
            <input type="search" value={draft} onChange={(e) => setDraft(e.target.value)} />
          </label>
          <div className="filter-actions">
            <IconButton
              icon="search"
              tone="primary"
              label={t.apply}
              type="submit"
              disabled={loading}
            />
            <IconButton
              icon="refresh"
              label={t.refresh}
              disabled={loading}
              onClick={() => void load()}
            />
          </div>
        </form>
        {loading ? (
          <p role="status" className="loading-text">
            {t.loading}
          </p>
        ) : null}
        {problem ? <Notice kind="error">{problem}</Notice> : null}
        {data ? (
          <AgingView data={data} locale={locale} onDownload={() => downloadCsv(data, locale)} />
        ) : null}
      </PageShell>
    </Protected>
  );
}
