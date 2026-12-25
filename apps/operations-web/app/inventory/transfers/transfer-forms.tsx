'use client';

import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import type {
  StockTransfer,
  StockTransferCreateRequest,
  StockTransferDispatchRequest,
  StockTransferReceiptRequest,
  TransferDiscrepancyCreateRequest,
} from '../inventory-api';
import { Quantity } from '../../components/quantity';
import type { StockItem } from '../stock-lookup-api';
import {
  ItemName,
  LocationSelect,
  maxStockLines,
  Named,
  ReasonSelect,
  StockItemPicker,
  stockItemKey,
  UnitSelect,
  useStockNames,
  WarehouseSelect,
} from '../stock-lookup';
import { useStockLookupText, useStockStatus } from '../stock-lookup-i18n';
import { typedQuantity } from '../stock-quantity';
import { useTransferText } from './transfer-i18n';

function useTransferNames(transfer?: StockTransfer) {
  return useStockNames({
    warehouseIds: [transfer?.source_warehouse_id, transfer?.destination_warehouse_id],
    skuIds: transfer?.lines.map((line) => line.sku_id) ?? [],
  });
}

const decimalPattern = /^(?:0|[1-9]\d*)(?:\.\d{1,4})?$/;
const zeroPattern = /^0(?:\.0+)?$/;

type DraftLine = StockTransferCreateRequest['lines'][number] & { key: string; item?: StockItem };

export type TransferDraft = StockTransferCreateRequest;

