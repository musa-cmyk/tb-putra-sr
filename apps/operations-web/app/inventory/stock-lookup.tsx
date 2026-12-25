'use client';

import { useQueries, useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { formatQuantity, Quantity } from '../components/quantity';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import type { InventoryContext } from './inventory-api';
import {
  readItemNames,
  readLocations,
  readStockReasons,
  readUnits,
  readWarehouses,
  readWarehouseStock,
  searchCatalogue,
  searchStock,
  type PlaceOption,
  type StockItem,
} from './stock-lookup-api';
import { useStockLookupText } from './stock-lookup-i18n';

const lookupPolicy = { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } as const;
/** The server accepts 1 to 500 lines on one stock count. */
export const maxStockLines = 500;

function useLookupContext() {
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const can = (permission: string) => Boolean(profile?.permissions.includes(permission));
  // The names a person may read follow the session, so a changed session reads them again.
  const scope = [companyId, profile?.user?.id, profile?.session?.id];
  return { context, can, scope };
}

function useWarehouses() {
  const { context, scope } = useLookupContext();
  return useQuery({
    queryKey: ['stock-lookup', 'warehouses', ...scope],
    enabled: Boolean(context),
    queryFn: () => readWarehouses(context!),
    ...lookupPolicy,
  });
}

function useLocations() {
  const { context, can, scope } = useLookupContext();
  const allowed = can('admin.stock_location.read');
  const query = useQuery({
    queryKey: ['stock-lookup', 'locations', ...scope],
    enabled: Boolean(context) && allowed,
    queryFn: () => readLocations(context!),
    ...lookupPolicy,
  });
  return { ...query, allowed };
}

function useReasons() {
  const { context, can, scope } = useLookupContext();
  const allowed = can('admin.reason_code.read');
  const query = useQuery({
    queryKey: ['stock-lookup', 'reasons', ...scope],
    enabled: Boolean(context) && allowed,
    queryFn: () => readStockReasons(context!),
    ...lookupPolicy,
  });
  return { ...query, allowed };
}

function NameSelect({
  label,
  empty,
  value,
  options,
  onChange,
  known,
  problem,
  disabled = false,
}: {
  label: string;
  empty: string;
  value: string;
  options: PlaceOption[];
  onChange: (value: string) => void;
  /** Name of the current value when it is not among the options. */
  known?: string | undefined;
  problem?: { text: string; retry?: (() => void) | undefined } | undefined;
  disabled?: boolean;
}) {
  const t = useStockLookupText();
  const selectId = useId();
  return (
    <div className="field">
      <label htmlFor={selectId}>{label}</label>
      <select
        id={selectId}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">{empty}</option>
        {value && !options.some((option) => option.id === value) ? (
          <option value={value}>{known ?? t('unknown')}</option>
        ) : null}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
      {problem ? (
        <p className="field-hint" role="status">
          {problem.text}{' '}
          {problem.retry ? (
            <button type="button" className="secondary compact" onClick={problem.retry}>
              {t('retry')}
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

export function WarehouseSelect({
  label,
  value,
  onChange,
  any = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** A filter offers "all warehouses" instead of asking for a choice. */
  any?: boolean;
}) {
  const t = useStockLookupText();
  const warehouses = useWarehouses();
  const only = warehouses.data?.length === 1 ? warehouses.data[0]!.id : undefined;
  useEffect(() => {
    if (!any && !value && only) onChange(only);
    // Runs when the single warehouse becomes known; onChange is a plain state setter.
  }, [only]);
  return (
    <NameSelect
      label={label}
      empty={t(any ? 'allWarehouses' : 'chooseWarehouse')}
      value={value}
      options={warehouses.data ?? []}
      onChange={onChange}
      problem={
        warehouses.isError
          ? { text: t('unavailable'), retry: () => void warehouses.refetch() }
          : undefined
      }
    />
  );
}

export function ReasonSelect({
  label,
  value,
  onChange,
  optional = false,
}: {
  label: string;
  value: string;
  onChange: (value: string, code: string) => void;
  optional?: boolean;
}) {
  const t = useStockLookupText();
  const reasons = useReasons();
  return (
    <NameSelect
      label={label}
      empty={t(optional ? 'sameReason' : 'chooseReason')}
      value={value}
      options={reasons.data ?? []}
      onChange={(id) => onChange(id, reasons.data?.find((row) => row.id === id)?.code ?? '')}
      problem={
        !reasons.allowed
          ? { text: t('noAccess') }
          : reasons.isError
            ? { text: t('unavailable'), retry: () => void reasons.refetch() }
            : undefined
      }
    />
  );
}

export function LocationSelect({
  label,
  warehouseId,
  value,
  known,
  onChange,
  any = false,
}: {
  label: string;
  /** Empty in a filter means the racks of every warehouse. */
  warehouseId: string;
  value: string;
  known?: string | undefined;
  onChange: (value: string) => void;
  /** A filter offers "all racks" and never fills itself in. */
  any?: boolean;
}) {
  const t = useStockLookupText();
  const locations = useLocations();
  const options = (locations.data ?? []).filter(
    (row) => row.warehouseId === warehouseId || (any && !warehouseId),
  );
  // Without the permission a filter is left out; a form explains what is missing.
  const hidden = any && !locations.allowed;
  const only = !any && options.length === 1 ? options[0]!.id : undefined;
  useEffect(() => {
    if (!value && only) onChange(only);
    // Runs when the single rack becomes known; onChange is a plain state setter.
  }, [only]);
  if (hidden) return null;
  return (
    <NameSelect
      label={label}
      empty={t(any ? 'allLocations' : 'chooseLocation')}
      value={value}
      options={options}
      known={known}
      onChange={onChange}
      problem={
        !locations.allowed
          ? known
            ? undefined
            : { text: t('noAccess') }
          : locations.isError
            ? { text: t('unavailable'), retry: () => void locations.refetch() }
            : undefined
      }
    />
  );
}

const unitKey = (scope: unknown[], skuId: string) => ['stock-lookup', 'units', ...scope, skuId];

export function UnitSelect({
  label,
  skuId,
  value,
  onChange,
}: {
  label: string;
  skuId: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useStockLookupText();
  const { locale } = useLocale();
  const { context, can, scope } = useLookupContext();
  const allowed = can('master.sku_unit.read');
  const units = useQuery({
    queryKey: unitKey(scope, skuId),
    enabled: Boolean(context && skuId) && allowed,
    queryFn: () => readUnits(context!, skuId),
    ...lookupPolicy,
  });
  const base = units.data?.find((unit) => /^1(?:\.0+)?$/.test(unit.perBase));
  useEffect(() => {
    if (!value && base) onChange(base.id);
    // Runs when the base unit becomes known; onChange is a plain state setter.
  }, [base?.id]);
  return (
    <NameSelect
      label={label}
      empty={t('chooseUnit')}
      value={value}
      options={(units.data ?? []).map((unit) => ({
        ...unit,
        name:
          base && unit.id !== base.id && unit.perBase
            ? `${unit.name} (= ${formatQuantity(unit.perBase, locale)} ${base.name})`
            : unit.name,
      }))}
      onChange={onChange}
      problem={
        !allowed
          ? { text: t('noAccess') }
          : units.isError
            ? { text: t('unavailable'), retry: () => void units.refetch() }
            : undefined
      }
    />
  );
}

export const stockItemKey = (skuId: string, locationId: string | null) =>
  `${skuId}:${locationId ?? ''}`;

/** Search box plus clickable goods. Picking a result hands the goods and its rack to the form. */
export function StockItemPicker({
  warehouseId,
  chosen,
  onPick,
  whole = false,
}: {
  warehouseId: string;
  /** Keys (stockItemKey) that are already on the form. */
  chosen: ReadonlySet<string>;
  onPick: (items: StockItem[]) => void;
  whole?: boolean;
}) {
  const t = useStockLookupText();
  const { context, can, scope } = useLookupContext();
  const [input, setInput] = useState('');
  const [search, setSearch] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  const [note, setNote] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(input.trim());
      setEverywhere(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [input]);
  const allowed = can('inventory.balance.read');
  const inWarehouse = useQuery({
    queryKey: ['stock-lookup', 'search', ...scope, warehouseId, search],
    enabled: Boolean(context && warehouseId) && allowed,
    queryFn: () => searchStock(context!, warehouseId, search),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const catalogue = useQuery({
    queryKey: ['stock-lookup', 'catalogue', ...scope, search],
    enabled: Boolean(context && warehouseId && search) && everywhere,
    queryFn: () => searchCatalogue(context!, search),
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (!warehouseId) return <Notice>{t('needWarehouse')}</Notice>;
  if (!allowed) return <Notice kind="error">{t('noAccess')}</Notice>;
  const rows = inWarehouse.data ?? [];
  const stocked = new Set(rows.map((row) => row.skuId));
  const others = everywhere ? (catalogue.data ?? []).filter((row) => !stocked.has(row.skuId)) : [];
  const busy = inWarehouse.isFetching || (everywhere && catalogue.isFetching);
  const failed = inWarehouse.isError || (everywhere && catalogue.isError);

  async function addWhole() {
    setLoadingAll(true);
    setNote(undefined);
    try {
      const all = await readWarehouseStock(context!, warehouseId, maxStockLines);
      onPick(all.items);
      if (!all.complete) setNote(t('tooMany'));
    } catch {
      setNote(t('unavailable'));
    } finally {
      setLoadingAll(false);
    }
  }

  const result = (item: StockItem) => {
    const taken = chosen.has(stockItemKey(item.skuId, item.locationId));
    return (
      <li key={stockItemKey(item.skuId, item.locationId)}>
        <button
          type="button"
          className="stock-pick"
          disabled={taken}
          onClick={() => onPick([item])}
        >
          <span>
            <strong>{item.name}</strong>
            <span className="stock-pick-detail">
              {item.sku}
              {item.locationName ? ` · ${item.locationName}` : ` · ${t('neverStocked')}`}
              {item.onHand !== null ? (
                <>
                  {` · ${t('stock')} `}
                  <Quantity value={item.onHand} /> {item.unit}
                </>
              ) : null}
            </span>
          </span>
          <span className="stock-pick-action">{t(taken ? 'added' : 'add')}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="stock-picker" aria-busy={busy}>
      <label className="field">
        {t('searchItem')}
        <input
          type="search"
          value={input}
          maxLength={160}
          autoComplete="off"
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            // Enter searches at once; it must not submit the half-filled document.
            if (event.key === 'Enter') {
              event.preventDefault();
              setSearch(input.trim());
            }
          }}
        />
      </label>
      <p className="field-hint">{t('searchHint')}</p>
      {busy ? <p role="status">{t('searching')}</p> : null}
      {failed ? (
        <Notice kind="error">
          {t('unavailable')}{' '}
          <button
            type="button"
            className="secondary inline-action"
            onClick={() => void (inWarehouse.isError ? inWarehouse : catalogue).refetch()}
          >
            {t('retry')}
          </button>
        </Notice>
      ) : null}
      {rows.length || others.length ? (
        <ul className="stock-pick-list" aria-label={t('searchItem')}>
          {rows.map(result)}
          {others.map(result)}
        </ul>
      ) : null}
      {!busy && !failed && rows.length === 0 && others.length === 0 ? (
        <Notice>{t('noItem')}</Notice>
      ) : null}
      <div className="page-actions">
        {search && !everywhere && can('master.product.read') && can('master.sku.read') ? (
          <button type="button" className="secondary" onClick={() => setEverywhere(true)}>
            {t('searchAll')}
          </button>
        ) : null}
        {whole ? (
          <button
            type="button"
            className="secondary"
            disabled={loadingAll}
            onClick={() => void addWhole()}
          >
            {t(loadingAll ? 'addingWhole' : 'addWhole')}
          </button>
        ) : null}
      </div>
      {note ? <Notice>{note}</Notice> : null}
    </div>
  );
}

/**
 * Names for the IDs on a stock document. Until a name is known (or when the account may not read
 * it) the function returns undefined, so a page can still show the ID instead of hiding data.
 */
export function useStockNames({
  warehouseIds = [],
  everyWarehouse = false,
  skuIds = [],
  unitSkuIds = [],
}: {
  warehouseIds?: Array<string | undefined>;
  /** Look for the goods in every warehouse of the account (a document without a warehouse). */
  everyWarehouse?: boolean;
  skuIds?: string[];
  /** SKUs whose non-base units must be named too (one request per SKU). */
  unitSkuIds?: string[];
}) {
  const { context, can, scope } = useLookupContext();
  const warehouses = useWarehouses();
  const locations = useLocations();
  const reasons = useReasons();
  const wanted = [...new Set(skuIds)].sort();
  const everywhere = everyWarehouse ? (warehouses.data ?? []).map((row) => row.id) : [];
  const places = [
    ...new Set([...warehouseIds, ...everywhere].filter((id): id is string => Boolean(id))),
  ];
  const items = useQueries({
    queries: places.map((warehouseId) => ({
      queryKey: ['stock-lookup', 'names', ...scope, warehouseId, wanted],
      enabled: Boolean(context && wanted.length) && can('inventory.balance.read'),
      queryFn: () => readItemNames(context!, warehouseId, wanted),
      ...lookupPolicy,
    })),
  });
  const units = useQueries({
    queries: [...new Set(unitSkuIds)].map((skuId) => ({
      queryKey: unitKey(scope, skuId),
      enabled: Boolean(context) && can('master.sku_unit.read'),
      queryFn: () => readUnits(context!, skuId),
      ...lookupPolicy,
    })),
  });
  const nameIn = (rows: PlaceOption[] | undefined, id?: string | null) =>
    rows?.find((row) => row.id === id)?.name;
  return {
    /** Every stock list was read (or may not be read), so a missing name will not arrive later. */
    settled: !warehouses.isLoading && items.every((query) => !query.isLoading),
    warehouse: (id?: string | null) => nameIn(warehouses.data, id),
    reason: (id?: string | null) => nameIn(reasons.data, id),
    location: (id: string) =>
      nameIn(locations.data, id) ??
      items.map((query) => query.data?.locations[id]).find((name) => name !== undefined),
    item: (id: string) =>
      items.map((query) => query.data?.items[id]).find((name) => name !== undefined),
    unit: (id: string) =>
      units.map((query) => nameIn(query.data, id)).find((name) => name !== undefined),
  };
}

/** Name when known, otherwise the ID, so a document never shows an empty cell. */
export function Named({ name, id }: { name?: string | undefined; id: string }): ReactNode {
  return name ? <>{name}</> : <span className="mono">{id}</span>;
}

export function ItemName({
  item,
  id,
}: {
  item?: { name: string; sku: string } | undefined;
  id: string;
}) {
  if (!item) return <span className="mono">{id}</span>;
  return (
    <>
      <strong>{item.name}</strong>
      <span className="inventory-secondary">{item.sku}</span>
    </>
  );
}

/** Evidence IDs stay available for an audit without filling the normal page. */
export function TechnicalData({ rows }: { rows: Array<[label: string, value: string]> }) {
  const t = useStockLookupText();
  return (
    <details className="stock-technical">
      <summary>{t('technical')}</summary>
      <dl className="adjustment-metadata">
        {rows.map(([label, value], index) => (
          <div key={`${label}:${index}`}>
            <dt>{label}</dt>
            <dd className="mono">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
