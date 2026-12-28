'use client';
import { useInventoryErrorMessage } from '../inventory-errors';

import { useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useLocale } from '../../lib/i18n';
import { Quantity } from '../../components/quantity';
import { useSession } from '../../providers';
import {
  InventoryApiError,
  listInventoryLedger,
  type InventoryContext,
  type InventoryLedgerEntry,
  type InventoryMovementType,
} from '../inventory-api';
import {
  LocationSelect,
  Named,
  TechnicalData,
  useStockNames,
  WarehouseSelect,
} from '../stock-lookup';
import { stockSourceTypes, useStockMovement, useStockSource } from '../stock-lookup-i18n';
import { useLedgerText } from './ledger-i18n';
import { IconButton } from '../../components/tidy';

interface LedgerFilters {
  search: string;
  warehouseId: string;
  locationId: string;
  skuId: string;
  movementType: InventoryMovementType | '';
  referenceType: string;
  occurredFrom: string;
  occurredTo: string;
}

const movementTypes: InventoryMovementType[] = [
  'OPENING_BALANCE',
  'ADJUSTMENT_IN',
  'ADJUSTMENT_OUT',
  'OPNAME_VARIANCE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'PURCHASE_RECEIPT',
  'PURCHASE_RETURN',
  'SALE_ISSUE',
  'SALES_RETURN_SELLABLE',
  'SALES_RETURN_DAMAGED',
  'WRITE_OFF',
  'REVERSAL',
];

const initialFilters: LedgerFilters = {
  search: '',
  warehouseId: '',
  locationId: '',
  skuId: '',
  movementType: '',
  referenceType: '',
  occurredFrom: '',
  occurredTo: '',
};

function toApiDateTime(value: string) {
  return value ? new Date(value).toISOString() : undefined;
}

/** The identifiers behind one movement; needed for an audit, not for the daily work. */
function Evidence({ item }: { item: InventoryLedgerEntry }) {
  const t = useLedgerText();
  return (
    <TechnicalData
      rows={[
        [t('sourceType'), item.reference_type],
        [t('sourceDocument'), item.reference_id],
        ...(item.reference_line_id
          ? [[t('referenceLine'), item.reference_line_id] as [string, string]]
          : []),
        [t('correlation'), item.correlation_id],
      ]}
    />
  );
}

function WarehouseName({ item }: { item: InventoryLedgerEntry }) {
  const t = useLedgerText();
  const names = useStockNames({});
  return item.warehouse_id ? (
    <Named name={names.warehouse(item.warehouse_id)} id={item.warehouse_id} />
  ) : (
    <>{t('noWarehouse')}</>
  );
}

