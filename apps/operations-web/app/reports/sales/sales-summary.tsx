'use client';

import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { LineChart, fillDays } from '../../components/line-chart';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale, type Locale } from '../../lib/i18n';
import { useSession } from '../../providers';
import {
  presetRange,
  quantity,
  rupiah,
  salesCsv,
  salesMessages,
  type BranchRef,
  type Preset,
  type SalesSummary,
} from './sales-summary-model';
import { Icon } from '../../components/icons';
import { HeaderActions, IconButton } from '../../components/tidy';

// RPT-SALES-01 (RPT-01 preview; PRD-RPT-001/002, BR-12.01..12.08). Read only.
// COST-01: net sales after settled returns; gross profit with `report.margin.read`.

export function SalesSummaryView({ data, locale }: { data: SalesSummary; locale: Locale }) {
  const t = salesMessages(locale);
  const money = (v: string) => rupiah(v, locale);
  const totals = data.totals;
  return (
    <section className="stack" aria-label={t.title}>
      <dl className="card fact-row" aria-label={t.total}>
        <div>
          <dt>{t.sales}</dt>
          <dd>
            <strong>{money(totals.booked_sales)}</strong>
          </dd>
        </div>
        <div>
          <dt>{t.invoices}</dt>
          <dd>{totals.invoices}</dd>
        </div>
        <div>
          <dt>{t.average}</dt>
          <dd>{money(totals.average_sale)}</dd>
        </div>
        <div>
          <dt>{t.cash}</dt>
          <dd>{money(totals.cash_sales)}</dd>
        </div>
        <div>
          <dt>{t.credit}</dt>
          <dd>{money(totals.credit_sales)}</dd>
        </div>
        <div>
          <dt>{t.discount}</dt>
          <dd>{money(totals.discount_total)}</dd>
        </div>
        <div>
          <dt>{t.collected}</dt>
          <dd>{totals.collected === null ? '–' : money(totals.collected)}</dd>
        </div>
        <div>
          <dt>{t.voided}</dt>
          <dd>
            {money(totals.voided_amount)}
            <span className="inventory-secondary">
              {t.voidNote.replace('{n}', String(totals.voided_invoices))}
            </span>
          </dd>
        </div>
        {totals.void_refunds !== '0.00' ? (
          <div>
            <dt>{t.refunds}</dt>
            <dd>{money(totals.void_refunds)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t.returns}</dt>
          <dd>
            {money(totals.returns_value)}
            <span className="inventory-secondary">
              {t.returnNote.replace('{n}', String(totals.returns_settled))}
            </span>
          </dd>
        </div>
        <div>
          <dt>{t.netSales}</dt>
          <dd>
            <strong>{money(totals.net_sales)}</strong>
          </dd>
        </div>
      </dl>
      <p className="muted">
        {t.period}:{' '}
        {data.period.from === data.period.to
          ? data.period.from
          : `${data.period.from} – ${data.period.to}`}
        . {t.basis}
      </p>
      <ProfitView data={data} locale={locale} />

      {!data.days.length ? <p>{t.none}</p> : null}
      {data.days.length > 1 ? (
        <>
          <h2 className="section-title">{t.perDay}</h2>
          <LineChart
            label={t.sales}
            locale={locale}
            points={fillDays(
              data.period.from,
              data.period.to,
              new Map(data.days.map((d) => [d.date, Number(d.booked_sales)])),
            )}
          />
          <div className="table-wrap" tabIndex={0}>
            <table aria-label={t.perDay}>
              <thead>
                <tr>
                  <th scope="col">{t.date}</th>
                  <th scope="col">{t.invoices}</th>
                  <th scope="col" className="num">
                    {t.sales}
                  </th>
                  <th scope="col">{t.voided}</th>
                  <th scope="col">{t.returns}</th>
                  {totals.collected !== null ? <th scope="col">{t.collected}</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.days.map((d) => (
                  <tr key={d.date}>
                    <td>{d.date}</td>
                    <td>{d.invoices}</td>
                    <td>
                      <strong>{money(d.booked_sales)}</strong>
                    </td>
                    <td>{d.voided_amount === '0.00' ? '–' : money(d.voided_amount)}</td>
                    <td>{d.returns_value === '0.00' ? '–' : money(d.returns_value)}</td>
                    {d.collected !== null ? <td className="num">{money(d.collected)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <h2 className="section-title">{t.perMethod}</h2>
      {data.payments_by_method === null ? (
        <p className="muted">{t.noPayments}</p>
      ) : data.payments_by_method.length ? (
        <div className="table-wrap" tabIndex={0}>
          <table aria-label={t.perMethod}>
            <thead>
              <tr>
                <th scope="col">{t.method}</th>
                <th scope="col">{t.receipts}</th>
                <th scope="col">{t.amount}</th>
              </tr>
            </thead>
            <tbody>
              {data.payments_by_method.map((m) => (
                <tr key={m.code}>
                  <td>{m.name}</td>
                  <td>{m.receipts}</td>
                  <td className="num">{money(m.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>–</p>
      )}

      {data.branches.length > 1 ? (
        <>
          <h2 className="section-title">{t.perBranch}</h2>
          <div className="table-wrap" tabIndex={0}>
            <table aria-label={t.perBranch}>
              <thead>
                <tr>
                  <th scope="col">{t.branch}</th>
                  <th scope="col">{t.invoices}</th>
                  <th scope="col" className="num">
                    {t.sales}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.branches.map((b) => (
                  <tr key={b.branch_id}>
                    <td>{b.name}</td>
                    <td>{b.invoices}</td>
                    <td className="num">{money(b.booked_sales)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      {data.top_products.length ? (
        <>
          <h2 className="section-title">{t.top}</h2>
          <div className="table-wrap" tabIndex={0}>
            <table aria-label={t.top}>
              <thead>
                <tr>
                  <th scope="col">{t.product}</th>
                  <th scope="col" className="num">
                    {t.qty}
                  </th>
                  <th scope="col" className="num">
                    {t.orders}
                  </th>
                  <th scope="col" className="num">
                    {t.sales}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.top_products.map((p) => (
                  <tr key={p.sku_id}>
                    <td>
                      {p.name}
                      <span className="inventory-secondary">{p.sku}</span>
                    </td>
                    <td>
                      {quantity(p.qty_base, locale)} {p.unit}
                    </td>
                    <td>{p.orders}</td>
                    <td className="num">{money(p.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}

function ProfitView({ data, locale }: { data: SalesSummary; locale: Locale }) {
  const t = salesMessages(locale);
  const money = (v: string) => rupiah(v, locale);
  const p = data.profit;
  if (!p) return <p className="muted">{t.noMargin}</p>;
  const lines = (n: number) => t.lines.replace('{n}', String(n));
  return (
    <>
      <h2 className="section-title">{t.profitTitle}</h2>
      <p className="tip-text">{t.profitIntro}</p>
      <dl className="card fact-row" aria-label={t.profitTitle}>
        <div>
          <dt>{t.goodsSales}</dt>
          <dd>{money(p.goods_sales)}</dd>
        </div>
        <div>
          <dt>{t.cogs}</dt>
          <dd>{money(p.cogs)}</dd>
        </div>
        {p.returns_value !== '0.00' ? (
          <>
            <div>
              <dt>{t.returnsValue}</dt>
              <dd>{money(p.returns_value)}</dd>
            </div>
            <div>
              <dt>{t.returnsCost}</dt>
              <dd>{money(p.returns_cost)}</dd>
            </div>
            <div>
              <dt>{t.netGoods}</dt>
              <dd>{money(p.net_goods_sales)}</dd>
            </div>
            <div>
              <dt>{t.netCogs}</dt>
              <dd>{money(p.net_cogs)}</dd>
            </div>
          </>
        ) : null}
        <div>
          <dt>{t.grossProfit}</dt>
          <dd>
            <strong>{money(p.gross_profit)}</strong>
          </dd>
        </div>
        <div>
          <dt>{t.margin}</dt>
          <dd>
            {p.margin_percent === null
              ? '–'
              : `${p.margin_percent.replace('.', locale === 'en-US' ? '.' : ',')}%`}
          </dd>
        </div>
      </dl>
      {p.not_delivered.lines || p.unknown_cost.lines || p.unknown_cost_returns !== '0.00' ? (
        <Notice>
          <ul>
            {p.not_delivered.lines ? (
              <li>
                {t.notDelivered}: {money(p.not_delivered.sales)} ({lines(p.not_delivered.lines)})
              </li>
            ) : null}
            {p.unknown_cost.lines ? (
              <li>
                {t.unknownCost}: {money(p.unknown_cost.sales)} ({lines(p.unknown_cost.lines)})
              </li>
            ) : null}
            {p.unknown_cost_returns !== '0.00' ? (
              <li>
                {t.unknownReturns}: {money(p.unknown_cost_returns)}
              </li>
            ) : null}
          </ul>
        </Notice>
      ) : null}
    </>
  );
}

export function SalesSummaryReport() {
  const { locale } = useLocale();
  const t = salesMessages(locale);
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const [preset, setPreset] = useState<Preset>('TODAY');
  const initial = presetRange('TODAY', new Date());
  const [draft, setDraft] = useState(initial);
  const [range, setRange] = useState(initial);
  const [branch, setBranch] = useState('');
  const [branches, setBranches] = useState<BranchRef[]>([]);
  const [data, setData] = useState<SalesSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!accessToken || !companyId) return;
    setLoading(true);
    setProblem(null);
    try {
      const params = new URLSearchParams({ ...range, ...(branch ? { branch_id: branch } : {}) });
      const response = await apiRequest<SalesSummary>(`/api/v1/reports/sales-summary?${params}`, {
        accessToken,
        companyId,
      });
      setData(response.data);
      if (response.data.scope.all_allowed) setBranches(response.data.scope.branches);
    } catch (error) {
      setData(null);
      setProblem(error instanceof ApiError ? error.message : t.unknown);
    } finally {
      setLoading(false);
    }
  }, [accessToken, companyId, range, branch, t.unknown]);
  useEffect(() => {
    void load();
  }, [load]);

  function download() {
    if (!data) return;
    const blob = new Blob([salesCsv(data, t, profile?.user.username ?? '')], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `laporan-penjualan-${data.period.from}-${data.period.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Protected permission="report.read">
      <AppHeader />
      <PageShell eyebrow="RPT-01" title={t.title} help={t.intro}>
        <form
          className="card filter-form"
          aria-label={t.filterForm}
          onSubmit={(event) => {
            event.preventDefault();
            setRange(preset === 'CUSTOM' ? draft : presetRange(preset, new Date()));
          }}
        >
          <label className="field">
            <span>{t.period}</span>
            <select
              value={preset}
              onChange={(e) => {
                const next = e.target.value as Preset;
                setPreset(next);
                if (next !== 'CUSTOM') {
                  const r = presetRange(next, new Date());
                  setDraft(r);
                  setRange(r);
                }
              }}
            >
              {(['TODAY', 'YESTERDAY', 'LAST7', 'THIS_MONTH', 'CUSTOM'] as const).map((k) => (
                <option key={k} value={k}>
                  {t.presets[k]}
                </option>
              ))}
            </select>
          </label>
          {preset === 'CUSTOM' ? (
            <>
              <label className="field">
                <span>{t.from}</span>
                <input
                  type="date"
                  value={draft.from}
                  onChange={(e) => setDraft({ ...draft, from: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{t.to}</span>
                <input
                  type="date"
                  value={draft.to}
                  onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                />
              </label>
            </>
          ) : null}
          {branches.length > 1 ? (
            <label className="field">
              <span>{t.branch}</span>
              <select value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">{t.allBranches}</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="filter-actions">
            <IconButton
              icon="search"
              tone="primary"
              label={t.show}
              type="submit"
              disabled={loading}
            />
          </div>
        </form>
        {data ? (
          <HeaderActions>
            <Button type="button" className="secondary" onClick={download}>
              <Icon name="download" size={18} />
              {t.csv}
            </Button>
          </HeaderActions>
        ) : null}
        {loading ? (
          <p role="status" className="loading-text">
            {t.loading}
          </p>
        ) : null}
        {problem ? <Notice kind="error">{problem}</Notice> : null}
        {data ? <SalesSummaryView data={data} locale={locale} /> : null}
      </PageShell>
    </Protected>
  );
}
