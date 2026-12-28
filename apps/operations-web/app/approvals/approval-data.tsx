'use client';

import { reasonGroup } from '../admin/reason-codes/reason-code-i18n';
import { useQueries } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { formatQuantity } from '../components/quantity';
import { ItemName, useStockNames } from '../inventory/stock-lookup';
import { apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { usePlaceNames } from '../lib/place-names';
import { useSession } from '../providers';
import { SafeData } from './approval-ui';
import {
  collectIds,
  isData,
  isUuid,
  nameKinds,
  readableEntries,
  type Data,
  type NameKind,
} from './approval-view';
import { useApprovalWords } from './approval-words';
import { DocumentNumber, shortNumber } from '../components/tidy';

const policy = { staleTime: 60_000, retry: false, refetchOnWindowFocus: false } as const;

/** Records read one by one, each behind the permission it already needs elsewhere. */
const records: Partial<Record<NameKind, { path: string; permission: string }>> = {
  reason: { path: '/api/v1/reason-codes', permission: 'admin.reason_code.read' },
  unit: { path: '/api/v1/master/units', permission: 'master.unit.read' },
  priceList: { path: '/api/v1/price-lists', permission: 'master.price_list.read' },
  paymentMethod: { path: '/api/v1/payment-methods', permission: 'master.payment_method.read' },
  supplier: { path: '/api/v1/master/suppliers', permission: 'master.supplier.read' },
};

export interface ApprovalNames {
  name: (kind: NameKind, id: string) => string | undefined;
  item: (id: string) => { name: string; sku: string; unit: string } | undefined;
}

/** Names for the IDs in approval data. An unknown name stays undefined and the ID is shown. */
export function useApprovalNames(data: Data[]): ApprovalNames {
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context.company_id;
  const ids = collectIds(data);
  const places = usePlaceNames(ids.branch.length + ids.counter.length > 0);
  // Goods get their name from the stock list; a request without a warehouse looks in all of them.
  const stock = useStockNames({
    warehouseIds: ids.warehouse,
    everyWarehouse: ids.item.length > 0 && ids.warehouse.length === 0,
    skuIds: ids.item,
  });
  const wanted = (Object.keys(records) as NameKind[]).flatMap((kind) =>
    ids[kind].map((id) => ({ kind, id, ...records[kind]! })),
  );
  const found = useQueries({
    queries: wanted.map(({ kind, id, path, permission }) => ({
      queryKey: ['approval-name', companyId, profile?.user?.id, profile?.session?.id, kind, id],
      enabled:
        Boolean(accessToken && companyId) && Boolean(profile?.permissions.includes(permission)),
      queryFn: async () => {
        const { data: row } = await apiRequest<{ name?: unknown } | null>(
          `${path}/${encodeURIComponent(id)}`,
          { accessToken: accessToken!, companyId: companyId! },
        );
        return typeof row?.name === 'string' ? row.name : null;
      },
      ...policy,
    })),
  });
  // New goods have no stock row yet: read them from the product master instead.
  const can = (permission: string) => Boolean(profile?.permissions.includes(permission));
  const unnamed = stock.settled ? ids.item.filter((id) => !stock.item(id)) : [];
  const goods = useQueries({
    queries: unnamed.map((id) => ({
      queryKey: ['approval-name', companyId, profile?.user?.id, profile?.session?.id, 'item', id],
      enabled:
        Boolean(accessToken && companyId) && can('master.sku.read') && can('master.product.read'),
      queryFn: async () => {
        const context = { accessToken: accessToken!, companyId: companyId! };
        const { data: sku } = await apiRequest<{ sku?: unknown; product_id?: unknown } | null>(
          `/api/v1/master/skus/${encodeURIComponent(id)}`,
          context,
        );
        if (typeof sku?.sku !== 'string' || typeof sku.product_id !== 'string') return null;
        const { data: product } = await apiRequest<{ name?: unknown } | null>(
          `/api/v1/master/products/${encodeURIComponent(sku.product_id)}`,
          context,
        );
        return typeof product?.name === 'string'
          ? { name: product.name, sku: sku.sku, unit: '' }
          : null;
      },
      ...policy,
    })),
  });
  return {
    item: (id) => stock.item(id) ?? goods[unnamed.indexOf(id)]?.data ?? undefined,
    name: (kind, id) => {
      if (kind === 'warehouse') return stock.warehouse(id);
      if (kind === 'location') return stock.location(id);
      if (kind === 'branch') return places.branch(id);
      if (kind === 'counter') return places.counter(id);
      return (
        found[wanted.findIndex((entry) => entry.kind === kind && entry.id === id)]?.data ??
        undefined
      );
    },
  };
}

const decimal = /^-?\d+(?:\.\d+)?$/;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const moneyKey = /(^|_)(amount|price|cost|total|subtotal)$/;
const quantityKey = /(^|_)(qty|quantity)(_|$)|^conversion_to_base$/;
const numeric = (key: string) => moneyKey.test(key) || quantityKey.test(key);

/** An ID nobody can name yet: its start is enough to compare, the rest is in the bubble. */
function UnknownName({ id }: { id: string }) {
  return (
    <span className="mono" data-tip={id}>
      {id.slice(0, 8)}…
    </span>
  );
}

function Value({
  field,
  value,
  names,
  unit,
}: {
  field: string;
  value: unknown;
  names: ApprovalNames;
  /** Base unit of the goods on the same line. */
  unit?: string | undefined;
}): ReactNode {
  const { locale, formatDateTime } = useLocale();
  const words = useApprovalWords();
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return words.yesNo(value);
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    const kind = nameKinds[field];
    if (kind && isUuid(value)) {
      if (kind === 'item') return <ItemName item={names.item(value)} id={value} />;
      return names.name(kind, value) ?? <UnknownName id={value} />;
    }
    if (decimal.test(value) && moneyKey.test(field)) {
      const amount = formatQuantity(value.replace(/^-/, ''), locale);
      return `${value.startsWith('-') ? '-' : ''}Rp ${amount}`;
    }
    if (decimal.test(value) && quantityKey.test(field)) {
      const plus = /(variance|delta)/.test(field) && !/^-|^0+(\.0+)?$/.test(value) ? '+' : '';
      const base = field.endsWith('_base') && field !== 'conversion_to_base' && unit;
      return `${plus}${formatQuantity(value, locale)}${base ? ` ${unit}` : ''}`;
    }
    if (instant.test(value)) return formatDateTime(value, 'medium');
    if (shortNumber(value) !== value) return <DocumentNumber value={value} />;
    return field === 'module' ? reasonGroup(value, locale) : words.value(field, value);
  }
  if (Array.isArray(value)) {
    const rows = value as unknown[];
    if (rows.length && rows.every(isData)) return <Rows rows={rows} names={names} />;
    return (
      <ul className="safe-value-list">
        {rows.map((entry, index) => (
          <li key={index}>
            <Value field={field} value={entry} names={names} />
          </li>
        ))}
      </ul>
    );
  }
  return isData(value) ? <Fields data={value} names={names} nested /> : '—';
}

