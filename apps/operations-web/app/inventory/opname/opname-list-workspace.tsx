'use client';

import { useInventoryErrorMessage } from '../inventory-errors';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
import { Named, useStockNames, WarehouseSelect } from '../stock-lookup';
import { useStockStatus } from '../stock-lookup-i18n';
import {
  createStockOpname,
  InventoryApiError,
  listStockOpnames,
  type InventoryContext,
  type StockOpnameCreateRequest,
  type StockOpnameStatus,
} from '../inventory-api';
import { OpnameCreateForm } from './opname-form';
import { useOpnameText } from './opname-i18n';
import { DocumentNumber, IconButton, IconLink } from '../../components/tidy';

const statuses: StockOpnameStatus[] = [
  'DRAFT',
  'COUNTING',
  'REVIEW',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'CANCELLED',
];

export function StockOpnameListContent() {
  const { accessToken, profile } = useSession();
  const router = useRouter();
  const t = useOpnameText();
  const statusText = useStockStatus();
  const names = useStockNames({});
  const errorMessage = useInventoryErrorMessage();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [draftStatus, setDraftStatus] = useState<StockOpnameStatus | ''>('');
  const [draftWarehouse, setDraftWarehouse] = useState('');
  const [status, setStatus] = useState<StockOpnameStatus | ''>('');
  const [warehouseId, setWarehouseId] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const feedbackRef = useRef<HTMLDivElement>(null);

  const opnames = useQuery({
    queryKey: ['stock-opnames', companyId, status, warehouseId, cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listStockOpnames(context!, {
        ...(status ? { status } : {}),
        ...(warehouseId ? { warehouseId } : {}),
        ...(cursor ? { cursor } : {}),
      }),
  });
  const createMutation = useMutation({
    mutationFn: (body: StockOpnameCreateRequest) => createStockOpname(context!, body),
    onSuccess: (created) => router.push(`/inventory/opname/${created.id}` as Route),
    onError: () => feedbackRef.current?.focus(),
  });

  const error = opnames.error instanceof InventoryApiError ? opnames.error : null;
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';
  const hasFilters = Boolean(status || warehouseId);
  const canCreate = Boolean(profile?.permissions.includes('inventory.opname.create'));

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
            {t('create')}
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
        <section className="card adjustment-editor" aria-labelledby="opname-create-heading">
          <h2 id="opname-create-heading">{t('create')}</h2>
          <OpnameCreateForm
            pending={createMutation.isPending}
            onCancel={() => setCreating(false)}
            onSubmit={(body) => createMutation.mutate(body)}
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
                onChange={(event) => setDraftStatus(event.target.value as StockOpnameStatus | '')}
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

      <section className="adjustment-results" aria-live="polite" aria-busy={opnames.isLoading}>
        {opnames.isLoading ? (
          <div className="loading" role="status">
            {t('loading')}
          </div>
        ) : null}
        {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
        {opnames.isError && !forbidden ? (
          <Notice kind="error">
            {t('unavailable')}{' '}
            <button className="secondary inline-action" onClick={() => void opnames.refetch()}>
              {t('retry')}
            </button>
          </Notice>
        ) : null}
        {opnames.isSuccess && opnames.data?.items.length === 0 ? (
          <Notice>{hasFilters ? t('filteredEmpty') : t('empty')}</Notice>
        ) : null}
        {opnames.isSuccess && opnames.data?.items.length ? (
          <ul className="row-list" aria-label={t('title')}>
            {opnames.data.items.map((item) => (
              <li key={item.id}>
                <div className="row-title">
                  <h2>
                    <DocumentNumber value={item.document_no} />
                  </h2>
                  <StatusBadge status={item.effective_workflow_label}>
                    {statusText(item.effective_workflow_label)}
                  </StatusBadge>
                </div>
                {item.freeze_movement ? <StatusBadge tone="move">{t('frozen')}</StatusBadge> : null}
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
                  href={`/inventory/opname/${item.id}` as Route}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {opnames.isSuccess && opnames.data?.items.length ? (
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
            disabled={!opnames.data.nextCursor}
            onClick={() => {
              if (!opnames.data?.nextCursor) return;
              setHistory((current) => [...current, cursor ?? '']);
              setCursor(opnames.data.nextCursor);
            }}
          />
        </nav>
      ) : null}
    </PageShell>
  );
}

export default function StockOpnameListPage() {
  return (
    <Protected permission="inventory.opname.read">
      <AppHeader />
      <StockOpnameListContent />
    </Protected>
  );
}
