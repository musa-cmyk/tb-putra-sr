'use client';
import { useInventoryErrorMessage } from '../inventory-errors';

import Link from 'next/link';
import { useLocale } from '../../lib/i18n';
import { Quantity } from '../../components/quantity';
import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useMemo, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import {
  InventoryApiError,
  listStockBalances,
  type InventoryContext,
  type StockBalance,
} from '../inventory-api';
import { usePlaceNames } from '../../lib/place-names';
import { useInventoryText } from '../inventory-i18n';
import { LocationSelect, WarehouseSelect } from '../stock-lookup';

interface StockFilters {
  search: string;
  branchId: string;
  warehouseId: string;
  locationId: string;
}

const initialFilters: StockFilters = {
  search: '',
  branchId: '',
  warehouseId: '',
  locationId: '',
};

function displayWarehouse(item: StockBalance, fallback: string) {
  if (!item.warehouse_id) return fallback;
  return item.warehouse_name
    ? `${item.warehouse_code ?? ''} — ${item.warehouse_name}`.replace(/^ — /, '')
    : (item.warehouse_code ?? item.warehouse_id);
}

function StockState({ item }: { item: StockBalance }) {
  const t = useInventoryText();
  return item.negative_stock_anomaly ? (
    <span className="stock-anomaly" role="status">
      <span aria-hidden="true">⚠</span> {t('negativeAnomaly')}
    </span>
  ) : (
    <StatusBadge>{t('normal')}</StatusBadge>
  );
}

function StockTrace({ item }: { item: StockBalance }) {
  const t = useInventoryText();
  const { formatDateTime } = useLocale();
  const { profile } = useSession();
  const query = {
    sku_id: item.sku_id,
    stock_location_id: item.stock_location_id,
    ...(item.warehouse_id ? { warehouse_id: item.warehouse_id } : {}),
  };
  return (
    <span className="inventory-source-evidence">
      <span>
        {t('balanceUpdated')}: {formatDateTime(item.updated_at, 'medium')}
      </span>
      {profile?.permissions.includes('inventory.ledger.read') ? (
        <Link
          className="button-link secondary-link compact"
          href={{ pathname: '/inventory/ledger', query }}
        >
          {t('viewLedger')}
        </Link>
      ) : null}
    </span>
  );
}

