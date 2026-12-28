'use client';

import { StatusBadge } from '@tbpsr/ui';
import type { Route } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatQuantity } from '../components/quantity';
import { rupiah } from '../finance/receivables/receivables-model';
import { ItemName, TechnicalData, useStockNames } from '../inventory/stock-lookup';
import { useLocale, type Locale } from '../lib/i18n';
import { usePlaceNames } from '../lib/place-names';
import { purchasingText, type PurchasingRow } from './purchasing-api';
import { supplierMessages } from './supplier-messages';

// UI-TIDY-01: a purchasing document shows names, rupiah and dates. The IDs, conversion factors and
// revisions stay available for an audit, folded under "Data teknis".

const money = new Set([
  'subtotal',
  'discount_total',
  'tax_total',
  'grand_total',
  'original_amount',
  'unit_price',
  'discount_amount',
  'tax_amount',
  'line_total',
]);
const isZero = (value: unknown) => typeof value === 'string' && /^0(\.0+)?$/.test(value);

function useLabels(locale: Locale): Record<string, string> {
  const text = supplierMessages(locale);
  return {
    ...text.profileFields,
    ...text.purchase.evidenceFields,
    ...text.invoice.evidenceFields,
  };
}

/** "Jl. Contoh No. 9, Surakarta" from the stored address object. */
export function addressText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '—';
  const parts = Object.entries(value as Record<string, unknown>)
    .filter(([, part]) => typeof part === 'string' && part)
    .sort(([a], [b]) => Number(b.startsWith('line')) - Number(a.startsWith('line')))
    .map(([, part]) => part as string);
  return parts.join(', ') || '—';
}

