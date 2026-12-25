'use client';

import { useInventoryErrorMessage } from '../../inventory-errors';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useLocale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import {
  cancelStockOpname,
  getStockOpname,
  InventoryApiError,
  postStockOpname,
  submitStockOpnameForReview,
  updateStockOpnameCounts,
  type InventoryContext,
  type StockOpname,
  type StockOpnameCountRequest,
} from '../../inventory-api';
import { Quantity } from '../../../components/quantity';
import { ItemName, Named, TechnicalData, useStockNames } from '../../stock-lookup';
import { useStockStatus } from '../../stock-lookup-i18n';
import { OpnameCountForm } from '../opname-form';
import { useOpnameText } from '../opname-i18n';

type Command =
  | { kind: 'counts'; body: Omit<StockOpnameCountRequest, 'expected_version'> }
  | { kind: 'review' | 'cancel' | 'post' };

function varianceKind(value: string | null) {
  if (value === null) return 'unavailable';
  if (value.startsWith('-')) return 'negative';
  if (/^0(?:\.0+)?$/.test(value)) return 'zero';
  return 'positive';
}

function OpnameLines({ opname }: { opname: StockOpname }) {
  const t = useOpnameText();
  const names = useStockNames({
    warehouseIds: [opname.warehouse_id],
    skuIds: opname.lines.map((line) => line.sku_id),
  });
  return (
    <>
      <div className="table-wrap adjustment-lines-table" tabIndex={0}>
        <table aria-label={t('lines')}>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">{t('sku')}</th>
              <th scope="col">{t('location')}</th>
              <th scope="col">{t('baseUom')}</th>
              <th scope="col">{t('systemQuantity')}</th>
              <th scope="col">{t('countedQuantity')}</th>
              <th scope="col">{t('variance')}</th>
            </tr>
          </thead>
          <tbody>
            {opname.lines.map((line) => {
              const kind = varianceKind(line.variance_qty_base);
              return (
                <tr key={line.id}>
                  <td>{line.line_no}</td>
                  <td>
                    <ItemName item={names.item(line.sku_id)} id={line.sku_id} />
                  </td>
                  <td>
                    <Named
                      name={names.location(line.stock_location_id)}
                      id={line.stock_location_id}
                    />
                  </td>
                  <td>{names.item(line.sku_id)?.unit ?? t('none')}</td>
                  <td>
                    <Quantity value={line.system_qty_base} />
                  </td>
                  <td>
                    {line.counted_qty_base === null ? (
                      t('notCounted')
                    ) : (
                      <Quantity value={line.counted_qty_base} />
                    )}
                  </td>
                  <td>
                    <span className={`variance-indicator variance-${kind}`}>
                      {kind === 'positive'
                        ? t('variancePositive')
                        : kind === 'negative'
                          ? t('varianceNegative')
                          : kind === 'zero'
                            ? t('varianceZero')
                            : t('notCounted')}
                      {line.variance_qty_base === null ? null : (
                        <>
                          : <Quantity value={line.variance_qty_base} />
                        </>
                      )}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="adjustment-line-cards" aria-label={t('lines')}>
        {opname.lines.map((line) => {
          const kind = varianceKind(line.variance_qty_base);
          return (
            <li className="card" key={line.id}>
              <h3>
                {line.line_no}. <ItemName item={names.item(line.sku_id)} id={line.sku_id} />
              </h3>
              <dl className="adjustment-metadata">
                <div>
                  <dt>{t('location')}</dt>
                  <dd>
                    <Named
                      name={names.location(line.stock_location_id)}
                      id={line.stock_location_id}
                    />
                  </dd>
                </div>
                <div>
                  <dt>{t('baseUom')}</dt>
                  <dd>{names.item(line.sku_id)?.unit ?? t('none')}</dd>
                </div>
                <div>
                  <dt>{t('systemQuantity')}</dt>
                  <dd>
                    <Quantity value={line.system_qty_base} />
                  </dd>
                </div>
                <div>
                  <dt>{t('countedQuantity')}</dt>
                  <dd>
                    {line.counted_qty_base === null ? (
                      t('notCounted')
                    ) : (
                      <Quantity value={line.counted_qty_base} />
                    )}
                  </dd>
                </div>
                <div>
                  <dt>{t('variance')}</dt>
                  <dd>
                    <span className={`variance-indicator variance-${kind}`}>
                      {kind === 'positive'
                        ? t('variancePositive')
                        : kind === 'negative'
                          ? t('varianceNegative')
                          : kind === 'zero'
                            ? t('varianceZero')
                            : t('notCounted')}
                      {line.variance_qty_base === null ? null : (
                        <>
                          : <Quantity value={line.variance_qty_base} />
                        </>
                      )}
                    </span>
                  </dd>
                </div>
              </dl>
            </li>
          );
        })}
      </ul>
      <TechnicalData
        rows={opname.lines.flatMap((line): Array<[string, string]> => [
          [`${t('balanceVersion')} ${line.line_no}`, `v${line.system_balance_version}`],
          [`${t('snapshotLedger')} ${line.line_no}`, line.snapshot_last_ledger_id ?? t('none')],
          [`${t('ledgerReference')} ${line.line_no}`, line.inventory_ledger_id ?? t('none')],
        ])}
      />
    </>
  );
}

function WorkflowNotice({ opname }: { opname: StockOpname }) {
  const t = useOpnameText();
  if (opname.status === 'POSTED') return <Notice kind="success">{t('postedImmutable')}</Notice>;
  if (opname.status === 'CANCELLED') return <Notice>{t('cancelledImmutable')}</Notice>;
  if (opname.status === 'APPROVED') return <Notice kind="success">{t('approved')}</Notice>;
  if (opname.effective_workflow_label === 'REJECTED')
    return <Notice kind="error">{t('rejected')}</Notice>;
  if (opname.effective_workflow_label === 'RETURNED') return <Notice>{t('returned')}</Notice>;
  if (opname.approval_status === 'CANCELLED' || opname.approval_status === 'EXPIRED') {
    return <Notice>{t('approvalClosed')}</Notice>;
  }
  if (opname.status === 'PENDING_APPROVAL') return <Notice>{t('pending')}</Notice>;
  return null;
}

export function StockOpnameDetailContent({ opnameId }: { opnameId: string }) {
  const { accessToken, profile } = useSession();
  const t = useOpnameText();
  const statusText = useStockStatus();
  const names = useStockNames({});
  const errorMessage = useInventoryErrorMessage();
  const { formatDateTime } = useLocale();
  const queryClient = useQueryClient();
  const companyId = profile?.session.context.company_id;
  const context = useMemo<InventoryContext | null>(
    () => (accessToken && companyId ? { accessToken, companyId } : null),
    [accessToken, companyId],
  );
  const [editing, setEditing] = useState(false);
  const [success, setSuccess] = useState<string>();
  const feedbackRef = useRef<HTMLDivElement>(null);
  const detail = useQuery({
    queryKey: ['stock-opname', companyId, opnameId],
    enabled: Boolean(context && opnameId),
    queryFn: () => getStockOpname(context!, opnameId),
  });
  const mutation = useMutation({
    mutationFn: async (command: Command) => {
      const opname = detail.isSuccess ? detail.data : undefined;
      if (!context || !opname) throw new Error('Stock opname unavailable');
      if (command.kind === 'counts') {
        return updateStockOpnameCounts(context, opname.id, opname.version_no, command.body);
      }
      if (command.kind === 'review') {
        return submitStockOpnameForReview(context, opname.id, opname.version_no);
      }
      if (command.kind === 'cancel') {
        return cancelStockOpname(context, opname.id, opname.version_no);
      }
      return postStockOpname(context, opname.id, opname.version_no);
    },
    onSuccess: async (_updated, command) => {
      setEditing(false);
      setSuccess(
        command.kind === 'counts'
          ? t('countsSaved')
          : command.kind === 'review'
            ? t('submitted')
            : command.kind === 'cancel'
              ? t('cancelled')
              : t('posted'),
      );
      await Promise.all([
        detail.refetch(),
        queryClient.invalidateQueries({ queryKey: ['stock-opnames', companyId] }),
      ]);
      feedbackRef.current?.focus();
    },
    onError: async (error) => {
      if (
        error instanceof InventoryApiError &&
        (error.code === 'VERSION_CONFLICT' || error.code === 'STATE_CONFLICT')
      ) {
        await detail.refetch();
      }
      feedbackRef.current?.focus();
    },
  });

  const error = detail.error instanceof InventoryApiError ? detail.error : null;
  const notFound = error?.code === 'RESOURCE_NOT_FOUND';
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';
  const commandError = mutation.error instanceof InventoryApiError ? mutation.error : null;
  const snapshotDrift =
    commandError?.code === 'VERSION_CONFLICT' &&
    /snapshot|recount|stock changed/i.test(commandError.message);
  const opname = detail.isSuccess ? detail.data : undefined;
  const permissions = profile?.permissions ?? [];
  const revisableApproval =
    opname?.status === 'PENDING_APPROVAL' &&
    (opname.approval_status === 'REJECTED' || opname.approval_status === 'RETURNED');
  const editableStatus = Boolean(
    opname && (['DRAFT', 'COUNTING', 'REVIEW'].includes(opname.status) || revisableApproval),
  );
  const canCount = permissions.includes('inventory.opname.count') && editableStatus;
  const canReview =
    permissions.includes('inventory.opname.review') &&
    editableStatus &&
    Boolean(opname?.lines.length) &&
    opname?.lines.every((line) => line.counted_qty_base !== null);
  const canCancel = Boolean(
    permissions.includes('inventory.opname.create') &&
    opname &&
    (['DRAFT', 'COUNTING', 'REVIEW'].includes(opname.status) ||
      (opname.status === 'PENDING_APPROVAL' &&
        ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(opname.approval_status ?? ''))),
  );
  const canPost = Boolean(
    permissions.includes('inventory.opname.post') &&
    opname?.status === 'APPROVED' &&
    opname.approval_status === 'APPROVED',
  );

  return (
    <PageShell
      eyebrow={t('eyebrow')}
      title={opname?.document_no ?? t('detail')}
      actions={
        <Link className="button-link secondary" href={{ pathname: '/inventory/opname' }}>
          {t('back')}
        </Link>
      }
    >
      <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
        {success ? <Notice kind="success">{success}</Notice> : null}
        {mutation.error ? (
          <Notice kind="error">
            {snapshotDrift ? t('snapshotDrift') : errorMessage(mutation.error, t('unavailable'))}
          </Notice>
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

      {opname ? (
        <div className="adjustment-detail-layout">
          <WorkflowNotice opname={opname} />
          <section className="card" aria-labelledby="opname-overview-heading">
            <div className="adjustment-list-heading">
              <h2 id="opname-overview-heading">{t('document')}</h2>
              <StatusBadge>{statusText(opname.effective_workflow_label)}</StatusBadge>
            </div>
            <p className={`opname-freeze ${opname.freeze_movement ? 'is-frozen' : ''}`}>
              {opname.freeze_movement ? t('frozen') : t('notFrozen')}
            </p>
            <dl className="adjustment-metadata">
              <div>
                <dt>{t('document')}</dt>
                <dd>{opname.document_no}</dd>
              </div>
              <div>
                <dt>{t('warehouse')}</dt>
                <dd>
                  <Named name={names.warehouse(opname.warehouse_id)} id={opname.warehouse_id} />
                </dd>
              </div>
              <div>
                <dt>{t('status')}</dt>
                <dd>{statusText(opname.status)}</dd>
              </div>
              <div>
                <dt>{t('approvalStatus')}</dt>
                <dd>{opname.approval_status ? statusText(opname.approval_status) : t('none')}</dd>
              </div>
              <div>
                <dt>{t('startedAt')}</dt>
                <dd>{formatDateTime(opname.started_at, 'medium')}</dd>
              </div>
              <div>
                <dt>{t('snapshotAt')}</dt>
                <dd>{formatDateTime(opname.snapshot_at, 'medium')}</dd>
              </div>
              <div>
                <dt>{t('reason')}</dt>
                <dd>
                  <Named name={names.reason(opname.reason_code_id)} id={opname.reason_code_id} />
                </dd>
              </div>
              <div>
                <dt>{t('notes')}</dt>
                <dd>{opname.notes ?? t('none')}</dd>
              </div>
            </dl>
            <TechnicalData
              rows={[
                [t('version'), `v${opname.version_no}`],
                [t('postingReference'), opname.inventory_posting_id ?? t('none')],
              ]}
            />
            {opname.approval_request_id ? (
              <Link
                className="button-link secondary"
                href={`/approvals/${opname.approval_request_id}`}
              >
                {t('approvalRequest')}
              </Link>
            ) : null}
          </section>

          {editing ? (
            <section className="card adjustment-editor" aria-labelledby="opname-count-heading">
              <h2 id="opname-count-heading">{t('editCounts')}</h2>
              <OpnameCountForm
                key={opname.version_no}
                opname={opname}
                pending={mutation.isPending}
                onCancel={() => setEditing(false)}
                onSubmit={(body) => mutation.mutate({ kind: 'counts', body })}
              />
            </section>
          ) : (
            <section className="card" aria-labelledby="opname-lines-heading">
              <h2 id="opname-lines-heading">{t('lines')}</h2>
              <OpnameLines opname={opname} />
            </section>
          )}

          {!editing && (canCount || canReview || canCancel || canPost) ? (
            <section className="card" aria-label={t('status')}>
              <div className="page-actions">
                {canCount ? (
                  <button type="button" className="secondary" onClick={() => setEditing(true)}>
                    {t('editCounts')}
                  </button>
                ) : null}
                {canReview ? (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (window.confirm(t('confirmSubmit'))) mutation.mutate({ kind: 'review' });
                    }}
                  >
                    {t('submit')}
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
                {canPost ? (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (window.confirm(t('confirmPost'))) mutation.mutate({ kind: 'post' });
                    }}
                  >
                    {t('post')}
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

export default function StockOpnameDetailPage() {
  const params = useParams<{ opnameId: string }>();
  return (
    <Protected permission="inventory.opname.read">
      <AppHeader />
      <StockOpnameDetailContent opnameId={params.opnameId} />
    </Protected>
  );
}
