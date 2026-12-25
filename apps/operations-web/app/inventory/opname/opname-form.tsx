'use client';

import { Notice } from '@tbpsr/ui';
import { useState, type FormEvent } from 'react';
import type {
  StockOpname,
  StockOpnameCountRequest,
  StockOpnameCreateRequest,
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
  useStockNames,
  WarehouseSelect,
} from '../stock-lookup';
import { useStockLookupText } from '../stock-lookup-i18n';
import { quantityDifference, typedQuantity } from '../stock-quantity';
import { useOpnameText } from './opname-i18n';

type ScopeLine = StockOpnameCreateRequest['lines'][number] & { key: string; item: StockItem };
type CountLine = StockOpnameCountRequest['lines'][number] & { key: string };

const quantityPattern = /^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,4})?$/;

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
  const lookup = useStockLookupText();
  const [warehouseId, setWarehouseId] = useState('');
  const [reasonCodeId, setReasonCodeId] = useState('');
  const [notes, setNotes] = useState('');
  const [freezeMovement, setFreezeMovement] = useState(false);
  const [lines, setLines] = useState<ScopeLine[]>([]);
  const [error, setError] = useState<string>();
  const chosen = new Set(lines.map((line) => stockItemKey(line.sku_id, line.stock_location_id)));

  function addItems(items: StockItem[]) {
    setError(undefined);
    setLines((current) => {
      const taken = new Set(
        current.map((line) => stockItemKey(line.sku_id, line.stock_location_id)),
      );
      const added = items
        .filter((item) => !taken.has(stockItemKey(item.skuId, item.locationId)))
        .map((item) => ({
          key: crypto.randomUUID(),
          sku_id: item.skuId,
          stock_location_id: item.locationId ?? '',
          item,
        }));
      return [...current, ...added].slice(0, maxStockLines);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !warehouseId ||
      !reasonCodeId ||
      lines.length === 0 ||
      lines.some((line) => !line.stock_location_id)
    ) {
      setError(t('required'));
      return;
    }
    if (chosen.size !== lines.length) {
      setError(t('duplicateLine'));
      return;
    }
    setError(undefined);
    onSubmit({
      warehouse_id: warehouseId,
      reason_code_id: reasonCodeId,
      notes: notes.trim() || null,
      freeze_movement: freezeMovement,
      lines: lines.map(({ sku_id, stock_location_id }) => ({ sku_id, stock_location_id })),
    });
  }

  return (
    <form className="form-stack adjustment-form" onSubmit={submit} noValidate>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="grid">
        <WarehouseSelect
          label={t('warehouse')}
          value={warehouseId}
          onChange={(id) => {
            setWarehouseId(id);
            // Racks belong to one warehouse, so the chosen goods no longer apply.
            setLines([]);
          }}
        />
        <ReasonSelect label={t('reason')} value={reasonCodeId} onChange={setReasonCodeId} />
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
        <legend>
          {t('goodsToCount')} ({lines.length})
        </legend>
        <StockItemPicker
          key={warehouseId}
          warehouseId={warehouseId}
          chosen={chosen}
          onPick={addItems}
          whole
        />
        {lines.length === 0 ? <Notice>{lookup('noLines')}</Notice> : null}
        {lines.length ? (
          <ul className="stock-lines" aria-label={t('goodsToCount')}>
            {lines.map((line) => (
              <li key={line.key}>
                <span>
                  <ItemName item={line.item} id={line.sku_id} />
                </span>
                {line.item.locationId ? (
                  <span>{line.item.locationName}</span>
                ) : (
                  <LocationSelect
                    label={lookup('location')}
                    warehouseId={warehouseId}
                    value={line.stock_location_id}
                    onChange={(id) =>
                      setLines((current) =>
                        current.map((item) =>
                          item.key === line.key ? { ...item, stock_location_id: id } : item,
                        ),
                      )
                    }
                  />
                )}
                <button
                  type="button"
                  className="secondary"
                  aria-label={`${lookup('remove')} ${line.item.name}`}
                  onClick={() =>
                    setLines((current) => current.filter((item) => item.key !== line.key))
                  }
                >
                  {lookup('remove')}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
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
  const names = useStockNames({
    warehouseIds: [opname.warehouse_id],
    skuIds: opname.lines.map((line) => line.sku_id),
  });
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
        counted_qty_base: typedQuantity(line.counted_qty_base),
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
          const item = names.item(source.sku_id);
          const difference = quantityDifference(
            typedQuantity(line.counted_qty_base),
            source.system_qty_base,
          );
          return (
            <section
              className="adjustment-line"
              key={line.key}
              aria-labelledby={`count-${line.key}`}
            >
              <h3 id={`count-${line.key}`}>
                {source.line_no}. {item?.name ?? `${t('line')} ${source.line_no}`}
              </h3>
              <dl className="adjustment-metadata">
                <div>
                  <dt>{t('skuCode')}</dt>
                  <dd>
                    <Named name={item?.sku} id={source.sku_id} />
                  </dd>
                </div>
                <div>
                  <dt>{t('location')}</dt>
                  <dd>
                    <Named
                      name={names.location(source.stock_location_id)}
                      id={source.stock_location_id}
                    />
                  </dd>
                </div>
                <div>
                  <dt>{t('systemQuantity')}</dt>
                  <dd>
                    <Quantity value={source.system_qty_base} /> {item?.unit}
                  </dd>
                </div>
              </dl>
              <div className="adjustment-line-grid">
                <div className="field">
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
                  {difference !== null ? (
                    <span className="field-hint">
                      {t('variance')}: <Quantity value={difference} /> {item?.unit}
                    </span>
                  ) : null}
                </div>
                <ReasonSelect
                  label={t('lineReason')}
                  optional
                  value={line.reason_code_id ?? ''}
                  onChange={(id) =>
                    setLines((current) =>
                      current.map((item, itemIndex) =>
                        itemIndex === index ? { ...item, reason_code_id: id || null } : item,
                      ),
                    )
                  }
                />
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
