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
import styles from './transfer-workspace.module.css';
import { DocumentNumber, IconButton, IconLink } from '../../components/tidy';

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
        <div className={styles.column}>
          {creating && canCreate ? (
            <section className="card adjustment-editor" aria-labelledby="transfer-create-heading">
              <h2 id="transfer-create-heading">{t('createDraft')}</h2>
              <p className="tip-text">{t('draftGuide')}</p>
              <TransferDraftForm
                pending={createMutation.isPending}
                onCancel={() => setCreating(false)}
                onSubmit={(body) => createMutation.mutate(body)}
              />
            </section>
          ) : null}
          <div className={styles.column}>
            <section className="card inventory-filters" aria-label={t('filters')}>
              <form className="filter-form" onSubmit={applyFilters}>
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
                <div className="filter-actions">
                  <IconButton
                    icon="search"
                    tone="primary"
                    label={t('applyFilters')}
                    type="submit"
                  />
                  <IconButton
                    icon="close"
                    label={t('clearFilters')}
                    onClick={() => {
                      setDraftStatus('');
                      setStatus('');
                      setCursor(undefined);
                      setHistory([]);
                    }}
                  />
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
                <ul className="row-list" aria-label={t('title')}>
                  {transfers.data.items.map((item) => (
                    <li key={item.id}>
                      <div className="row-title">
                        <h2>
                          <DocumentNumber value={item.document_no} />
                        </h2>
                        <StatusBadge status={item.effective_workflow_status}>
                          {statusText(item.effective_workflow_status)}
                        </StatusBadge>
                      </div>
                      <dl>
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
                          <dt>{t('lines')}</dt>
                          <dd>{item.lines.length}</dd>
                        </div>
                      </dl>
                      <IconLink
                        icon="open"
                        label={t('viewDetail')}
                        href={`/inventory/transfers/${item.id}` as Route}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>

            {transfers.isSuccess && transfers.data?.items.length ? (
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
                  disabled={!transfers.data.nextCursor}
                  onClick={() => {
                    if (!transfers.data?.nextCursor) return;
                    setHistory((current) => [...current, cursor ?? '']);
                    setCursor(transfers.data.nextCursor);
                  }}
                />
              </nav>
            ) : null}
          </div>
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