export function CommercialEvidence({
  row,
  locale = 'id-ID',
}: {
  row: PurchasingRow;
  locale?: Locale;
}) {
  const text = supplierMessages(locale);
  const purchase = text.purchase;
  const labels = useLabels(locale);
  const { formatDateTime } = useLocale();
  const places = usePlaceNames();
  const names = useStockNames({
    skuIds: (row.lines ?? []).map((line) => purchasingText(line.sku_id)),
    warehouseIds: row.warehouse_id ? [purchasingText(row.warehouse_id)] : [],
    everyWarehouse: !row.warehouse_id && Boolean(row.lines?.length),
  });
  const snapshot = row.supplier_snapshot_json as Record<string, unknown> | null | undefined;
  const facts: Array<[string, ReactNode]> = [];
  const add = (field: string, value: ReactNode, label = labels[field] ?? field) =>
    facts.push([label, value]);
  if (snapshot && typeof snapshot === 'object')
    add('supplier', purchasingText(snapshot.name ?? snapshot.supplier_no), text.supplierLabel);
  for (const field of ['supplier_no', 'phone', 'email', 'tax_number', 'default_payment_term_days'])
    if (row[field] != null) add(field, purchasingText(row[field]));
  if (row.address_json != null) add('address_json', addressText(row.address_json));
  const branch = row.branch_id ? places.branch(purchasingText(row.branch_id)) : undefined;
  if (branch) add('branch_id', branch);
  const warehouse = row.warehouse_id
    ? names.warehouse(purchasingText(row.warehouse_id))
    : undefined;
  if (warehouse) add('warehouse_id', warehouse);
  if (row.purchase_order_id)
    add(
      'purchase_order_id',
      <Link href={`/purchasing/orders/${purchasingText(row.purchase_order_id)}` as Route}>
        {purchase.openOrder}
      </Link>,
    );
  if (row.payment_term_days != null)
    add('payment_term_days', purchasingText(row.payment_term_days));
  for (const field of ['subtotal', 'discount_total', 'tax_total', 'grand_total', 'original_amount'])
    if (row[field] != null && !(isZero(row[field]) && /discount|tax/.test(field)))
      add(field, rupiah(purchasingText(row[field]), locale));
  if (row.match_status != null)
    add(
      'match_status',
      row.match_status === 'MATCHED'
        ? text.invoice.verified
        : row.match_status === 'MISMATCH'
          ? text.invoice.mismatch
          : purchasingText(row.match_status),
    );
  if (row.posted_at) add('posted_at', formatDateTime(purchasingText(row.posted_at), 'medium'));
  const technical = ['purchase_order_id', 'warehouse_id', 'branch_id', 'inventory_posting_id']
    .filter((field) => row[field] != null)
    .map((field): [string, string] => [labels[field] ?? field, purchasingText(row[field])]);
  technical.push([text.version, purchasingText(row.version_no)]);
  const grItem = new Map(
    (row.lines ?? []).map((line) => [
      purchasingText(line.goods_receipt_item_id),
      purchasingText(line.sku_id),
    ]),
  );
  return (
    <section className="card stack" aria-label={text.evidence}>
      <dl>
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {Array.isArray(row.match_facts_json) ? (
        <>
          <h2>{text.invoice.facts}</h2>
          <div className="table-wrap" tabIndex={0}>
            <table aria-label={text.invoice.facts}>
              <thead>
                <tr>
                  <th>{purchase.goods}</th>
                  <th className="num">{text.invoice.remainingBillable}</th>
                  <th className="num">{text.invoice.priorInvoiced}</th>
                  <th>{text.invoice.commercialVerification}</th>
                  <th className="num">{text.invoice.variance}</th>
                </tr>
              </thead>
              <tbody>
                {(row.match_facts_json as Array<Record<string, unknown>>).map((fact) => {
                  const id = purchasingText(fact.goods_receipt_item_id);
                  const sku = grItem.get(id) ?? '';
                  return (
                    <tr key={id}>
                      <td>
                        <ItemName item={names.item(sku)} id={sku || id} />
                      </td>
                      <td className="num">
                        {formatQuantity(purchasingText(fact.net_receivable_qty_base), locale)}
                      </td>
                      <td className="num">
                        {formatQuantity(purchasingText(fact.prior_invoiced_qty_base), locale)}
                      </td>
                      <td>
                        {fact.commercial_verified ? text.invoice.verified : text.invoice.unverified}
                      </td>
                      <td className="num">
                        {rupiah(purchasingText(fact.match_variance_amount), locale)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {Array.isArray(row.invoice_history) && row.invoice_history.length ? (
        <>
          <h2>{purchase.invoiceProgress}</h2>
          <ul className="row-list">
            {(row.invoice_history as PurchasingRow[]).map((invoice) => (
              <li key={invoice.id}>
                <Link href={`/purchasing/invoices/${invoice.id}` as Route}>
                  {purchasingText(invoice.supplier_invoice_no)}
                </Link>
                <StatusBadge status={purchasingText(invoice.match_status)}>
                  {invoice.match_status === 'MATCHED'
                    ? text.invoice.verified
                    : purchasingText(invoice.match_status)}
                </StatusBadge>
                <span className="num">
                  {rupiah(purchasingText(invoice.original_amount), locale)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {technical.length ? <TechnicalData rows={technical} /> : null}
    </section>
  );
}

const lineFields = [
  'qty',
  'qty_base',
  'unit_price',
  'discount_amount',
  'tax_amount',
  'line_total',
  'received_qty_base',
  'received_qty_base_cache',
  'remaining_qty_base',
  'accepted_qty_base',
  'rejected_qty_base',
  'remaining_reversible_qty',
  'stock_location_id',
  'condition',
  'batch_no',
  'expiry_date',
] as const;
const technicalFields = [
  'sku_id',
  'purchase_order_item_id',
  'goods_receipt_item_id',
  'sku_unit_id',
  'unit_id',
  'conversion_to_base',
] as const;

export function EvidenceTable({
  rows,
  warehouseId,
  locale = 'id-ID',
}: {
  rows: PurchasingRow[];
  warehouseId?: string | undefined;
  locale?: Locale;
}) {
  const purchase = supplierMessages(locale).purchase;
  const labels = useLabels(locale);
  const names = useStockNames({
    skuIds: rows.map((line) => purchasingText(line.sku_id)),
    warehouseIds: warehouseId ? [warehouseId] : [],
    everyWarehouse: !warehouseId,
  });
  const fields = lineFields.filter((field) =>
    rows.some(
      (row) =>
        row[field] != null &&
        !(
          ['discount_amount', 'tax_amount', 'rejected_qty_base'].includes(field) &&
          isZero(row[field])
        ) &&
        // The base quantity repeats the ordered quantity unless the unit is converted.
        !(field === 'qty_base' && row.qty === row.qty_base),
    ),
  );
  const cell = (field: (typeof lineFields)[number], row: PurchasingRow) => {
    const value = purchasingText(row[field] ?? '—');
    if (row[field] == null) return '—';
    if (money.has(field)) return rupiah(value, locale);
    if (field === 'stock_location_id') return names.location(value) ?? value;
    if (field === 'condition')
      return value === 'GOOD' ? purchase.good : value === 'DAMAGED' ? purchase.damaged : value;
    return field.includes('qty') ? formatQuantity(value, locale) : value;
  };
  const numeric = (field: string) => money.has(field) || field.includes('qty');
  return (
    <section className="card stack">
      <div className="table-wrap" role="region" aria-label={purchase.lines} tabIndex={0}>
        <table>
          <caption>{purchase.lineCaption}</caption>
          <thead>
            <tr>
              <th>{purchase.goods}</th>
              {fields.map((field) => (
                <th key={field} className={numeric(field) ? 'num' : undefined}>
                  {labels[field] ?? field}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const sku = purchasingText(row.sku_id, '');
              const item = names.item(sku);
              const described =
                typeof row.description_snapshot === 'string' ? row.description_snapshot : '';
              return (
                <tr key={row.id}>
                  <td>{item || !described ? <ItemName item={item} id={sku} /> : described}</td>
                  {fields.map((field) => (
                    <td key={field} className={numeric(field) ? 'num' : undefined}>
                      {cell(field, row)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <TechnicalData
        rows={rows.flatMap((row, index) =>
          technicalFields
            .filter((field) => row[field] != null)
            .map((field): [string, string] => [
              `${index + 1}. ${labels[field] ?? field}`,
              purchasingText(row[field]),
            ]),
        )}
      />
    </section>
  );
}
