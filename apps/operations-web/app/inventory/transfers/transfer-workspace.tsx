'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import type { Route } from 'next';
import Link from 'next/link';
import { useState } from 'react';
import { apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import type { StockTransfer, TransferDiscrepancy } from '../inventory-api';
import { useInventoryErrorMessage } from '../inventory-errors';
import { useTransferText } from './transfer-i18n';
import { isZeroQuantity } from './transfer-state';
import styles from './transfer-workspace.module.css';
import { IconButton } from '../../components/tidy';

export type TransferWorkspace = 'detail' | 'dispatch' | 'receive' | 'discrepancy' | 'complete';

export function TransferMetrics({ items }: { items: { label: string; value: string | number }[] }) {
  return (
    <dl className={styles.metrics}>
      {items.map((item) => (
        <div className={styles.metric} key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function TransferNavigation({
  transferId,
  workspace,
}: {
  transferId: string;
  workspace: TransferWorkspace;
}) {
  const t = useTransferText();
  const queryClient = useQueryClient();
  const { profile } = useSession();
  const companyId = profile?.session.context.company_id;
  // These are read workspaces. Commands inside each workspace remain permission/state gated.
  const links = [
    ['detail', '', 'workspaceDetail'],
    ['dispatch', '/dispatch', 'workspaceDispatch'],
    ['receive', '/receive', 'workspaceReceive'],
    ['discrepancy', '/discrepancy', 'workspaceDiscrepancy'],
    ['complete', '/complete', 'workspaceComplete'],
  ] as const;
  return (
    <nav className={styles.tabs} aria-label={t('workspaceNavigation')}>
      {links.map(([key, suffix, label]) => (
        <Link
          key={key}
          href={`/inventory/transfers/${transferId}${suffix}` as Route}
          aria-current={workspace === key ? 'page' : undefined}
          onClick={() => {
            // Cached route trees may remain mounted. Read fresh server state on workspace entry.
            for (const prefix of [
              'stock-transfer',
              'stock-transfer-discrepancies',
              'stock-transfer-reconciliation',
              'transfer-audit',
            ]) {
              void queryClient.invalidateQueries({
                queryKey: [prefix, companyId, transferId],
                refetchType: 'all',
              });
            }
          }}
        >
          {t(label)}
        </Link>
      ))}
    </nav>
  );
}

export function TransferWorkflowRail({ transfer }: { transfer: StockTransfer }) {
  const t = useTransferText();
  const stage =
    transfer.status === 'COMPLETED'
      ? 4
      : ['PARTIAL_RECEIVED', 'RECEIVED'].includes(transfer.status)
        ? 3
        : ['SHIPPED', 'IN_TRANSIT'].includes(transfer.status)
          ? 2
          : ['APPROVED', 'PICKING'].includes(transfer.status)
            ? 1
            : 0;
  const terminalCancelled = transfer.status === 'CANCELLED';
  return (
    <ol className={styles.rail} aria-label={t('workflowStages')}>
      {(
        ['stageRequest', 'stageApproval', 'stageDispatch', 'stageReceipt', 'stageComplete'] as const
      ).map((label, index) => (
        <li key={label} aria-current={!terminalCancelled && stage === index ? 'step' : undefined}>
          <span aria-hidden="true">0{index + 1}</span>
          {t(label)}
        </li>
      ))}
    </ol>
  );
}

export function TransferCompletionChecks({
  transfer,
  discrepancies,
  ready,
}: {
  transfer: StockTransfer;
  discrepancies: TransferDiscrepancy[];
  ready: boolean;
}) {
  const t = useTransferText();
  const checks = [
    ['checkReceived', ['RECEIVED', 'COMPLETED'].includes(transfer.status)],
    [
      'checkDispatched',
      transfer.lines.every((line) => isZeroQuantity(line.remaining_to_ship_qty_base)),
    ],
    [
      'checkTransit',
      transfer.lines.every((line) => isZeroQuantity(line.remaining_in_transit_qty_base)),
    ],
    [
      'checkDiscrepancies',
      ready ? discrepancies.every((item) => item.status === 'RESOLVED') : null,
    ],
  ] as const;
  return (
    <section className={styles.panel} aria-labelledby="transfer-checks-heading">
      <h2 id="transfer-checks-heading">{t('completionChecks')}</h2>
      <ul className={styles.checklist}>
        {checks.map(([label, valid]) => (
          <li key={label}>
            <span>{t(label)}</span>
            <strong data-result={valid === null ? 'unknown' : valid ? 'ready' : 'waiting'}>
              {t(valid === null ? 'checkUnknown' : valid ? 'checkReady' : 'checkWaiting')}
            </strong>
          </li>
        ))}
      </ul>
      <p className="tip-text">{t('completionAuthority')}</p>
    </section>
  );
}

interface TransferAuditRow {
  id: string;
  occurred_at: string;
  action: string;
  actor_type: string;
  actor_user_id: string | null;
  request_id: string | null;
}

export function TransferAuditTimeline({ transferId }: { transferId: string }) {
  const { accessToken, profile } = useSession();
  const { formatDateTime } = useLocale();
  const t = useTransferText();
  const errorMessage = useInventoryErrorMessage();
  const companyId = profile?.session.context.company_id;
  const allowed = Boolean(profile?.permissions.includes('audit.read'));
  const [cursor, setCursor] = useState<string>();
  const [history, setHistory] = useState<string[]>([]);
  const audit = useQuery({
    queryKey: ['transfer-audit', companyId, transferId, cursor],
    enabled: Boolean(accessToken && companyId && allowed),
    queryFn: () => {
      const query = new URLSearchParams({
        entity_type: 'stock_transfer',
        entity_id: transferId,
        limit: '20',
      });
      if (cursor) query.set('cursor', cursor);
      return apiRequest<TransferAuditRow[]>(`/api/v1/audit-logs?${query}`, {
        accessToken: accessToken!,
        companyId: companyId!,
      });
    },
  });
  return (
    <section className="card" aria-labelledby="transfer-audit-heading">
      <h2 id="transfer-audit-heading">{t('auditTimeline')}</h2>
      <p className={styles.caption}>{t('auditScope')}</p>
      {!allowed ? <Notice>{t('auditPermission')}</Notice> : null}
      {allowed && audit.isLoading ? (
        <p role="status" className="loading-text">
          {t('loading')}
        </p>
      ) : null}
      {allowed && audit.isError ? (
        <Notice kind="error">
          {errorMessage(audit.error, t('unavailable'))}{' '}
          <button type="button" className="secondary" onClick={() => void audit.refetch()}>
            {t('retry')}
          </button>
        </Notice>
      ) : null}
      {allowed && audit.isSuccess ? (
        <>
          {audit.data.data.length === 0 ? <Notice>{t('auditEmpty')}</Notice> : null}
          <ol className={styles.timeline}>
            {audit.data.data.map((entry) => (
              <li key={entry.id}>
                <time dateTime={entry.occurred_at}>
                  {formatDateTime(entry.occurred_at, 'medium')}
                </time>
                <p className="mono">
                  <strong>{entry.action}</strong>
                </p>
                <p className="mono">
                  {t('actor')}: {entry.actor_user_id ?? entry.actor_type}
                </p>
                <p className="mono">
                  {t('requestIdentity')}: {entry.request_id ?? t('none')}
                </p>
              </li>
            ))}
          </ol>
          <nav className="page-actions" aria-label={t('auditPagination')}>
            <IconButton
              icon="back"
              label={t('previousPage')}
              disabled={history.length === 0}
              onClick={() => {
                setCursor(history.at(-1) || undefined);
                setHistory((current) => current.slice(0, -1));
              }}
            />
            <IconButton
              icon="next"
              label={t('nextPage')}
              disabled={!audit.data.meta.next_cursor}
              onClick={() => {
                setHistory((current) => [...current, cursor ?? '']);
                setCursor(audit.data.meta.next_cursor ?? undefined);
              }}
            />
          </nav>
        </>
      ) : null}
    </section>
  );
}