export function TransferDraftForm({
  transfer,
  pending,
  onCancel,
  onSubmit,
}: {
  transfer?: StockTransfer;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (draft: TransferDraft) => void;
}) {
  const t = useTransferText();
  const lookup = useStockLookupText();
  const names = useTransferNames(transfer);
  const [sourceWarehouse, setSourceWarehouse] = useState(transfer?.source_warehouse_id ?? '');
  const [destinationWarehouse, setDestinationWarehouse] = useState(
    transfer?.destination_warehouse_id ?? '',
  );
  const [reasonCode, setReasonCode] = useState(transfer?.reason_code_id ?? '');
  const [notes, setNotes] = useState(transfer?.notes ?? '');
  const [lines, setLines] = useState<DraftLine[]>(() =>
    transfer
      ? transfer.lines.map((line) => ({
          key: line.id,
          sku_id: line.sku_id,
          sku_unit_id: line.sku_unit_id,
          source_stock_location_id: line.source_stock_location_id,
          destination_stock_location_id: line.destination_stock_location_id,
          quantity: line.quantity,
        }))
      : [],
  );
  const [error, setError] = useState<string>();
  const chosen = new Set(
    lines.map((line) => stockItemKey(line.sku_id, line.source_stock_location_id)),
  );

  function addItems(items: StockItem[]) {
    setError(undefined);
    setLines((current) =>
      [
        ...current,
        ...items.map((item) => ({
          key: crypto.randomUUID(),
          sku_id: item.skuId,
          sku_unit_id: '',
          source_stock_location_id: item.locationId ?? '',
          destination_stock_location_id: '',
          quantity: '',
          item,
        })),
      ].slice(0, maxStockLines),
    );
  }

  function changeLine(index: number, field: keyof DraftLine, value: string) {
    setLines((current) =>
      current.map((line, lineIndex) => (lineIndex === index ? { ...line, [field]: value } : line)),
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const source = sourceWarehouse.trim();
    const destination = destinationWarehouse.trim();
    const normalized = lines.map((line) => ({
      sku_id: line.sku_id.trim(),
      sku_unit_id: line.sku_unit_id.trim(),
      source_stock_location_id: line.source_stock_location_id.trim(),
      destination_stock_location_id: line.destination_stock_location_id.trim(),
      quantity: typedQuantity(line.quantity),
    }));
    if (
      !source ||
      !destination ||
      !reasonCode.trim() ||
      normalized.length === 0 ||
      normalized.some((line) => Object.values(line).some((value) => !value))
    ) {
      setError(t('required'));
      return;
    }
    if (source === destination) {
      setError(t('distinctWarehouses'));
      return;
    }
    if (
      normalized.some(
        (line) => !decimalPattern.test(line.quantity) || zeroPattern.test(line.quantity),
      )
    ) {
      setError(t('invalidQuantity'));
      return;
    }
    const dimensions = normalized.map(
      (line) =>
        `${line.sku_id}:${line.source_stock_location_id}:${line.destination_stock_location_id}`,
    );
    if (new Set(dimensions).size !== dimensions.length) {
      setError(t('duplicateLine'));
      return;
    }
    setError(undefined);
    onSubmit({
      source_warehouse_id: source,
      destination_warehouse_id: destination,
      reason_code_id: reasonCode.trim(),
      notes: notes.trim() || null,
      lines: normalized,
    });
  }

  return (
    <form className="form-stack adjustment-form" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="grid">
        {!transfer ? (
          <WarehouseSelect
            label={t('sourceWarehouse')}
            value={sourceWarehouse}
            onChange={(id) => {
              setSourceWarehouse(id);
              // Racks belong to one warehouse, so the chosen goods no longer apply.
              setLines([]);
            }}
          />
        ) : null}
        {!transfer ? (
          <WarehouseSelect
            label={t('destinationWarehouse')}
            value={destinationWarehouse}
            onChange={(id) => {
              setDestinationWarehouse(id);
              setLines((current) =>
                current.map((line) => ({ ...line, destination_stock_location_id: '' })),
              );
            }}
          />
        ) : null}
        <ReasonSelect label={t('reasonCode')} value={reasonCode} onChange={setReasonCode} />
        <label className="field">
          {t('notes')}
          <textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
      </div>
      <fieldset className="adjustment-lines">
        <legend>
          {t('lines')} ({lines.length})
        </legend>
        <StockItemPicker
          key={sourceWarehouse}
          warehouseId={sourceWarehouse}
          chosen={chosen}
          onPick={addItems}
        />
        {lines.length === 0 ? <Notice>{lookup('noLines')}</Notice> : null}
        {lines.map((line, index) => {
          const item = line.item ?? names.item(line.sku_id);
          const title = item?.name ?? `${t('line')} ${index + 1}`;
          return (
            <section className="adjustment-line" key={line.key} aria-labelledby={`trf-${line.key}`}>
              <div className="adjustment-line-heading">
                <h3 id={`trf-${line.key}`}>
                  {index + 1}. {title}
                  {item ? <span className="inventory-secondary">{item.sku}</span> : null}
                </h3>
                <button
                  type="button"
                  className="secondary"
                  aria-label={`${lookup('remove')} ${title}`}
                  onClick={() => setLines((current) => current.filter((_, row) => row !== index))}
                >
                  {lookup('remove')}
                </button>
              </div>
              <div className="adjustment-line-grid">
                <LocationSelect
                  label={t('sourceLocation')}
                  warehouseId={sourceWarehouse}
                  value={line.source_stock_location_id}
                  known={line.item?.locationName ?? names.location(line.source_stock_location_id)}
                  onChange={(id) => changeLine(index, 'source_stock_location_id', id)}
                />
                <LocationSelect
                  key={destinationWarehouse}
                  label={t('destinationLocation')}
                  warehouseId={destinationWarehouse}
                  value={line.destination_stock_location_id}
                  known={names.location(line.destination_stock_location_id)}
                  onChange={(id) => changeLine(index, 'destination_stock_location_id', id)}
                />
                <UnitSelect
                  label={t('skuUnitId')}
                  skuId={line.sku_id}
                  value={line.sku_unit_id}
                  onChange={(id) => changeLine(index, 'sku_unit_id', id)}
                />
                <label className="field">
                  {t('quantity')}
                  <input
                    inputMode="decimal"
                    value={line.quantity}
                    onChange={(event) => changeLine(index, 'quantity', event.target.value)}
                  />
                </label>
              </div>
            </section>
          );
        })}
      </fieldset>
      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : transfer ? t('save') : t('create')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}

export function TransferDispatchForm({
  transfer,
  pending,
  onCancel,
  onSubmit,
}: {
  transfer: StockTransfer;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (body: Omit<StockTransferDispatchRequest, 'expected_version'>) => void;
}) {
  const t = useTransferText();
  const names = useTransferNames(transfer);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = transfer.lines
      .map((line) => ({
        line_id: line.id,
        quantity_base: typedQuantity(quantities[line.id] ?? ''),
      }))
      .filter((line) => line.quantity_base !== '');
    if (
      lines.length === 0 ||
      lines.some(
        (line) => !decimalPattern.test(line.quantity_base) || zeroPattern.test(line.quantity_base),
      )
    ) {
      setError(t('invalidQuantity'));
      return;
    }
    setError(undefined);
    onSubmit({ dispatch_id: crypto.randomUUID(), lines });
  }

  return (
    <form className="form-stack" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="transfer-event-grid">
        {transfer.lines.map((line) => (
          <div className="card" key={line.id}>
            <h3>
              {line.line_no}. <ItemName item={names.item(line.sku_id)} id={line.sku_id} />
            </h3>
            <p className="field-hint">
              {t('sourceLocation')}:{' '}
              <Named
                name={names.location(line.source_stock_location_id)}
                id={line.source_stock_location_id}
              />
              <br />
              {t('remainingShip')}: <Quantity value={line.remaining_to_ship_qty_base} />{' '}
              {names.item(line.sku_id)?.unit}
            </p>
            <label className="field">
              {t('dispatchQuantity')}
              <input
                inputMode="decimal"
                value={quantities[line.id] ?? ''}
                onChange={(event) =>
                  setQuantities((current) => ({ ...current, [line.id]: event.target.value }))
                }
              />
            </label>
          </div>
        ))}
      </div>
      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : t('dispatch')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}

type ReceiptDraft = {
  accepted: string;
  damaged: string;
  rejected: string;
  shortage: string;
  overage: string;
  reason: string;
  notes: string;
};

const emptyReceipt: ReceiptDraft = {
  accepted: '',
  damaged: '',
  rejected: '',
  shortage: '',
  overage: '',
  reason: '',
  notes: '',
};

export function TransferReceiptForm({
  transfer,
  pending,
  onCancel,
  onSubmit,
}: {
  transfer: StockTransfer;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (body: Omit<StockTransferReceiptRequest, 'expected_version'>) => void;
}) {
  const t = useTransferText();
  const names = useTransferNames(transfer);
  const [drafts, setDrafts] = useState<Record<string, ReceiptDraft>>({});
  const [error, setError] = useState<string>();

  function change(lineId: string, field: keyof ReceiptDraft, value: string) {
    setDrafts((current) => ({
      ...current,
      [lineId]: { ...(current[lineId] ?? emptyReceipt), [field]: value },
    }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const lines = transfer.lines.flatMap((line) => {
      const draft = drafts[line.id];
      if (!draft) return [];
      const values = [
        draft.accepted,
        draft.damaged,
        draft.rejected,
        draft.shortage,
        draft.overage,
      ].map((value) => typedQuantity(value) || '0');
      if (values.every((value) => zeroPattern.test(value))) return [];
      return [
        {
          line_id: line.id,
          accepted_qty_base: values[0]!,
          damaged_qty_base: values[1]!,
          rejected_qty_base: values[2]!,
          shortage_qty_base: values[3]!,
          overage_qty_base: values[4]!,
          ...(draft.reason.trim() ? { reason_code_id: draft.reason.trim() } : {}),
          ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {}),
        },
      ];
    });
    if (lines.length === 0) {
      setError(t('receiptRequired'));
      return;
    }
    if (
      lines.some((line) =>
        [
          line.accepted_qty_base,
          line.damaged_qty_base,
          line.rejected_qty_base,
          line.shortage_qty_base,
          line.overage_qty_base,
        ].some((value) => !decimalPattern.test(value)),
      )
    ) {
      setError(t('invalidQuantity'));
      return;
    }
    const missingReason = lines.some(
      (line) =>
        [
          line.damaged_qty_base,
          line.rejected_qty_base,
          line.shortage_qty_base,
          line.overage_qty_base,
        ].some((value) => !zeroPattern.test(value)) && !line.reason_code_id,
    );
    if (missingReason) {
      setError(t('discrepancyRequired'));
      return;
    }
    setError(undefined);
    onSubmit({ receipt_id: crypto.randomUUID(), lines });
  }

  return (
    <form className="form-stack" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="transfer-event-grid">
        {transfer.lines.map((line) => {
          const draft = drafts[line.id] ?? emptyReceipt;
          return (
            <fieldset className="card adjustment-lines" key={line.id}>
              <legend>
                {line.line_no}. {names.item(line.sku_id)?.name ?? line.sku_id}
              </legend>
              <p className="field-hint">
                {t('remainingTransit')}: <Quantity value={line.remaining_in_transit_qty_base} />{' '}
                {names.item(line.sku_id)?.unit}
                <br />
                {t('destinationLocation')}:{' '}
                <Named
                  name={names.location(line.destination_stock_location_id)}
                  id={line.destination_stock_location_id}
                />
              </p>
              <div className="adjustment-line-grid">
                {(
                  [
                    ['accepted', 'acceptedQuantity'],
                    ['damaged', 'damagedQuantity'],
                    ['rejected', 'rejectedQuantity'],
                    ['shortage', 'shortageQuantity'],
                    ['overage', 'overageQuantity'],
                  ] as const
                ).map(([field, label]) => (
                  <label className="field" key={field}>
                    {t(label)}
                    <input
                      inputMode="decimal"
                      value={draft[field]}
                      onChange={(event) => change(line.id, field, event.target.value)}
                    />
                  </label>
                ))}
                <ReasonSelect
                  label={t('receiptReason')}
                  value={draft.reason}
                  onChange={(id) => change(line.id, 'reason', id)}
                />
                <label className="field">
                  {t('receiptNotes')}
                  <input
                    value={draft.notes}
                    onChange={(event) => change(line.id, 'notes', event.target.value)}
                  />
                </label>
              </div>
            </fieldset>
          );
        })}
      </div>
      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : t('receive')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}

export function TransferDiscrepancyForm({
  transfer,
  pending,
  onCancel,
  onSubmit,
}: {
  transfer: StockTransfer;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (body: Omit<TransferDiscrepancyCreateRequest, 'expected_version'>) => void;
}) {
  const t = useTransferText();
  const names = useTransferNames(transfer);
  const statusText = useStockStatus();
  const [lineId, setLineId] = useState('');
  const [category, setCategory] =
    useState<TransferDiscrepancyCreateRequest['category']>('SHORT_RECEIPT');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string>();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lineId || !quantity.trim() || !reason.trim()) {
      setError(t('discrepancyRequired'));
      return;
    }
    if (
      !decimalPattern.test(typedQuantity(quantity)) ||
      zeroPattern.test(typedQuantity(quantity))
    ) {
      setError(t('invalidQuantity'));
      return;
    }
    setError(undefined);
    onSubmit({
      line_id: lineId,
      category,
      quantity_base: typedQuantity(quantity),
      reason_code_id: reason.trim(),
      notes: notes.trim() || null,
    });
  }

  return (
    <form className="form-stack" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="grid">
        <label className="field">
          {t('line')}
          <select value={lineId} onChange={(event) => setLineId(event.target.value)}>
            <option value="">{t('none')}</option>
            {transfer.lines.map((line) => (
              <option key={line.id} value={line.id}>
                {line.line_no} — {names.item(line.sku_id)?.name ?? line.sku_id}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t('discrepancyCategory')}
          <select
            value={category}
            onChange={(event) =>
              setCategory(event.target.value as TransferDiscrepancyCreateRequest['category'])
            }
          >
            {['SHORT_RECEIPT', 'OVER_RECEIPT', 'DAMAGED', 'REJECTED', 'WRONG_ITEM', 'OTHER'].map(
              (item) => (
                <option key={item} value={item}>
                  {statusText(item)}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="field">
          {t('discrepancyQuantity')}
          <input
            inputMode="decimal"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </label>
        <ReasonSelect label={t('discrepancyReason')} value={reason} onChange={setReason} />
        <label className="field">
          {t('discrepancyNotes')}
          <textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
      </div>
      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : t('raiseDiscrepancy')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}
