'use client';

import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import type {
  StockAdjustment,
  StockAdjustmentCreateRequest,
  StockAdjustmentUpdateRequest,
} from '../inventory-api';
import { useAdjustmentText } from './adjustment-i18n';

type LineInput = StockAdjustmentCreateRequest['lines'][number] & { key: string };

export interface AdjustmentDraft {
  warehouse_id: string;
  adjustment_type: string;
  reason_code_id: string;
  notes: string | null;
  lines: StockAdjustmentCreateRequest['lines'];
}

const quantityPattern = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/;

function emptyLine(): LineInput {
  return {
    key: crypto.randomUUID(),
    sku_id: '',
    stock_location_id: '',
    sku_unit_id: '',
    quantity_delta: '',
    reason_code_id: null,
    note: null,
  };
}

function initialLines(adjustment?: StockAdjustment): LineInput[] {
  if (!adjustment) return [emptyLine()];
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
  const [warehouseId, setWarehouseId] = useState(adjustment?.warehouse_id ?? '');
  const [adjustmentType, setAdjustmentType] = useState(adjustment?.adjustment_type ?? '');
  const [reasonCodeId, setReasonCodeId] = useState(adjustment?.reason_code_id ?? '');
  const [notes, setNotes] = useState(adjustment?.notes ?? '');
  const [lines, setLines] = useState<LineInput[]>(() => initialLines(adjustment));
  const [error, setError] = useState<string>();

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
      quantity_delta: line.quantity_delta.trim(),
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
          <label className="field">
            {t('warehouseId')}
            <input
              value={warehouseId}
              onChange={(event) => setWarehouseId(event.target.value)}
              required
            />
          </label>
        ) : null}
        {!adjustment ? (
          <label className="field">
            {t('adjustmentType')}
            <input
              value={adjustmentType}
              onChange={(event) => setAdjustmentType(event.target.value)}
              required
            />
          </label>
        ) : null}
        <label className="field">
          {t('reasonCode')}
          <input
            value={reasonCodeId}
            onChange={(event) => setReasonCodeId(event.target.value)}
            required
          />
        </label>
        <label className="field">
          {t('notes')}
          <textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
      </div>

      <fieldset className="adjustment-lines">
        <legend>{t('lines')}</legend>
        {lines.map((line, index) => (
          <section className="adjustment-line" key={line.key} aria-labelledby={`line-${line.key}`}>
            <div className="adjustment-line-heading">
              <h3 id={`line-${line.key}`}>
                {t('line')} {index + 1}
              </h3>
              {lines.length > 1 ? (
                <button
                  type="button"
                  className="danger"
                  onClick={() => setLines((current) => current.filter((_, item) => item !== index))}
                >
                  {t('removeLine')}
                </button>
              ) : null}
            </div>
            <div className="adjustment-line-grid">
              {(
                [
                  ['sku_id', 'skuId'],
                  ['stock_location_id', 'locationId'],
                  ['sku_unit_id', 'skuUnitId'],
                  ['quantity_delta', 'quantityDelta'],
                  ['reason_code_id', 'lineReason'],
                  ['note', 'lineNote'],
                ] as const
              ).map(([field, label]) => (
                <label className="field" key={field}>
                  {t(label)}
                  <input
                    value={line[field] ?? ''}
                    required={
                      field === 'sku_id' ||
                      field === 'stock_location_id' ||
                      field === 'sku_unit_id' ||
                      field === 'quantity_delta'
                    }
                    inputMode={field === 'quantity_delta' ? 'decimal' : undefined}
                    onChange={(event) => changeLine(index, field, event.target.value)}
                  />
                </label>
              ))}
            </div>
          </section>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() => setLines((current) => [...current, emptyLine()])}
        >
          {t('addLine')}
        </button>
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