function Rows({ rows, names }: { rows: Data[]; names: ApprovalNames }) {
  const words = useApprovalWords();
  const { t } = useLocale();
  const columns = [...new Set(rows.flatMap((row) => readableEntries(row).map(([key]) => key)))];
  // Goods and places come before the numbers, whatever order the server stored the fields in.
  const rank = (key: string) => (key === 'sku_id' ? 0 : key in nameKinds ? 1 : 2);
  columns.sort((left, right) => rank(left) - rank(right));
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={t('approvalLines')}>
      <table>
        <thead>
          <tr>
            {columns.map((key) => (
              <th key={key} scope="col" className={numeric(key) ? 'num' : undefined}>
                {words.field(key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {columns.map((key) => (
                <td key={key} className={numeric(key) ? 'num' : undefined}>
                  <Value
                    field={key}
                    value={row[key]}
                    names={names}
                    unit={typeof row.sku_id === 'string' ? names.item(row.sku_id)?.unit : undefined}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const isTable = (value: unknown) =>
  Array.isArray(value) && value.length > 0 && (value as unknown[]).every(isData);

function Fields({ data, names, nested }: { data: Data; names: ApprovalNames; nested?: boolean }) {
  const words = useApprovalWords();
  const entries = readableEntries(data);
  const plain = entries.filter(([, value]) => !isTable(value));
  const unit = typeof data.sku_id === 'string' ? names.item(data.sku_id)?.unit : undefined;
  return (
    <>
      {plain.length ? (
        <dl className={nested ? 'safe-data safe-data-nested' : 'safe-data'}>
          {plain.map(([key, value]) => (
            <div key={key}>
              <dt>{words.field(key)}</dt>
              <dd>
                <Value field={key} value={value} names={names} unit={unit} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {entries
        .filter(([, value]) => isTable(value))
        .map(([key, value]) => (
          <Rows key={key} rows={value as Data[]} names={names} />
        ))}
    </>
  );
}

/** Name of the place a request applies to, or its ID when the name is not available. */
export function PlaceName({
  field,
  id,
  names,
}: {
  field: string;
  id: string;
  names: ApprovalNames;
}) {
  const kind = nameKinds[field];
  return <>{(kind && names.name(kind, id)) ?? <span className="mono">{id}</span>}</>;
}

/** Approval data in words. `empty` is shown when the data holds nothing but technical fields. */
export function ApprovalData({
  data,
  names,
  empty,
}: {
  data: Data;
  names: ApprovalNames;
  empty?: ReactNode;
}) {
  return readableEntries(data).length ? <Fields data={data} names={names} /> : <>{empty ?? null}</>;
}

/** The original data for an audit. It is only put on the page when somebody opens it. */
export function ApprovalTechnical({ sections }: { sections: Array<[title: string, data: Data]> }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="stock-technical approval-technical"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{t('approvalTechnical')}</summary>
      {open
        ? sections.map(([title, data]) => (
            <section key={title}>
              <h3>{title}</h3>
              <SafeData data={data} />
            </section>
          ))
        : null}
    </details>
  );
}
