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
import { Named, useStockNames } from '../stock-lookup';
import { useStockStatus } from '../stock-lookup-i18n';
import {
  createStockTransfer,
  InventoryApiError,
  listStockTransfers,
  type InventoryContext,
  type StockTransferCreateRequest,
  type StockTransferStatus,
} from '../inventory-api';
import { TransferDraftForm } from './transfer-forms';
import { useTransferText } from './transfer-i18n';
import { reservationState } from './transfer-state';
import { TransferMetrics } from './transfer-workspace';
import styles from './transfer-workspace.module.css';

const statuses: StockTransferStatus[] = [
  'DRAFT',
  'REQUESTED',
  'APPROVED',
  'PICKING',
  'SHIPPED',
  'IN_TRANSIT',
  'PARTIAL_RECEIVED',
  'RECEIVED',
  'COMPLETED',
  'CANCELLED',
];

function reservationKey(status: StockTransferStatus) {
  const state = reservationState(status);
  return state === 'none'
    ? 'reservationNone'
    : state === 'active'
      ? 'reservationActive'
      : state === 'partial'
        ? 'reservationPartial'
        : state === 'consumed'
          ? 'reservationConsumed'
          : 'reservationInactive';
}

export function StockTransferListContent() {
  const { accessToken, profile } = useSession();
  const router = useRouter();
  const t = useTransferText();
  const statusText = useStockStatus();
  const names = useStockNames({});
  const errorMessage = useInventoryErrorMessage();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [draftStatus, setDraftStatus] = useState<StockTransferStatus | ''>('');
  const [status, setStatus] = useState<StockTransferStatus | ''>('');
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const feedbackRef = useRef<HTMLDivElement>(null);

  const transfers = useQuery({
    queryKey: ['stock-transfers', companyId, status, cursor],
    enabled: Boolean(context),
    queryFn: () =>
      listStockTransfers(context!, {
        ...(status ? { status } : {}),
        ...(cursor ? { cursor } : {}),
      }),
  });
  const createMutation = useMutation({
    mutationFn: (body: StockTransferCreateRequest) => createStockTransfer(context!, body),
    onSuccess: (created) => router.push(`/inventory/transfers/${created.id}` as Route),
    onError: () => feedbackRef.current?.focus(),
  });

  const error = transfers.error instanceof InventoryApiError ? transfers.error : null;
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';
  const canCreate = Boolean(profile?.permissions.includes('transfer.create'));

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus(draftStatus);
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

      <div className={styles.workspace}>
        <TransferMetrics
          items={[
            {
              label: t('pageDocuments'),
              value: transfers.isSuccess ? transfers.data.items.length : t('none'),
            },
            {
              label: t('pagePending'),
              value: transfers.isSuccess
                ? transfers.data.items.filter((item) => item.approval_status === 'PENDING').length
                : t('none'),
            },
            {
              label: t('pageTransit'),
              value: transfers.isSuccess
                ? transfers.data.items.filter((item) =>
                    ['IN_TRANSIT', 'PARTIAL_RECEIVED'].includes(item.status),
                  ).length
                : t('none'),
            },
            {
              label: t('pageCompleted'),
              value: transfers.isSuccess
                ? transfers.data.items.filter((item) => item.status === 'COMPLETED').length
                : t('none'),
            },
          ]}
        />
        <p className={styles.caption}>{t('pageMetrics')}</p>
        <div className={creating ? styles.split : styles.column}>
          <div className={styles.column}>
            <section className="card inventory-filters" aria-labelledby="transfer-filter-heading">
              <h2 id="transfer-filter-heading">{t('filters')}</h2>
              <form onSubmit={applyFilters}>
                <label className="field">
                  {t('status')}
                  <select
                    value={draftStatus}
                    onChange={(event) =>
                      setDraftStatus(event.target.value as StockTransferStatus | '')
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
                <div className="page-actions">
                  <button type="submit">{t('applyFilters')}</button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setDraftStatus('');
                      setStatus('');
                      setCursor(undefined);
                      setHistory([]);
                    }}
                  >
                    {t('clearFilters')}
                  </button>
                </div>
              </form>
            </section>

            <section
              className="adjustment-results"
              aria-live="polite"
              aria-busy={transfers.isLoading}
            >
              {transfers.isLoading ? (
                <div className="loading" role="status">
                  {t('loading')}
                </div>
              ) : null}
              {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
              {transfers.isError && !forbidden ? (
                <Notice kind="error">
                  {t('unavailable')}{' '}
                  <button
                    className="secondary inline-action"
                    onClick={() => void transfers.refetch()}
                  >
                    {t('retry')}
                  </button>
                </Notice>
              ) : null}
              {transfers.isSuccess && transfers.data?.items.length === 0 ? (
                <Notice>{status ? t('filteredEmpty') : t('empty')}</Notice>
              ) : null}
              {transfers.isSuccess && transfers.data?.items.length ? (
                <ul className={styles.list} aria-label={t('title')}>
                  {transfers.data.items.map((item) => (
                    <li key={item.id}>
                      <div className="adjustment-list-heading">
                        <h2>{item.document_no}</h2>
                        <StatusBadge>{statusText(item.effective_workflow_status)}</StatusBadge>
                      </div>
                      <dl className="adjustment-metadata">
                        <div>
                          <dt>{t('sourceWarehouse')}</dt>
                          <dd>
                            <Named
                              name={names.warehouse(item.source_warehouse_id)}
                              id={item.source_warehouse_id}
                            />
                          </dd>
                        </div>
                        <div>
                          <dt>{t('destinationWarehouse')}</dt>
                          <dd>
                            <Named
                              name={names.warehouse(item.destination_warehouse_id)}
                              id={item.destination_warehouse_id}
                            />
                          </dd>
                        </div>
                        <div>
                          <dt>{t('approvalStatus')}</dt>
                          <dd>
                            {item.approval_status ? statusText(item.approval_status) : t('none')}
                          </dd>
                        </div>
                        <div>
                          <dt>{t('lines')}</dt>
                          <dd>{item.lines.length}</dd>
                        </div>
                        <div>
                          <dt>{t('reservation')}</dt>
                          <dd>{t(reservationKey(item.status))}</dd>
                        </div>
                      </dl>
                      <Link
                        className="button-link secondary"
                        href={`/inventory/transfers/${item.id}` as Route}
                      >
                        {t('viewDetail')}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            {transfers.isSuccess && transfers.data?.items.length ? (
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
                  disabled={!transfers.data.nextCursor}
                  onClick={() => {
                    if (!transfers.data?.nextCursor) return;
                    setHistory((current) => [...current, cursor ?? '']);
                    setCursor(transfers.data.nextCursor);
                  }}
                >
                  {t('nextPage')}
                </button>
              </nav>
            ) : null}
          </div>
          {creating && canCreate ? (
            <section className="card adjustment-editor" aria-labelledby="transfer-create-heading">
              <h2 id="transfer-create-heading">{t('createDraft')}</h2>
              <Notice>{t('draftGuide')}</Notice>
              <p className={styles.caption}>{t('canonicalIds')}</p>
              <TransferDraftForm
                pending={createMutation.isPending}
                onCancel={() => setCreating(false)}
                onSubmit={(body) => createMutation.mutate(body)}
              />
            </section>
          ) : null}
        </div>
      </div>
    </PageShell>
  );
}

export default function StockTransferListPage() {
  return (
    <Protected permission="transfer.read">
      <AppHeader />
      <StockTransferListContent />
    </Protected>
  );
}
