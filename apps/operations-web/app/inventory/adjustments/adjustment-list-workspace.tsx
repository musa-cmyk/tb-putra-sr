'use client';

import { useInventoryErrorMessage } from '../inventory-errors';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useRouter } from 'next/navigation';
import type { Route } from 'next';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import { Named, useStockNames, WarehouseSelect } from '../stock-lookup';
import { useStockStatus } from '../stock-lookup-i18n';
import {
  createStockAdjustment,
  InventoryApiError,
  listStockAdjustments,
  type InventoryContext,
  type StockAdjustmentStatus,
} from '../inventory-api';
import { AdjustmentForm, type AdjustmentDraft } from './adjustment-form';
import { useAdjustmentText } from './adjustment-i18n';
import { DocumentNumber, IconButton, IconLink } from '../../components/tidy';

const statuses: StockAdjustmentStatus[] = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'CANCELLED',
];

export function StockAdjustmentListContent() {
  const { accessToken, profile } = useSession();
  const t = useAdjustmentText();
  const statusText = useStockStatus();
  const names = useStockNames({});
  const errorMessage = useInventoryErrorMessage();
  const router = useRouter();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [draftStatus, setDraftStatus] = useState<StockAdjustmentStatus | ''>('');
  const [draftWarehouse, setDraftWarehouse] = useState('');
  const [status, setStatus] = useState<StockAdjustmentStatus | ''>('');
  const [warehouseId, setWarehouseId] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const feedbackRef = useRef<HTMLDivElement>(null);

  const adjustments = useQuery({
    queryKey: ['stock-adjustments', companyId, status, warehouseId, cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listStockAdjustments(context!, {
        ...(status ? { status } : {}),
        ...(warehouseId ? { warehouseId } : {}),
        ...(cursor ? { cursor } : {}),
      }),
  });
  const createMutation = useMutation({
    mutationFn: (draft: AdjustmentDraft) => createStockAdjustment(context!, draft),
    onSuccess: (created) => router.push(`/inventory/adjustments/${created.id}` as Route),
    onError: () => feedbackRef.current?.focus(),
  });

  const error = adjustments.error instanceof InventoryApiError ? adjustments.error : null;
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';
  const hasFilters = Boolean(status || warehouseId);
  const canCreate = Boolean(profile?.permissions.includes('inventory.adjustment.create'));

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus(draftStatus);
    setWarehouseId(draftWarehouse);
    setCursor(undefined);
    setHistory([]);
  }

  return (
    <PageShell
      eyebrow={t('eyebrow')}
      title={t('title')}
      actions={
        canCreate ? (
          <button type="button" onClick={() => setCreating(true)}>
            {t('createDraft')}
          </button>
        ) : undefined
      }
    >
      <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
        {createMutation.error ? (
          <Notice kind="error">{errorMessage(createMutation.error, t('unavailable'))}</Notice>
        ) : null}
      </div>

      {creating ? (
        <section className="card adjustment-editor" aria-labelledby="adjustment-create-heading">
          <h2 id="adjustment-create-heading">{t('createDraft')}</h2>
          <AdjustmentForm
            pending={createMutation.isPending}
            onCancel={() => setCreating(false)}
            onSubmit={(draft) => createMutation.mutate(draft)}
          />
        </section>
      ) : null}

      <section className="card inventory-filters" aria-label={t('filters')}>
        <form className="filter-form" onSubmit={applyFilters}>
          <div className="grid">
            <label className="field">
              {t('status')}
              <select
                value={draftStatus}
                onChange={(event) =>
                  setDraftStatus(event.target.value as StockAdjustmentStatus | '')
                }
              >
                <option value="">{t('allStatuses')}</option>
                {statuses.map((item) => (
                  <option key={item} value={item}>
                    {statusText(item)}
                  </option>
                ))}
              </select>
            </label>
            <WarehouseSelect
              any
              label={t('warehouse')}
              value={draftWarehouse}
              onChange={setDraftWarehouse}
            />
          </div>
          <div className="filter-actions">
            <IconButton icon="search" tone="primary" label={t('applyFilters')} type="submit" />
            <IconButton
              icon="close"
              label={t('clearFilters')}
              onClick={() => {
                setDraftStatus('');
                setDraftWarehouse('');
                setStatus('');
                setWarehouseId('');
                setCursor(undefined);
                setHistory([]);
              }}
            />
          </div>
        </form>
      </section>

      <section className="adjustment-results" aria-live="polite" aria-busy={adjustments.isLoading}>
        {adjustments.isLoading ? (
          <div className="loading" role="status">
            {t('loading')}
          </div>
        ) : null}
        {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
        {adjustments.isError && !forbidden ? (
          <Notice kind="error">
            {t('unavailable')}{' '}
            <button className="secondary inline-action" onClick={() => void adjustments.refetch()}>
              {t('retry')}
            </button>
          </Notice>
        ) : null}
        {adjustments.isSuccess && adjustments.data?.items.length === 0 ? (
          <Notice>{hasFilters ? t('filteredEmpty') : t('empty')}</Notice>
        ) : null}
        {adjustments.isSuccess && adjustments.data?.items.length ? (
          <ul className="row-list" aria-label={t('title')}>
            {adjustments.data.items.map((item) => (
              <li key={item.id}>
                <div className="row-title">
                  <div>
                    <h2>
                      <DocumentNumber value={item.document_no} />
                    </h2>
                  </div>
                  <StatusBadge status={item.effective_workflow_label}>
                    {statusText(item.effective_workflow_label)}
                  </StatusBadge>
                </div>
                <dl>
                  <div>
                    <dt>{t('warehouse')}</dt>
                    <dd>
                      <Named name={names.warehouse(item.warehouse_id)} id={item.warehouse_id} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('lines')}</dt>
                    <dd>{item.lines.length}</dd>
                  </div>
                </dl>
                <IconLink
                  icon="open"
                  label={t('viewDetail')}
                  href={`/inventory/adjustments/${item.id}` as Route}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {adjustments.isSuccess && adjustments.data?.items.length ? (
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
            disabled={!adjustments.data.nextCursor}
            onClick={() => {
              if (!adjustments.data?.nextCursor) return;
              setHistory((current) => [...current, cursor ?? '']);
              setCursor(adjustments.data.nextCursor);
            }}
          />
        </nav>
      ) : null}
    </PageShell>
  );
}

export default function StockAdjustmentListPage() {
  return (
    <Protected permission="inventory.adjustment.read">
      <AppHeader />
      <StockAdjustmentListContent />
    </Protected>
  );
}
