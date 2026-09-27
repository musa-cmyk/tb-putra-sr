'use client';

import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import type {
  StockOpname,
  StockOpnameCountRequest,
  StockOpnameCreateRequest,
} from '../inventory-api';
import { useOpnameText } from './opname-i18n';

type ScopeLine = StockOpnameCreateRequest['lines'][number] & { key: string };
type CountLine = StockOpnameCountRequest['lines'][number] & { key: string };

const quantityPattern = /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/;

function emptyScopeLine(): ScopeLine {
  return { key: crypto.randomUUID(), sku_id: '', stock_location_id: '' };
}

export function OpnameCreateForm({
  pending,
  onCancel,
  onSubmit,
}: {
  pending: boolean;
  onCancel: () => void;
  onSubmit: (draft: StockOpnameCreateRequest) => void;
}) {
  const t = useOpnameText();
  const [warehouseId, setWarehouseId] = useState('');
  const [reasonCodeId, setReasonCodeId] = useState('');
  const [notes, setNotes] = useState('');
  const [freezeMovement, setFreezeMovement] = useState(false);
  const [lines, setLines] = useState<ScopeLine[]>([emptyScopeLine()]);
  const [error, setError] = useState<string>();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = lines.map((line) => ({
      sku_id: line.sku_id.trim(),
      stock_location_id: line.stock_location_id.trim(),
    }));
    if (
      !warehouseId.trim() ||
      !reasonCodeId.trim() ||
      normalized.length === 0 ||
      normalized.some((line) => !line.sku_id || !line.stock_location_id)
    ) {
      setError(t('required'));
      return;
    }
    const keys = normalized.map((line) => `${line.sku_id}:${line.stock_location_id}`);
    if (new Set(keys).size !== keys.length) {
      setError(t('duplicateLine'));
      return;
    }
    setError(undefined);
    onSubmit({
      warehouse_id: warehouseId.trim(),
      reason_code_id: reasonCodeId.trim(),
      notes: notes.trim() || null,
      freeze_movement: freezeMovement,
      lines: normalized,
    });
  }

  return (
    <form className="form-stack adjustment-form" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="grid">
        <label className="field">
          {t('warehouseId')}
          <input value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)} />
        </label>
        <label className="field">
          {t('reasonCodeId')}
          <input value={reasonCodeId} onChange={(event) => setReasonCodeId(event.target.value)} />
        </label>
        <label className="field">
          {t('notes')}
          <textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} />
        </label>
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={freezeMovement}
            onChange={(event) => setFreezeMovement(event.target.checked)}
          />
          {t('freezeMovement')}
        </label>
      </div>
      <fieldset className="adjustment-lines">
        <legend>{t('lines')}</legend>
        {lines.map((line, index) => (
          <section className="adjustment-line" key={line.key} aria-labelledby={`scope-${line.key}`}>
            <div className="adjustment-line-heading">
              <h3 id={`scope-${line.key}`}>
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
              <label className="field">
                {t('skuId')}
                <input
                  value={line.sku_id}
                  onChange={(event) =>
                    setLines((current) =>
                      current.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, sku_id: event.target.value } : item,
                      ),
                    )
                  }
                />
              </label>
              <label className="field">
                {t('locationId')}
                <input
                  value={line.stock_location_id}
                  onChange={(event) =>
                    setLines((current) =>
                      current.map((item, itemIndex) =>
                        itemIndex === index
                          ? { ...item, stock_location_id: event.target.value }
                          : item,
                      ),
                    )
                  }
                />
              </label>
            </div>
          </section>
        ))}
        <button
          type="button"
          className="secondary"
          onClick={() => setLines((current) => [...current, emptyScopeLine()])}
        >
          {t('addLine')}
        </button>
      </fieldset>
      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : t('create')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}

export function OpnameCountForm({
  opname,
  pending,
  onCancel,
  onSubmit,
}: {
  opname: StockOpname;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (body: Omit<StockOpnameCountRequest, 'expected_version'>) => void;
}) {
  const t = useOpnameText();
  const [lines, setLines] = useState<CountLine[]>(() =>
    opname.lines.map((line) => ({
      key: line.id,
      line_id: line.id,
      counted_qty_base: line.counted_qty_base ?? '',
      reason_code_id: line.reason_code_id,
      note: line.note,
    })),
  );
  const [error, setError] = useState<string>();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const changed = lines
      .map((line) => ({
        line_id: line.line_id,
        counted_qty_base: line.counted_qty_base.trim(),
        reason_code_id: line.reason_code_id?.trim() || null,
        note: line.note?.trim() || null,
      }))
      .filter((line) => line.counted_qty_base !== '');
    if (changed.length === 0) {
      setError(t('countRequired'));
      return;
    }
    if (changed.some((line) => !quantityPattern.test(line.counted_qty_base))) {
      setError(t('invalidQuantity'));
      return;
    }
    setError(undefined);
    onSubmit({ lines: changed });
  }

  return (
    <form className="form-stack adjustment-form" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <fieldset className="adjustment-lines">
        <legend>{t('lines')}</legend>
        {lines.map((line, index) => {
          const source = opname.lines[index]!;
          return (
            <section
              className="adjustment-line"
              key={line.key}
              aria-labelledby={`count-${line.key}`}
            >
              <h3 id={`count-${line.key}`}>
                {t('line')} {source.line_no}
              </h3>
              <dl className="adjustment-metadata">
                <div>
                  <dt>{t('skuId')}</dt>
                  <dd className="mono">{source.sku_id}</dd>
                </div>
                <div>
                  <dt>{t('locationId')}</dt>
                  <dd className="mono">{source.stock_location_id}</dd>
                </div>
                <div>
                  <dt>{t('systemQuantity')}</dt>
                  <dd className="mono">{source.system_qty_base}</dd>
                </div>
              </dl>
              <div className="adjustment-line-grid">
                <label className="field">
                  {t('countedQuantity')}
                  <input
                    inputMode="decimal"
                    value={line.counted_qty_base}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, counted_qty_base: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
                <label className="field">
                  {t('lineReason')}
                  <input
                    value={line.reason_code_id ?? ''}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, reason_code_id: event.target.value || null }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
                <label className="field">
                  {t('lineNote')}
                  <input
                    value={line.note ?? ''}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item, itemIndex) =>
                          itemIndex === index
                            ? { ...item, note: event.target.value || null }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
              </div>
            </section>
          );
        })}
      </fieldset>
      <div className="page-actions">
        <button type="submit" disabled={pending}>
          {pending ? t('saving') : t('saveCounts')}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={onCancel}>
          {t('dismiss')}
        </button>
      </div>
    </form>
  );
}
