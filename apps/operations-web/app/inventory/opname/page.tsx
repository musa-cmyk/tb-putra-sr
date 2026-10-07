'use client';

import { useInventoryErrorMessage } from '../inventory-errors';

import { useMutation, useQuery } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { useSession } from '../../providers';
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
    setWarehouseId(draftWarehouse.trim());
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

      <section className="card inventory-filters" aria-labelledby="opname-filter-heading">
        <h2 id="opname-filter-heading">{t('filters')}</h2>
        <form onSubmit={applyFilters}>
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
                    {item}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {t('warehouseId')}
              <input
                value={draftWarehouse}
                onChange={(event) => setDraftWarehouse(event.target.value)}
              />
            </label>
          </div>
          <div className="page-actions">
            <button type="submit">{t('applyFilters')}</button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDraftStatus('');
                setDraftWarehouse('');
                setStatus('');
                setWarehouseId('');
                setCursor(undefined);
                setHistory([]);
              }}
            >
              {t('clearFilters')}
            </button>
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
          <ul className="adjustment-list" aria-label={t('title')}>
            {opnames.data.items.map((item) => (
              <li className="card adjustment-list-item" key={item.id}>
                <div className="adjustment-list-heading">
                  <div>
                    <p className="eyebrow">{item.count_mode}</p>
                    <h2>{item.document_no}</h2>
                  </div>
                  <StatusBadge>{item.effective_workflow_label}</StatusBadge>
                </div>
                <p className={`opname-freeze ${item.freeze_movement ? 'is-frozen' : ''}`}>
                  {item.freeze_movement ? t('frozen') : t('notFrozen')}
                </p>
                <dl className="adjustment-metadata">
                  <div>
                    <dt>{t('warehouse')}</dt>
                    <dd className="mono">{item.warehouse_id}</dd>
                  </div>
                  <div>
                    <dt>{t('status')}</dt>
                    <dd>{item.status}</dd>
                  </div>
                  <div>
                    <dt>{t('approvalStatus')}</dt>
                    <dd>{item.approval_status ?? t('none')}</dd>
                  </div>
                  <div>
                    <dt>{t('lines')}</dt>
                    <dd>{item.lines.length}</dd>
                  </div>
                  <div>
                    <dt>{t('postingReference')}</dt>
                    <dd className="mono">{item.inventory_posting_id ?? t('none')}</dd>
                  </div>
                </dl>
                <Link
                  className="button-link secondary"
                  href={`/inventory/opname/${item.id}` as Route}
                >
                  {t('viewDetail')}
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {opnames.isSuccess && opnames.data?.items.length ? (
        <nav className="inventory-pagination" aria-label={t('pagination')}>
          <button
            type="button"
            className="secondary"
            disabled={history.length === 0}
            onClick={() => {
              const previous = history.at(-1);
              setHistory((current) => current.slice(0, -1));
              setCursor(previous || undefined);
            }}
          >
            {t('previousPage')}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={!opnames.data.nextCursor}
            onClick={() => {
              if (!opnames.data?.nextCursor) return;
              setHistory((current) => [...current, cursor ?? '']);
              setCursor(opnames.data.nextCursor);
            }}
          >
            {t('nextPage')}
          </button>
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