function StockTable({ items }: { items: StockBalance[] }) {
  const t = useInventoryText();
  return (
    <div className="table-wrap inventory-stock-table" tabIndex={0}>
      <table aria-label={t('results')}>
        <thead>
          <tr>
            <th scope="col">{t('sku')}</th>
            <th scope="col">{t('product')}</th>
            <th scope="col">{t('warehouse')}</th>
            <th scope="col">{t('location')}</th>
            <th scope="col">{t('baseUom')}</th>
            <th scope="col">{t('onHand')}</th>
            <th scope="col">{t('reserved')}</th>
            <th scope="col">{t('available')}</th>
            <th scope="col">{t('stockStatus')}</th>
            <th scope="col">{t('latestActivity')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={`${item.sku_id}:${item.stock_location_id}`}>
              <td>
                <strong>{item.sku}</strong>
              </td>
              <td>
                {item.product_name}
                <span className="inventory-secondary">{item.product_code}</span>
              </td>
              <td>{displayWarehouse(item, t('noWarehouse'))}</td>
              <td>
                {item.location_code} — {item.location_name}
              </td>
              <td>
                {item.base_unit_code} — {item.base_unit_name}
              </td>
              <td>
                <Quantity value={item.on_hand} />
              </td>
              <td>
                <Quantity value={item.reserved} />
              </td>
              <td>
                <Quantity value={item.available} />
              </td>
              <td>
                <StockState item={item} />
              </td>
              <td>
                <StockTrace item={item} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StockCards({ items }: { items: StockBalance[] }) {
  const t = useInventoryText();
  return (
    <ul className="inventory-stock-cards" aria-label={t('results')}>
      {items.map((item) => (
        <li className="card inventory-stock-card" key={`${item.sku_id}:${item.stock_location_id}`}>
          <div className="inventory-card-heading">
            <div>
              <strong>{item.sku}</strong>
              <span>{item.product_name}</span>
            </div>
            <StockState item={item} />
          </div>
          <dl className="inventory-card-grid">
            <div>
              <dt>{t('warehouse')}</dt>
              <dd>{displayWarehouse(item, t('noWarehouse'))}</dd>
            </div>
            <div>
              <dt>{t('location')}</dt>
              <dd>
                {item.location_code} — {item.location_name}
              </dd>
            </div>
            <div>
              <dt>{t('baseUom')}</dt>
              <dd>{item.base_unit_code}</dd>
            </div>
            <div>
              <dt>{t('onHand')}</dt>
              <dd>
                <Quantity value={item.on_hand} />
              </dd>
            </div>
            <div>
              <dt>{t('reserved')}</dt>
              <dd>
                <Quantity value={item.reserved} />
              </dd>
            </div>
            <div>
              <dt>{t('available')}</dt>
              <dd>
                <Quantity value={item.available} />
              </dd>
            </div>
            <div>
              <dt>{t('latestActivity')}</dt>
              <dd>
                <StockTrace item={item} />
              </dd>
            </div>
          </dl>
        </li>
      ))}
    </ul>
  );
}

export function CurrentStockContent() {
  const { accessToken, profile } = useSession();
  const t = useInventoryText();
  const errorMessage = useInventoryErrorMessage();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [draft, setDraft] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);

  const stock = useQuery({
    queryKey: ['inventory-current-stock', companyId, filters, cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listStockBalances(context!, {
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.branchId ? { branchId: filters.branchId } : {}),
        ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
        ...(filters.locationId ? { locationId: filters.locationId } : {}),
        ...(cursor ? { cursor } : {}),
      }),
  });

  const places = usePlaceNames();
  const hasFilters = Object.values(filters).some(Boolean);
  const forbidden =
    stock.error instanceof InventoryApiError &&
    ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(stock.error.code);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({
      search: draft.search.trim(),
      branchId: draft.branchId,
      warehouseId: draft.warehouseId,
      locationId: draft.locationId,
    });
    setCursor(undefined);
    setHistory([]);
  }

  function clearFilters() {
    setDraft(initialFilters);
    setFilters(initialFilters);
    setCursor(undefined);
    setHistory([]);
  }

  return (
    <PageShell eyebrow={t('eyebrow')} title={t('currentStock')}>
      <section className="card inventory-filters" aria-labelledby="inventory-filter-heading">
        <h2 id="inventory-filter-heading">{t('filters')}</h2>
        <form onSubmit={applyFilters}>
          <div className="inventory-filter-grid">
            <div className="field inventory-search-field">
              <label htmlFor="inventory-search">{t('search')}</label>
              <input
                id="inventory-search"
                value={draft.search}
                placeholder={t('searchHint')}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, search: event.target.value }))
                }
              />
            </div>
            <div className="field">
              <label htmlFor="inventory-branch">{t('branch')}</label>
              <select
                id="inventory-branch"
                value={draft.branchId}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, branchId: event.target.value }))
                }
              >
                <option value="">{t('allBranches')}</option>
                {places.branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </div>
            <WarehouseSelect
              any
              label={t('warehouse')}
              value={draft.warehouseId}
              onChange={(warehouseId) =>
                setDraft((current) => ({ ...current, warehouseId, locationId: '' }))
              }
            />
            <LocationSelect
              any
              label={t('rack')}
              warehouseId={draft.warehouseId}
              value={draft.locationId}
              onChange={(locationId) => setDraft((current) => ({ ...current, locationId }))}
            />
          </div>
          <div className="page-actions">
            <button type="submit">{t('applyFilters')}</button>
            <button type="button" className="secondary" onClick={clearFilters}>
              {t('clearFilters')}
            </button>
          </div>
        </form>
      </section>

      <section
        className="inventory-results"
        aria-live="polite"
        aria-busy={stock.isLoading}
        aria-label={t('results')}
      >
        {stock.isLoading ? (
          <div className="loading" role="status">
            {t('loading')}
          </div>
        ) : null}
        {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
        {stock.isError && !forbidden ? (
          <Notice kind="error">
            {errorMessage(stock.error, t('unavailable'))}{' '}
            <button className="secondary inline-action" onClick={() => void stock.refetch()}>
              {t('retry')}
            </button>
          </Notice>
        ) : null}
        {stock.isSuccess && stock.data?.items.length === 0 ? (
          <Notice>{hasFilters ? t('filteredEmpty') : t('empty')}</Notice>
        ) : null}
        {stock.isSuccess && stock.data?.items.length ? (
          <>
            <p className="inventory-freshness">
              {t('dataAsOf')} {new Date(stock.data.dataAsOf).toLocaleString()} ·{' '}
              {stock.data.freshnessStatus === 'CURRENT'
                ? t('freshnessCurrent')
                : t('freshnessStale')}
            </p>
            <StockTable items={stock.data.items} />
            <StockCards items={stock.data.items} />
          </>
        ) : null}
      </section>

      {stock.isSuccess && stock.data?.items.length ? (
        <nav className="inventory-pagination" aria-label={t('pagination')}>
          <button
            type="button"
            className="secondary"
            disabled={history.length === 0}
            onClick={() => {
              const previous = history.at(-1);
              setHistory((current) => current.slice(0, -1));
              setCursor(previous || undefined);
            }}
          >
            {t('previousPage')}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!stock.data.nextCursor}
            onClick={() => {
              if (!stock.data?.nextCursor) return;
              setHistory((current) => [...current, cursor ?? '']);
              setCursor(stock.data.nextCursor);
            }}
          >
            {t('nextPage')}
          </button>
        </nav>
      ) : null}
    </PageShell>
  );
}

export default function CurrentStockPage() {
  return (
    <Protected permission="inventory.balance.read">
      <AppHeader />
      <CurrentStockContent />
    </Protected>
  );
}
