'use client';

import { useInventoryErrorMessage } from '../../inventory-errors';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import type { Route } from 'next';
import { useParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import {
  cancelStockTransfer,
  completeStockTransfer,
  createStockTransferDiscrepancy,
  dispatchStockTransfer,
  getStockTransfer,
  getTransferReconciliation,
  InventoryApiError,
  listStockTransferDiscrepancies,
  receiveStockTransfer,
  requestStockTransfer,
  requestTransferDiscrepancyResolution,
  updateStockTransfer,
  type InventoryContext,
  type StockTransfer,
  type StockTransferDispatchRequest,
  type StockTransferReceiptRequest,
  type TransferDiscrepancy,
  type TransferDiscrepancyCreateRequest,
  type ResolutionCode,
} from '../../inventory-api';
import {
  TransferDiscrepancyForm,
  TransferDispatchForm,
  TransferDraftForm,
  TransferReceiptForm,
  type TransferDraft,
} from '../transfer-forms';
import { useTransferText } from '../transfer-i18n';
import {
  TransferAuditTimeline,
  TransferCompletionChecks,
  TransferMetrics,
  TransferNavigation,
  TransferWorkflowRail,
  type TransferWorkspace,
} from '../transfer-workspace';
import styles from '../transfer-workspace.module.css';
import {
  hasPhysicalDispatch,
  hasUnresolvedDiscrepancy,
  isZeroQuantity,
  reservationState,
} from '../transfer-state';

type Editor = 'draft' | 'dispatch' | 'receipt' | 'discrepancy' | null;
type Command =
  | { kind: 'update'; body: TransferDraft }
  | { kind: 'request' }
  | { kind: 'cancel' }
  | { kind: 'complete' }
  | { kind: 'resolution'; discrepancy: TransferDiscrepancy; resolutionCode: ResolutionCode }
  | { kind: 'dispatch'; body: Omit<StockTransferDispatchRequest, 'expected_version'> }
  | { kind: 'receipt'; body: Omit<StockTransferReceiptRequest, 'expected_version'> }
  | {
      kind: 'discrepancy';
      body: Omit<TransferDiscrepancyCreateRequest, 'expected_version'>;
    };

function reservationKey(transfer: StockTransfer) {
  const state = reservationState(transfer.status);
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

function WorkflowNotice({ transfer }: { transfer: StockTransfer }) {
  const t = useTransferText();
  if (transfer.status === 'COMPLETED') {
    return <Notice kind="success">{t('completedImmutable')}</Notice>;
  }
  if (transfer.status === 'CANCELLED') return <Notice>{t('cancelledImmutable')}</Notice>;
  if (transfer.approval_status === 'REJECTED') return <Notice kind="error">{t('rejected')}</Notice>;
  if (transfer.effective_workflow_status === 'RETURNED') return <Notice>{t('returned')}</Notice>;
  if (transfer.approval_status === 'CANCELLED' || transfer.approval_status === 'EXPIRED') {
    return <Notice>{t('approvalClosed')}</Notice>;
  }
  if (transfer.status === 'REQUESTED') return <Notice>{t('pending')}</Notice>;
  if (transfer.status === 'APPROVED' || transfer.status === 'PICKING') {
    return <Notice kind="success">{t('approved')}</Notice>;
  }
  if (transfer.status === 'SHIPPED') return <Notice>{t('shipped')}</Notice>;
  if (transfer.status === 'IN_TRANSIT') return <Notice>{t('inTransit')}</Notice>;
  if (transfer.status === 'PARTIAL_RECEIVED') return <Notice>{t('partialReceived')}</Notice>;
  if (transfer.status === 'RECEIVED') return <Notice kind="success">{t('receivedState')}</Notice>;
  return null;
}

function TransferLines({ transfer }: { transfer: StockTransfer }) {
  const t = useTransferText();
  const columns = [
    'skuId',
    'skuUnitId',
    'quantity',
    'sourceLocation',
    'destinationLocation',
    'requestedQuantity',
    'shippedQuantity',
    'receivedQuantity',
    'accountedQuantity',
    'remainingShip',
    'remainingTransit',
  ] as const;
  return (
    <>
      <div className="table-wrap adjustment-lines-table" tabIndex={0}>
        <table aria-label={t('lines')}>
          <thead>
            <tr>
              <th scope="col">#</th>
              {columns.map((column) => (
                <th scope="col" key={column}>
                  {t(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {transfer.lines.map((line) => (
              <tr key={line.id}>
                <td>{line.line_no}</td>
                <td className="mono">{line.sku_id}</td>
                <td className="mono">{line.sku_unit_id}</td>
                <td className="mono">{line.quantity}</td>
                <td className="mono">{line.source_stock_location_id}</td>
                <td className="mono">{line.destination_stock_location_id}</td>
                <td className="mono">{line.requested_qty_base}</td>
                <td className="mono">{line.shipped_qty_base}</td>
                <td className="mono">{line.received_qty_base}</td>
                <td className="mono">{line.accounted_qty_base}</td>
                <td className="mono">{line.remaining_to_ship_qty_base}</td>
                <td className="mono">{line.remaining_in_transit_qty_base}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="adjustment-line-cards" aria-label={t('lines')}>
        {transfer.lines.map((line) => (
          <li className="card" key={line.id}>
            <h3>
              {t('line')} {line.line_no}
            </h3>
            <dl className="adjustment-metadata">
              <div>
                <dt>{t('skuId')}</dt>
                <dd className="mono">{line.sku_id}</dd>
              </div>
              <div>
                <dt>{t('skuUnitId')}</dt>
                <dd className="mono">{line.sku_unit_id}</dd>
              </div>
              <div>
                <dt>{t('sourceLocation')}</dt>
                <dd className="mono">{line.source_stock_location_id}</dd>
              </div>
              <div>
                <dt>{t('destinationLocation')}</dt>
                <dd className="mono">{line.destination_stock_location_id}</dd>
              </div>
              <div>
                <dt>{t('requestedQuantity')}</dt>
                <dd className="mono">{line.requested_qty_base}</dd>
              </div>
              <div>
                <dt>{t('shippedQuantity')}</dt>
                <dd className="mono">{line.shipped_qty_base}</dd>
              </div>
              <div>
                <dt>{t('receivedQuantity')}</dt>
                <dd className="mono">{line.received_qty_base}</dd>
              </div>
              <div>
                <dt>{t('accountedQuantity')}</dt>
                <dd className="mono">{line.accounted_qty_base}</dd>
              </div>
              <div>
                <dt>{t('remainingShip')}</dt>
                <dd className="mono">{line.remaining_to_ship_qty_base}</dd>
              </div>
              <div>
                <dt>{t('remainingTransit')}</dt>
                <dd className="mono">{line.remaining_in_transit_qty_base}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function DiscrepancyList({
  items,
  canRequest,
  pending,
  onRequest,
}: {
  items: TransferDiscrepancy[];
  canRequest: boolean;
  pending: boolean;
  onRequest: (item: TransferDiscrepancy, resolutionCode: ResolutionCode) => void;
}) {
  const t = useTransferText();
  if (items.length === 0) return <Notice>{t('noDiscrepancy')}</Notice>;
  return (
    <ul className="adjustment-list" aria-label={t('discrepancies')}>
      {items.map((item) => (
        <li className="card" key={item.id}>
          <div className="adjustment-list-heading">
            <h3>{item.category}</h3>
            <StatusBadge>{item.status}</StatusBadge>
          </div>
          <dl className="adjustment-metadata">
            <div>
              <dt>{t('line')}</dt>
              <dd className="mono">{item.stock_transfer_item_id}</dd>
            </div>
            <div>
              <dt>{t('discrepancyQuantity')}</dt>
              <dd className="mono">{item.quantity_base}</dd>
            </div>
            <div>
              <dt>{t('discrepancyReason')}</dt>
              <dd className="mono">{item.reason_code_id}</dd>
            </div>
            <div>
              <dt>{t('discrepancyNotes')}</dt>
              <dd>{item.notes ?? t('none')}</dd>
            </div>
          </dl>
          {item.approval_request_id ? (
            <Link className="button-link secondary" href={`/approvals/${item.approval_request_id}`}>
              {t('discrepancyApproval')}
            </Link>
          ) : null}
          {canRequest && item.status === 'OPEN' && !item.approval_request_id ? (
            <DiscrepancyResolutionForm item={item} pending={pending} onRequest={onRequest} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function DiscrepancyResolutionForm({
  item,
  pending,
  onRequest,
}: {
  item: TransferDiscrepancy;
  pending: boolean;
  onRequest: (item: TransferDiscrepancy, resolutionCode: ResolutionCode) => void;
}) {
  const t = useTransferText();
  const [code, setCode] = useState<ResolutionCode | ''>('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (code) onRequest(item, code);
      }}
    >
      <Notice>{t('resolutionApprovalRequired')}</Notice>
      <label className="field">
        {t('resolutionCode')}
        <select
          required
          value={code}
          disabled={pending}
          onChange={(event) => setCode(event.target.value as ResolutionCode | '')}
        >
          <option value="">{t('chooseResolution')}</option>
          {(['CONFIRM_SHORTAGE', 'ACCEPT_TO_QUARANTINE', 'RECORD_DISPOSITION'] as const).map(
            (value) => (
              <option key={value}>{value}</option>
            ),
          )}
        </select>
      </label>
      <button type="submit" disabled={pending || !code}>
        {t('requestResolution')}
      </button>
    </form>
  );
}

export function StockTransferDetailContent({
  transferId,
  receiveMode = false,
  workspace: requestedWorkspace,
}: {
  transferId: string;
  receiveMode?: boolean;
  workspace?: TransferWorkspace;
}) {
  const { accessToken, profile } = useSession();
  const { formatDateTime } = useLocale();
  const t = useTransferText();
  const errorMessage = useInventoryErrorMessage();
  const queryClient = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const permissions = profile?.permissions ?? [];
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const workspace = requestedWorkspace ?? (receiveMode ? 'receive' : 'detail');
  const [editor, setEditor] = useState<Editor>(
    workspace === 'receive' ? 'receipt' : workspace === 'dispatch' ? 'dispatch' : null,
  );
  const [success, setSuccess] = useState<string>();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const detail = useQuery({
    queryKey: ['stock-transfer', companyId, transferId],
    enabled: Boolean(context && transferId),
    queryFn: () => getStockTransfer(context!, transferId),
  });
  const discrepancies = useQuery({
    queryKey: ['stock-transfer-discrepancies', companyId, transferId],
    enabled: Boolean(context && transferId),
    queryFn: () => listStockTransferDiscrepancies(context!, transferId),
  });
  const canReadPostingEvidence = permissions.includes('inventory.ledger.read');
  const reconciliation = useQuery({
    queryKey: ['stock-transfer-reconciliation', companyId, transferId],
    enabled: Boolean(context && transferId && canReadPostingEvidence),
    queryFn: () => getTransferReconciliation(context!, transferId),
  });
  const mutation = useMutation({
    mutationFn: async (command: Command) => {
      const transfer = detail.isSuccess ? detail.data : undefined;
      if (!context || !transfer) throw new Error('Stock transfer unavailable');
      if (command.kind === 'update') {
        const body = {
          reason_code_id: command.body.reason_code_id,
          ...(command.body.notes !== undefined ? { notes: command.body.notes } : {}),
          lines: command.body.lines,
        };
        return updateStockTransfer(context, transfer.id, transfer.version_no, body);
      }
      if (command.kind === 'request') {
        return requestStockTransfer(context, transfer.id, transfer.version_no);
      }
      if (command.kind === 'cancel') {
        return cancelStockTransfer(context, transfer.id, transfer.version_no);
      }
      if (command.kind === 'complete') {
        return completeStockTransfer(context, transfer.id, transfer.version_no);
      }
      if (command.kind === 'dispatch') {
        return dispatchStockTransfer(context, transfer.id, transfer.version_no, command.body);
      }
      if (command.kind === 'receipt') {
        return receiveStockTransfer(context, transfer.id, transfer.version_no, command.body);
      }
      if (command.kind === 'resolution') {
        return requestTransferDiscrepancyResolution(
          context,
          transfer.id,
          command.discrepancy,
          command.resolutionCode,
        );
      }
      return createStockTransferDiscrepancy(
        context,
        transfer.id,
        transfer.version_no,
        command.body,
      );
    },
    onSuccess: async (_result, command) => {
      setEditor(null);
      setSuccess(
        command.kind === 'update'
          ? t('saved')
          : command.kind === 'request'
            ? t('requested')
            : command.kind === 'cancel'
              ? t('cancelled')
              : command.kind === 'dispatch'
                ? t('dispatched')
                : command.kind === 'receipt'
                  ? t('received')
                  : command.kind === 'complete'
                    ? t('completed')
                    : command.kind === 'resolution'
                      ? t('resolutionRequested')
                      : t('discrepancyCreated'),
      );
      await Promise.all([
        detail.refetch(),
        discrepancies.refetch(),
        canReadPostingEvidence ? reconciliation.refetch() : Promise.resolve(),
        queryClient.invalidateQueries({ queryKey: ['stock-transfers', companyId] }),
        queryClient.invalidateQueries({ queryKey: ['transfer-audit', companyId, transferId] }),
      ]);
      feedbackRef.current?.focus();
    },
    onError: async (error) => {
      if (
        error instanceof InventoryApiError &&
        (error.code === 'VERSION_CONFLICT' || error.code === 'STATE_CONFLICT')
      ) {
        await Promise.all([detail.refetch(), discrepancies.refetch()]);
      }
      feedbackRef.current?.focus();
    },
  });

  const error = detail.error instanceof InventoryApiError ? detail.error : null;
  const notFound = error?.code === 'RESOURCE_NOT_FOUND';
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';
  const transfer = detail.isSuccess ? detail.data : undefined;
  const returned = transfer?.effective_workflow_status === 'RETURNED';
  const canEdit = Boolean(
    permissions.includes('transfer.update') &&
    transfer &&
    (transfer.status === 'DRAFT' || (transfer.status === 'REQUESTED' && returned)),
  );
  const canRequest = Boolean(
    permissions.includes('transfer.request') &&
    transfer &&
    (transfer.status === 'DRAFT' || (transfer.status === 'REQUESTED' && returned)),
  );
  const canCancel = Boolean(
    permissions.includes('transfer.cancel') &&
    transfer &&
    ['DRAFT', 'REQUESTED', 'APPROVED', 'PICKING'].includes(transfer.status) &&
    !hasPhysicalDispatch(transfer),
  );
  const canDispatch = Boolean(
    permissions.includes('transfer.dispatch') &&
    transfer &&
    ['APPROVED', 'PICKING', 'SHIPPED'].includes(transfer.status),
  );
  const canReceive = Boolean(
    permissions.includes('transfer.receive') &&
    transfer &&
    ['IN_TRANSIT', 'PARTIAL_RECEIVED'].includes(transfer.status),
  );
  const canRaiseDiscrepancy = Boolean(
    permissions.includes('transfer.discrepancy.resolve') &&
    transfer &&
    ['IN_TRANSIT', 'PARTIAL_RECEIVED', 'RECEIVED'].includes(transfer.status),
  );
  const discrepancyDataReady = discrepancies.isSuccess;
  const unresolved = hasUnresolvedDiscrepancy(discrepancies.data ?? []);
  const canComplete = Boolean(
    permissions.includes('transfer.complete') &&
    transfer?.status === 'RECEIVED' &&
    discrepancyDataReady &&
    !unresolved &&
    transfer.lines.every(
      (line) =>
        isZeroQuantity(line.remaining_to_ship_qty_base) &&
        isZeroQuantity(line.remaining_in_transit_qty_base),
    ),
  );

  const discrepancyPanel = transfer ? (
    <section className="card" aria-labelledby="transfer-discrepancy-heading">
      <div className="adjustment-list-heading">
        <h2 id="transfer-discrepancy-heading">{t('discrepancies')}</h2>
        {canRaiseDiscrepancy && editor !== 'discrepancy' ? (
          <button type="button" onClick={() => setEditor('discrepancy')}>
            {t('raiseDiscrepancy')}
          </button>
        ) : null}
      </div>
      {discrepancies.isLoading ? (
        <div className="loading" role="status">
          {t('loading')}
        </div>
      ) : null}
      {discrepancies.isError ? <Notice kind="error">{t('unavailable')}</Notice> : null}
      {editor === 'discrepancy' && canRaiseDiscrepancy ? (
        <TransferDiscrepancyForm
          transfer={transfer}
          pending={mutation.isPending}
          onCancel={() => setEditor(null)}
          onSubmit={(body) => mutation.mutate({ kind: 'discrepancy', body })}
        />
      ) : discrepancies.isSuccess && discrepancies.data ? (
        <DiscrepancyList
          items={discrepancies.data}
          canRequest={canRaiseDiscrepancy}
          pending={mutation.isPending}
          onRequest={(discrepancy, resolutionCode) =>
            mutation.mutate({ kind: 'resolution', discrepancy, resolutionCode })
          }
        />
      ) : null}
    </section>
  ) : null;

  return (
    <PageShell
      eyebrow={t('eyebrow')}
      title={transfer?.document_no ?? t('detail')}
      actions={
        <>
          <button
            type="button"
            className="secondary"
            disabled={detail.isFetching || mutation.isPending}
            onClick={() => {
              void Promise.all([
                detail.refetch(),
                discrepancies.refetch(),
                canReadPostingEvidence ? reconciliation.refetch() : Promise.resolve(),
                queryClient.invalidateQueries({
                  queryKey: ['transfer-audit', companyId, transferId],
                }),
              ]);
            }}
          >
            {t('refresh')}
          </button>
          <Link className="button-link secondary" href={{ pathname: '/inventory/transfers' }}>
            {t('back')}
          </Link>
        </>
      }
    >
      <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
        {success ? <Notice kind="success">{success}</Notice> : null}
        {mutation.error ? (
          <Notice kind="error">{errorMessage(mutation.error, t('unavailable'))}</Notice>
        ) : null}
      </div>
      {detail.isLoading ? (
        <div className="loading" role="status">
          {t('loading')}
        </div>
      ) : null}
      {notFound ? <Notice kind="error">{t('notFound')}</Notice> : null}
      {forbidden ? <Notice kind="error">{t('forbidden')}</Notice> : null}
      {detail.isError && !notFound && !forbidden ? (
        <Notice kind="error">
          {errorMessage(detail.error, t('unavailable'))}{' '}
          <button className="secondary inline-action" onClick={() => void detail.refetch()}>
            {t('retry')}
          </button>
        </Notice>
      ) : null}

      {transfer ? (
        <div className={styles.workspace}>
          <TransferNavigation transferId={transfer.id} workspace={workspace} />
          <TransferMetrics
            items={[
              { label: t('serverState'), value: transfer.effective_workflow_status },
              { label: t('approvalStatus'), value: transfer.approval_status ?? t('none') },
              { label: t('lines'), value: transfer.lines.length },
              { label: t('version'), value: 'v' + transfer.version_no },
            ]}
          />
          <TransferWorkflowRail transfer={transfer} />
          <section className={styles.panel} aria-labelledby="transfer-workspace-heading">
            <h2 id="transfer-workspace-heading">
              {t(
                workspace === 'dispatch'
                  ? 'workspaceDispatch'
                  : workspace === 'receive'
                    ? 'workspaceReceive'
                    : workspace === 'discrepancy'
                      ? 'workspaceDiscrepancy'
                      : workspace === 'complete'
                        ? 'workspaceComplete'
                        : 'workspaceDetail',
              )}
            </h2>
            <p className={styles.caption}>
              {t(
                workspace === 'dispatch'
                  ? 'dispatchGuide'
                  : workspace === 'receive'
                    ? 'receiptGuide'
                    : workspace === 'discrepancy'
                      ? 'discrepancyGuide'
                      : workspace === 'complete'
                        ? 'completeGuide'
                        : 'quantitySemantics',
              )}
            </p>
          </section>
          <WorkflowNotice transfer={transfer} />
          {workspace === 'discrepancy' ? discrepancyPanel : null}
          {hasPhysicalDispatch(transfer) &&
          ['APPROVED', 'PICKING', 'REQUESTED', 'DRAFT'].includes(transfer.status) ? (
            <Notice kind="error">{t('cancellationBlocked')}</Notice>
          ) : null}
          {workspace === 'dispatch' && !canDispatch ? (
            <Notice>{t('dispatchUnavailable')}</Notice>
          ) : null}
          {workspace === 'discrepancy' && !canRaiseDiscrepancy ? (
            <Notice>{t('discrepancyUnavailable')}</Notice>
          ) : null}
          {editor === 'dispatch' && canDispatch ? (
            <section className="card adjustment-editor" aria-labelledby="transfer-dispatch-heading">
              <h2 id="transfer-dispatch-heading">{t('dispatch')}</h2>
              <div className={styles.split}>
                <TransferDispatchForm
                  transfer={transfer}
                  pending={mutation.isPending}
                  onCancel={() => setEditor(null)}
                  onSubmit={(body) => mutation.mutate({ kind: 'dispatch', body })}
                />
                <aside className={styles.panel}>
                  <h3>{t('serverState')}</h3>
                  <p>
                    {transfer.effective_workflow_status} / v{transfer.version_no}
                  </p>
                  <p className={styles.caption}>{t('dispatchGuide')}</p>
                </aside>
              </div>
            </section>
          ) : null}
          {workspace === 'receive' && !canReceive ? (
            <Notice>{t('receiveUnavailable')}</Notice>
          ) : null}
          {editor === 'receipt' && canReceive ? (
            <section className="card adjustment-editor" aria-labelledby="transfer-receipt-heading">
              <h2 id="transfer-receipt-heading">{t('receive')}</h2>
              <div className={styles.split}>
                <TransferReceiptForm
                  transfer={transfer}
                  pending={mutation.isPending}
                  onCancel={() => setEditor(null)}
                  onSubmit={(body) => mutation.mutate({ kind: 'receipt', body })}
                />
                <aside className={styles.panel}>
                  <h3>{t('serverState')}</h3>
                  <p>
                    {transfer.effective_workflow_status} / v{transfer.version_no}
                  </p>
                  <p className={styles.caption}>{t('receiptGuide')}</p>
                </aside>
              </div>
            </section>
          ) : null}

          <div className={styles.split}>
            <div className={styles.column}>
              <section className="card" aria-labelledby="transfer-overview-heading">
                <div className="adjustment-list-heading">
                  <div>
                    <p className="eyebrow">{transfer.status}</p>
                    <h2 id="transfer-overview-heading">{t('document')}</h2>
                  </div>
                  <StatusBadge>{transfer.effective_workflow_status}</StatusBadge>
                </div>
                <dl className="adjustment-metadata">
                  <div>
                    <dt>{t('sourceWarehouse')}</dt>
                    <dd className="mono">{transfer.source_warehouse_id}</dd>
                  </div>
                  <div>
                    <dt>{t('destinationWarehouse')}</dt>
                    <dd className="mono">{transfer.destination_warehouse_id}</dd>
                  </div>
                  <div>
                    <dt>{t('status')}</dt>
                    <dd>{transfer.status}</dd>
                  </div>
                  <div>
                    <dt>{t('effectiveStatus')}</dt>
                    <dd>{transfer.effective_workflow_status}</dd>
                  </div>
                  <div>
                    <dt>{t('approvalStatus')}</dt>
                    <dd>{transfer.approval_status ?? t('none')}</dd>
                  </div>
                  <div>
                    <dt>{t('reservation')}</dt>
                    <dd>{t(reservationKey(transfer))}</dd>
                  </div>
                  <div>
                    <dt>{t('reasonCode')}</dt>
                    <dd className="mono">{transfer.reason_code_id}</dd>
                  </div>
                  <div>
                    <dt>{t('version')}</dt>
                    <dd>v{transfer.version_no}</dd>
                  </div>
                  <div>
                    <dt>{t('createdAt')}</dt>
                    <dd>{formatDateTime(transfer.created_at, 'medium')}</dd>
                  </div>
                  <div>
                    <dt>{t('updatedAt')}</dt>
                    <dd>{formatDateTime(transfer.updated_at, 'medium')}</dd>
                  </div>
                  <div>
                    <dt>{t('notes')}</dt>
                    <dd>{transfer.notes ?? t('none')}</dd>
                  </div>
                </dl>
                {transfer.approval_request_id ? (
                  <Link
                    className="button-link secondary"
                    href={`/approvals/${transfer.approval_request_id}`}
                  >
                    {t('approvalRequest')}
                  </Link>
                ) : null}
              </section>

              {editor === 'draft' && canEdit ? (
                <section className="card adjustment-editor" aria-labelledby="transfer-edit-heading">
                  <h2 id="transfer-edit-heading">{t('editDraft')}</h2>
                  <TransferDraftForm
                    key={transfer.version_no}
                    transfer={transfer}
                    pending={mutation.isPending}
                    onCancel={() => setEditor(null)}
                    onSubmit={(body) => mutation.mutate({ kind: 'update', body })}
                  />
                </section>
              ) : (
                <section className="card" aria-labelledby="transfer-lines-heading">
                  <h2 id="transfer-lines-heading">{t('lines')}</h2>
                  <TransferLines transfer={transfer} />
                </section>
              )}
            </div>
            <div className={styles.column}>
              <TransferCompletionChecks
                transfer={transfer}
                discrepancies={discrepancies.data ?? []}
                ready={discrepancies.isSuccess}
              />
              <section className="card" aria-labelledby="transfer-evidence-heading">
                <h2 id="transfer-evidence-heading">{t('dispatchReceiptEvidence')}</h2>
                {!canReadPostingEvidence ? <Notice>{t('evidencePermission')}</Notice> : null}
                {canReadPostingEvidence && reconciliation.isLoading ? (
                  <div className="loading" role="status">
                    {t('loading')}
                  </div>
                ) : null}
                {canReadPostingEvidence && reconciliation.isSuccess && !reconciliation.data ? (
                  <Notice>{t('evidenceEmpty')}</Notice>
                ) : null}
                {canReadPostingEvidence && reconciliation.isError ? (
                  <Notice kind="error">
                    {errorMessage(reconciliation.error, t('unavailable'))}
                    <button onClick={() => void reconciliation.refetch()}>{t('retry')}</button>
                  </Notice>
                ) : null}
                {canReadPostingEvidence && reconciliation.isSuccess && reconciliation.data ? (
                  <dl className="adjustment-metadata">
                    <div>
                      <dt>{t('postingReferences')}</dt>
                      <dd className="mono">
                        {reconciliation.data.posting_ids.join(', ') || t('none')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('postingCount')}</dt>
                      <dd>{reconciliation.data.posting_count}</dd>
                    </div>
                    <div>
                      <dt>{t('ledgerCount')}</dt>
                      <dd>{reconciliation.data.ledger_count}</dd>
                    </div>
                    <div>
                      <dt>{t('reconciliationStatus')}</dt>
                      <dd>{reconciliation.data.reconciliation_status}</dd>
                    </div>
                  </dl>
                ) : null}
              </section>
            </div>
          </div>
          {workspace !== 'discrepancy' ? discrepancyPanel : null}

          {['detail', 'complete'].includes(workspace) ? (
            <TransferAuditTimeline key={transfer.id} transferId={transfer.id} />
          ) : null}
          {transfer.status === 'RECEIVED' && !canComplete ? (
            <Notice kind="error">{t('completionBlocked')}</Notice>
          ) : null}

          {(editor === null ||
            (editor === 'dispatch' && !canDispatch) ||
            (editor === 'receipt' && !canReceive)) &&
          (canEdit || canRequest || canCancel || canDispatch || canReceive || canComplete) ? (
            <section className="card" aria-label={t('status')}>
              <div className="page-actions">
                {canEdit ? (
                  <button type="button" className="secondary" onClick={() => setEditor('draft')}>
                    {t('editDraft')}
                  </button>
                ) : null}
                {canRequest ? (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (window.confirm(t('confirmRequest'))) mutation.mutate({ kind: 'request' });
                    }}
                  >
                    {t('requestApproval')}
                  </button>
                ) : null}
                {canCancel ? (
                  <button
                    type="button"
                    className="danger"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (window.confirm(t('confirmCancel'))) mutation.mutate({ kind: 'cancel' });
                    }}
                  >
                    {t('cancel')}
                  </button>
                ) : null}
                {canDispatch ? (
                  <button type="button" onClick={() => setEditor('dispatch')}>
                    {t('dispatch')}
                  </button>
                ) : null}
                {canReceive ? (
                  <>
                    <button type="button" onClick={() => setEditor('receipt')}>
                      {t('receive')}
                    </button>
                    <Link
                      className="button-link secondary"
                      href={`/inventory/transfers/${transfer.id}/receive` as Route}
                    >
                      {t('receivingWorkspace')}
                    </Link>
                  </>
                ) : null}
                {canComplete ? (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (window.confirm(t('confirmComplete'))) {
                        mutation.mutate({ kind: 'complete' });
                      }
                    }}
                  >
                    {t('complete')}
                  </button>
                ) : null}
              </div>
            </section>
          ) : null}
        </div>
      ) : null}
    </PageShell>
  );
}

export default function StockTransferDetailPage() {
  const params = useParams<{ transferId: string }>();
  return (
    <Protected permission="transfer.read">
      <AppHeader />
      <StockTransferDetailContent key={params.transferId} transferId={params.transferId} />
    </Protected>
  );
}
