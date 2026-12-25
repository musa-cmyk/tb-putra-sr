'use client';

import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import type {
  StockAdjustment,
  StockAdjustmentCreateRequest,
  StockAdjustmentUpdateRequest,
} from '../inventory-api';
import type { StockItem } from '../stock-lookup-api';
import {
  LocationSelect,
  maxStockLines,
  ReasonSelect,
  StockItemPicker,
  stockItemKey,
  UnitSelect,
  useStockNames,
  WarehouseSelect,
} from '../stock-lookup';
import { useStockLookupText } from '../stock-lookup-i18n';
import { typedQuantity } from '../stock-quantity';
import { useAdjustmentText } from './adjustment-i18n';

type LineInput = StockAdjustmentCreateRequest['lines'][number] & { key: string; item?: StockItem };

export interface AdjustmentDraft {
  warehouse_id: string;
  adjustment_type: string;
  reason_code_id: string;
  notes: string | null;
  lines: StockAdjustmentCreateRequest['lines'];
}

const quantityPattern = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/;

/** The free type column is varchar(16) in capitals; the reason code is the closest description. */
function typeFromReason(code: string) {
  const value = code
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .slice(0, 16);
  return /^[A-Z]/.test(value) ? value : '';
}

function initialLines(adjustment?: StockAdjustment): LineInput[] {
  if (!adjustment) return [];
  return adjustment.lines.map((line) => ({
    key: line.id,
    sku_id: line.sku_id,
    stock_location_id: line.stock_location_id,
    sku_unit_id: line.sku_unit_id,
    quantity_delta: line.quantity_delta,
    reason_code_id: line.reason_code_id ?? null,
    note: line.note ?? null,
  }));
}