function LedgerTable({ items }: { items: InventoryLedgerEntry[] }) {
  const t = useLedgerText();
  const movement = useStockMovement();
  const source = useStockSource();
  const { formatDateTime } = useLocale();
  return (
    <div className="table-wrap inventory-ledger-table" tabIndex={0}>
      <table aria-label={t('results')}>
        <thead>
          <tr>
            <th scope="col">{t('occurredAt')}</th>
            <th scope="col">{t('product')}</th>
            <th scope="col">{t('warehouse')}</th>
            <th scope="col">{t('location')}</th>
            <th scope="col">{t('movement')}</th>
            <th scope="col" className="num">
              {t('quantity')}
            </th>
            <th scope="col" className="num">
              {t('runningBalance')}
            </th>
            <th scope="col">{t('sourceDocument')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>{formatDateTime(item.occurred_at, 'medium')}</td>
              <td>
                <strong>{item.product_name}</strong>
                <span className="inventory-secondary">{item.sku}</span>
              </td>
              <td>
                <WarehouseName item={item} />
              </td>
              <td>{item.location_name}</td>
              <td>
                <StatusBadge status={item.movement_type}>
                  {movement(item.movement_type)}
                </StatusBadge>
              </td>
              <td
                className="num change"
                data-change={item.qty_delta_base.startsWith('-') ? 'out' : 'up'}
              >
                <Quantity value={item.qty_delta_base} />
              </td>
              <td className="num">
                <Quantity value={item.balance_after_base} />
              </td>
              <td>
                {source(item.reference_type)}
                <Evidence item={item} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LedgerCards({ items }: { items: InventoryLedgerEntry[] }) {
  const t = useLedgerText();
  const movement = useStockMovement();
  const source = useStockSource();
  const { formatDateTime } = useLocale();
  return (
    <ul className="inventory-ledger-cards" aria-label={t('results')}>
      {items.map((item) => (
        <li className="card inventory-ledger-card" key={item.id}>
          <div className="inventory-card-heading">
            <div>
              <strong>{item.sku}</strong>
              <span>{item.product_name}</span>
              <span className="inventory-secondary">
                {formatDateTime(item.occurred_at, 'medium')}
              </span>
            </div>
            <StatusBadge status={item.movement_type}>{movement(item.movement_type)}</StatusBadge>
          </div>
          <dl className="inventory-card-grid">
            <div>
              <dt>{t('warehouse')}</dt>
              <dd>
                <WarehouseName item={item} />
              </dd>
            </div>
            <div>
              <dt>{t('location')}</dt>
              <dd>
                {item.location_code} — {item.location_name}
              </dd>
            </div>
            <div>
              <dt>{t('quantity')}</dt>
              <dd>
                <Quantity value={item.qty_delta_base} />
              </dd>
            </div>
            <div>
              <dt>{t('runningBalance')}</dt>
              <dd>
                <Quantity value={item.balance_after_base} />
              </dd>
            </div>
            <div>
              <dt>{t('sourceDocument')}</dt>
              <dd>{source(item.reference_type)}</dd>
            </div>
          </dl>
          <Evidence item={item} />
        </li>
      ))}
    </ul>
  );
}

export function StockLedgerContent({
  initialScope = {},
}: {
  initialScope?: Partial<Pick<LedgerFilters, 'warehouseId' | 'locationId' | 'skuId'>>;
}) {
  const { accessToken, profile } = useSession();
  const t = useLedgerText();
  const movement = useStockMovement();
  const source = useStockSource();
  const errorMessage = useInventoryErrorMessage();
  const { formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [draft, setDraft] = useState(() => ({ ...initialFilters, ...initialScope }));
  const [filters, setFilters] = useState(() => ({ ...initialFilters, ...initialScope }));
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);

  const ledger = useQuery({
    queryKey: ['inventory-ledger', companyId, filters, cursor],
    enabled: Boolean(context),
    queryFn: () => {
      const occurredFrom = toApiDateTime(filters.occurredFrom);
      const occurredTo = toApiDateTime(filters.occurredTo);
      return listInventoryLedger(context!, {
        ...(filters.search ? { search: filters.search } : {}),
        ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
        ...(filters.locationId ? { locationId: filters.locationId } : {}),
        ...(filters.skuId ? { skuId: filters.skuId } : {}),
        ...(filters.movementType ? { movementType: filters.movementType } : {}),
        ...(filters.referenceType ? { referenceType: filters.referenceType } : {}),
        ...(occurredFrom ? { occurredFrom } : {}),
        ...(occurredTo ? { occurredTo } : {}),
        ...(cursor ? { cursor } : {}),
      });
    },
  });

  const itemName = ledger.isSuccess
    ? ledger.data.items.find((item) => item.sku_id === draft.skuId)?.product_name
    : undefined;
  const hasFilters = Object.values(filters).some(Boolean);
  const forbidden =
    ledger.error instanceof InventoryApiError &&
    ['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(ledger.error.code);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({
      search: draft.search.trim(),
      warehouseId: draft.warehouseId,
      locationId: draft.locationId,
      skuId: draft.skuId,
      movementType: draft.movementType,
      referenceType: draft.referenceType,
      occurredFrom: draft.occurredFrom,
      occurredTo: draft.occurredTo,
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
    <PageShell eyebrow={t('eyebrow')} title={t('title')}>
      <section className="card inventory-filters" aria-label={t('filters')}>
        <form className="filter-form" onSubmit={applyFilters}>
          <div className="inventory-filter-grid">
            <div className="field inventory-search-field">
              <label htmlFor="ledger-search">{t('search')}</label>
              <input
                id="ledger-search"
                value={draft.search}
                placeholder={t('searchHint')}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, search: event.target.value }))
                }
              />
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
            <div className="field">
              <label htmlFor="ledger-movement-type">{t('movementType')}</label>
              <select
                id="ledger-movement-type"
                value={draft.movementType}
                onChange={(event) =>
                  setDraft((current) => ({
                    ...current,
                    movementType: event.target.value as InventoryMovementType | '',
                  }))
                }
              >
                <option value="">{t('allMovementTypes')}</option>
                {movementTypes.map((movementType) => (
                  <option value={movementType} key={movementType}>
                    {movement(movementType)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {draft.skuId ? (
            <p>
              {t('onlyItem')}: <strong>{itemName ?? '…'}</strong>{' '}
              <button
                type="button"
                className="secondary inline-action"
                onClick={() => {
                  // One item comes from a "view ledger" link; removing it applies at once.
                  setDraft((current) => ({ ...current, skuId: '' }));
                  setFilters((current) => ({ ...current, skuId: '' }));
                  setCursor(undefined);
                  setHistory([]);
                }}
              >
                {t('allItems')}
              </button>
            </p>
          ) : null}
          <div className="filter-actions">
            <IconButton icon="search" tone="primary" label={t('applyFilters')} type="submit" />
            <IconButton icon="close" label={t('clearFilters')} onClick={clearFilters} />
          </div>
          <details className="filter-more">
            <summary>{t('moreFilters')}</summary>
            <div className="filter-form">
              <div className="field">
                <label htmlFor="ledger-reference-type">{t('sourceType')}</label>
                <select
                  id="ledger-reference-type"
                  value={draft.referenceType}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, referenceType: event.target.value }))
                  }
                >
                  <option value="">{t('allSourceTypes')}</option>
                  {stockSourceTypes.map((type) => (
                    <option value={type} key={type}>
                      {source(type)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ledger-occurred-from">{t('occurredFrom')}</label>
                <input
                  id="ledger-occurred-from"
                  type="datetime-local"
                  value={draft.occurredFrom}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, occurredFrom: event.target.value }))
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="ledger-occurred-to">{t('occurredTo')}</label>
                <input
                  id="ledger-occurred-to"
                  type="datetime-local"
                  value={draft.occurredTo}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, occurredTo: event.target.value }))
                  }
                />
              </div>
            </div>
          </details>
        </form>
      </section>

      <section
        className="inventory-results"
        aria-live="polite"
        aria-busy={ledger.isLoading}
        aria-label={t('results')}
      >
        {ledger.isLoading ? (
          <div className="loading" role="status">
            {t('loading')}
          </div>
        ) : null}
        {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
        {ledger.isError && !forbidden ? (
          <Notice kind="error">
            {errorMessage(ledger.error, t('unavailable'))}{' '}
            <button className="secondary inline-action" onClick={() => void ledger.refetch()}>
              {t('retry')}
            </button>
          </Notice>
        ) : null}
        {ledger.isSuccess && ledger.data?.items.length === 0 ? (
          <Notice>{hasFilters ? t('filteredEmpty') : t('empty')}</Notice>
        ) : null}
        {ledger.isSuccess && ledger.data?.items.length ? (
          <>
            <p className="inventory-freshness">
              {t('dataAsOf')} {formatDateTime(ledger.data.dataAsOf)} ·{' '}
              {ledger.data.freshnessStatus === 'CURRENT'
                ? t('freshnessCurrent')
                : t('freshnessStale')}
            </p>
            <LedgerTable items={ledger.data.items} />
            <LedgerCards items={ledger.data.items} />
          </>
        ) : null}
      </section>

      {ledger.isSuccess && ledger.data?.items.length ? (
        <nav className="inventory-pagination" aria-label={t('pagination')}>
          <IconButton
            icon="back"
            label={t('previousPage')}
            disabled={history.length === 0}
            onClick={() => {
              const previous = history.at(-1);
              setHistory((current) => current.slice(0, -1));
              setCursor(previous || undefined);
            }}
          />
          <IconButton
            icon="next"
            label={t('nextPage')}
            disabled={!ledger.data.nextCursor}
            onClick={() => {
              if (!ledger.data?.nextCursor) return;
              setHistory((current) => [...current, cursor ?? '']);
              setCursor(ledger.data.nextCursor);
            }}
          />
        </nav>
      ) : null}
    </PageShell>
  );
}

function LedgerRouteContent() {
  const params = useSearchParams();
  // Only operational read filters are accepted; the API remains authoritative.
  const initialScope = {
    warehouseId: params.get('warehouse_id') ?? '',
    locationId: params.get('stock_location_id') ?? '',
    skuId: params.get('sku_id') ?? '',
  };
  return <StockLedgerContent key={params.toString()} initialScope={initialScope} />;
}

export default function StockLedgerPage() {
  return (
    <Protected permission="inventory.ledger.read">
      <AppHeader />
      <Suspense
        fallback={
          <div className="loading" role="status">
            …
          </div>
        }
      >
        <LedgerRouteContent />
      </Suspense>
    </Protected>
  );
}