export function AdjustmentForm({
  adjustment,
  pending,
  onCancel,
  onSubmit,
}: {
  adjustment?: StockAdjustment;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (draft: AdjustmentDraft) => void;
}) {
  const t = useAdjustmentText();
  const lookup = useStockLookupText();
  const names = useStockNames({
    warehouseIds: [adjustment?.warehouse_id],
    skuIds: adjustment?.lines.map((line) => line.sku_id) ?? [],
  });
  const [warehouseId, setWarehouseId] = useState(adjustment?.warehouse_id ?? '');
  const [adjustmentType, setAdjustmentType] = useState(adjustment?.adjustment_type ?? '');
  const [typeEdited, setTypeEdited] = useState(false);
  const [reasonCodeId, setReasonCodeId] = useState(adjustment?.reason_code_id ?? '');
  const [notes, setNotes] = useState(adjustment?.notes ?? '');
  const [lines, setLines] = useState<LineInput[]>(() => initialLines(adjustment));
  const [error, setError] = useState<string>();
  const chosen = new Set(lines.map((line) => stockItemKey(line.sku_id, line.stock_location_id)));

  function addItems(items: StockItem[]) {
    setError(undefined);
    setLines((current) =>
      [
        ...current,
        ...items.map((item) => ({
          key: crypto.randomUUID(),
          sku_id: item.skuId,
          stock_location_id: item.locationId ?? '',
          sku_unit_id: '',
          quantity_delta: '',
          reason_code_id: null,
          note: null,
          item,
        })),
      ].slice(0, maxStockLines),
    );
  }

  function changeLine(index: number, field: keyof LineInput, value: string) {
    setLines((current) =>
      current.map((line, lineIndex) =>
        lineIndex === index
          ? {
              ...line,
              [field]: field === 'reason_code_id' || field === 'note' ? value || null : value,
            }
          : line,
      ),
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedLines = lines.map((line) => ({
      sku_id: line.sku_id.trim(),
      stock_location_id: line.stock_location_id.trim(),
      sku_unit_id: line.sku_unit_id.trim(),
      quantity_delta: typedQuantity(line.quantity_delta),
      reason_code_id: line.reason_code_id?.trim() || null,
      note: line.note?.trim() || null,
    }));
    if (
      (!adjustment && (!warehouseId.trim() || !adjustmentType.trim())) ||
      !reasonCodeId.trim() ||
      normalizedLines.length === 0 ||
      normalizedLines.some(
        (line) =>
          !line.sku_id || !line.stock_location_id || !line.sku_unit_id || !line.quantity_delta,
      )
    ) {
      setError(t('required'));
      return;
    }
    if (normalizedLines.some((line) => !quantityPattern.test(line.quantity_delta))) {
      setError(t('invalidQuantity'));
      return;
    }
    setError(undefined);
    onSubmit({
      warehouse_id: warehouseId.trim(),
      adjustment_type: adjustmentType.trim().toUpperCase(),
      reason_code_id: reasonCodeId.trim(),
      notes: notes.trim() || null,
      lines: normalizedLines,
    });
  }

  return (
    <form className="form-stack adjustment-form" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="grid">
        {!adjustment ? (
          <WarehouseSelect
            label={t('warehouse')}
            value={warehouseId}
            onChange={(id) => {
              setWarehouseId(id);
              // Racks belong to one warehouse, so the chosen goods no longer apply.
              setLines([]);
            }}
          />
        ) : null}
        <ReasonSelect
          label={t('reasonCode')}
          value={reasonCodeId}
          onChange={(id, code) => {
            setReasonCodeId(id);
            if (!typeEdited) setAdjustmentType(typeFromReason(code));
          }}
        />
        {!adjustment ? (
          <label className="field">
            {t('adjustmentType')}
            <input
              value={adjustmentType}
              maxLength={16}
              onChange={(event) => {
                setTypeEdited(event.target.value !== '');
                setAdjustmentType(event.target.value);
              }}
              required
            />
          </label>
        ) : null}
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
          key={warehouseId}
          warehouseId={warehouseId}
          chosen={chosen}
          onPick={addItems}
        />
        {lines.length === 0 ? <Notice>{lookup('noLines')}</Notice> : null}
        {lines.map((line, index) => {
          const item = line.item ?? names.item(line.sku_id);
          const title = item?.name ?? `${t('line')} ${index + 1}`;
          return (
            <section
              className="adjustment-line"
              key={line.key}
              aria-labelledby={`line-${line.key}`}
            >
              <div className="adjustment-line-heading">
                <h3 id={`line-${line.key}`}>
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
                  label={t('location')}
                  warehouseId={warehouseId}
                  value={line.stock_location_id}
                  known={line.item?.locationName ?? names.location(line.stock_location_id)}
                  onChange={(id) => changeLine(index, 'stock_location_id', id)}
                />
                <UnitSelect
                  label={t('skuUnit')}
                  skuId={line.sku_id}
                  value={line.sku_unit_id}
                  onChange={(id) => changeLine(index, 'sku_unit_id', id)}
                />
                <div className="field">
                  <label className="field">
                    {t('quantityDelta')}
                    <input
                      value={line.quantity_delta}
                      required
                      inputMode="text"
                      onChange={(event) => changeLine(index, 'quantity_delta', event.target.value)}
                    />
                  </label>
                  <span className="field-hint">{t('quantityHint')}</span>
                </div>
                <ReasonSelect
                  label={t('lineReason')}
                  optional
                  value={line.reason_code_id ?? ''}
                  onChange={(id) => changeLine(index, 'reason_code_id', id)}
                />
                <label className="field">
                  {t('lineNote')}
                  <input
                    value={line.note ?? ''}
                    onChange={(event) => changeLine(index, 'note', event.target.value)}
                  />
                </label>
              </div>
            </section>
          );
        })}
      </fieldset>

      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : adjustment ? t('save') : t('create')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}

export function updateBody(
  draft: AdjustmentDraft,
): Omit<StockAdjustmentUpdateRequest, 'expected_version'> {
  return { reason_code_id: draft.reason_code_id, notes: draft.notes, lines: draft.lines };
}
