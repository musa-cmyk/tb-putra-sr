'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useSession } from '../../../providers';
import {
  cancelStockAdjustment,
  getStockAdjustment,
  InventoryApiError,
  postStockAdjustment,
  submitStockAdjustment,
  updateStockAdjustment,
  type InventoryContext,
  type StockAdjustment,
} from '../../inventory-api';
import { AdjustmentForm, type AdjustmentDraft, updateBody } from '../adjustment-form';
import { useAdjustmentText } from '../adjustment-i18n';

type Command = { kind: 'update'; draft: AdjustmentDraft } | { kind: 'submit' | 'cancel' | 'post' };

function AdjustmentLines({ adjustment }: { adjustment: StockAdjustment }) {
  const t = useAdjustmentText();
  const rows = adjustment.lines.map((line) => ({ ...line, key: line.id }));
  const fields = [
    ['sku_id', 'skuId'],
    ['stock_location_id', 'locationId'],
    ['sku_unit_id', 'skuUnitId'],
    ['quantity_delta', 'quantityDelta'],
    ['qty_delta_base', 'baseQuantity'],
    ['inventory_posting_id', 'postingReference'],
    ['inventory_ledger_id', 'ledgerReference'],
  ] as const;
  return (
    <>
      <div className="table-wrap adjustment-lines-table" tabIndex={0}>
        <table aria-label={t('lines')}>
          <thead>
            <tr>
              <th scope="col">#</th>
              {fields.map(([, label]) => (
                <th scope="col" key={label}>
                  {t(label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((line) => (
              <tr key={line.key}>
                <td>{line.line_no}</td>
                {fields.map(([field]) => (
                  <td className="mono" key={field}>
                    {line[field] ?? t('none')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="adjustment-line-cards" aria-label={t('lines')}>
        {rows.map((line) => (
          <li className="card" key={line.key}>
            <h3>
              {t('line')} {line.line_no}
            </h3>
            <dl className="adjustment-metadata">
              {fields.map(([field, label]) => (
                <div key={field}>
                  <dt>{t(label)}</dt>
                  <dd className="mono">{line[field] ?? t('none')}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function WorkflowNotice({ adjustment }: { adjustment: StockAdjustment }) {
  const t = useAdjustmentText();
  if (adjustment.status === 'POSTED') return <Notice kind="success">{t('postedImmutable')}</Notice>;
  if (adjustment.status === 'CANCELLED') return <Notice>{t('cancelledImmutable')}</Notice>;
  if (adjustment.status === 'APPROVED') return <Notice kind="success">{t('approved')}</Notice>;
  if (adjustment.effective_workflow_label === 'REJECTED')
    return <Notice kind="error">{t('rejected')}</Notice>;
  if (adjustment.effective_workflow_label === 'RETURNED') return <Notice>{t('returned')}</Notice>;
  if (adjustment.approval_status === 'CANCELLED' || adjustment.approval_status === 'EXPIRED') {
    return <Notice>{t('approvalClosed')}</Notice>;
  }
  if (adjustment.status === 'PENDING_APPROVAL') return <Notice>{t('pending')}</Notice>;
  return null;
}

export function StockAdjustmentDetailContent({ adjustmentId }: { adjustmentId: string }) {
  const { accessToken, profile } = useSession();
  const t = useAdjustmentText();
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
    queryKey: ['stock-adjustment', companyId, adjustmentId],
    enabled: Boolean(context && adjustmentId),
    queryFn: () => getStockAdjustment(context!, adjustmentId),
  });
  const mutation = useMutation({
    mutationFn: async (command: Command) => {
      const adjustment = detail.data;
      if (!context || !adjustment) throw new Error('Adjustment unavailable');
      if (command.kind === 'update') {
        return updateStockAdjustment(
          context,
          adjustment.id,
          adjustment.version_no,
          updateBody(command.draft),
        );
      }
      if (command.kind === 'submit') {
        return submitStockAdjustment(context, adjustment.id, adjustment.version_no);
      }
      if (command.kind === 'cancel') {
        return cancelStockAdjustment(context, adjustment.id, adjustment.version_no);
      }
      return postStockAdjustment(context, adjustment.id, adjustment.version_no);
    },
    onSuccess: async (_updated, command) => {
      setEditing(false);
      setSuccess(
        command.kind === 'update'
          ? t('saved')
          : command.kind === 'submit'
            ? t('submitted')
            : command.kind === 'cancel'
              ? t('cancelled')
              : t('posted'),
      );
      await Promise.all([
        detail.refetch(),
        queryClient.invalidateQueries({ queryKey: ['stock-adjustments', companyId] }),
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
  const conflict =
    commandError?.code === 'VERSION_CONFLICT' || commandError?.code === 'STATE_CONFLICT';
  const adjustment = detail.data;
  const permissions = profile?.permissions ?? [];
  const revisableApproval =
    adjustment?.status === 'PENDING_APPROVAL' &&
    (adjustment.approval_status === 'REJECTED' || adjustment.approval_status === 'RETURNED');
  const canEdit = Boolean(
    permissions.includes('inventory.adjustment.create') &&
    (adjustment?.status === 'DRAFT' || revisableApproval),
  );
  const canCancel = Boolean(
    permissions.includes('inventory.adjustment.create') &&
    (adjustment?.status === 'DRAFT' ||
      (adjustment?.status === 'PENDING_APPROVAL' &&
        ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'].includes(
          adjustment.approval_status ?? '',
        ))),
  );
  const canPost = Boolean(
    permissions.includes('inventory.adjustment.post') && adjustment?.status === 'APPROVED',
  );

  return (
    <PageShell
      eyebrow={t('eyebrow')}
      title={adjustment?.document_no ?? t('detail')}
      actions={
        <Link className="button-link secondary" href={{ pathname: '/inventory/adjustments' }}>
          {t('back')}
        </Link>
      }
    >
      <div ref={feedbackRef} tabIndex={-1} className="focus-feedback" aria-live="polite">
        {success ? <Notice kind="success">{success}</Notice> : null}
        {mutation.error ? (
          <Notice kind="error">
            {conflict ? t('conflict') : (commandError?.message ?? t('unavailable'))}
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
          {t('unavailable')}{' '}
          <button className="secondary inline-action" onClick={() => void detail.refetch()}>
            {t('retry')}
          </button>
        </Notice>
      ) : null}

      {adjustment ? (
        <div className="adjustment-detail-layout">
          <WorkflowNotice adjustment={adjustment} />
          <section className="card" aria-labelledby="adjustment-overview-heading">
            <div className="adjustment-list-heading">
              <div>
                <p className="eyebrow">{adjustment.adjustment_type}</p>
                <h2 id="adjustment-overview-heading">{t('document')}</h2>
              </div>
              <StatusBadge>{adjustment.effective_workflow_label}</StatusBadge>
            </div>
            <dl className="adjustment-metadata">
              <div>
                <dt>{t('document')}</dt>
                <dd>{adjustment.document_no}</dd>
              </div>
              <div>
                <dt>{t('warehouse')}</dt>
                <dd className="mono">{adjustment.warehouse_id}</dd>
              </div>
              <div>
                <dt>{t('status')}</dt>
                <dd>{adjustment.status}</dd>
              </div>
              <div>
                <dt>{t('workflow')}</dt>
                <dd>{adjustment.effective_workflow_label}</dd>
              </div>
              <div>
                <dt>{t('approvalStatus')}</dt>
                <dd>{adjustment.approval_status ?? t('none')}</dd>
              </div>
              <div>
                <dt>{t('version')}</dt>
                <dd>v{adjustment.version_no}</dd>
              </div>
              <div>
                <dt>{t('reasonCode')}</dt>
                <dd className="mono">{adjustment.reason_code_id}</dd>
              </div>
              <div>
                <dt>{t('notes')}</dt>
                <dd>{adjustment.notes ?? t('none')}</dd>
              </div>
              <div>
                <dt>{t('postingReference')}</dt>
                <dd className="mono">{adjustment.inventory_posting_id ?? t('none')}</dd>
              </div>
            </dl>
            {adjustment.approval_request_id ? (
              <Link
                className="button-link secondary"
                href={`/approvals/${adjustment.approval_request_id}`}
              >
                {t('approvalRequest')}
              </Link>
            ) : null}
          </section>

          {editing ? (
            <section className="card adjustment-editor" aria-labelledby="adjustment-edit-heading">
              <h2 id="adjustment-edit-heading">{t('editDraft')}</h2>
              <AdjustmentForm
                adjustment={adjustment}
                pending={mutation.isPending}
                onCancel={() => setEditing(false)}
                onSubmit={(draft) => mutation.mutate({ kind: 'update', draft })}
              />
            </section>
          ) : (
            <section className="card" aria-labelledby="adjustment-lines-heading">
              <h2 id="adjustment-lines-heading">{t('lines')}</h2>
              <AdjustmentLines adjustment={adjustment} />
            </section>
          )}

          {!editing && (canEdit || canCancel || canPost) ? (
            <section className="card" aria-label={t('status')}>
              <div className="page-actions">
                {canEdit ? (
                  <button type="button" className="secondary" onClick={() => setEditing(true)}>
                    {t('editDraft')}
                  </button>
                ) : null}
                {canEdit ? (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => {
                      if (window.confirm(t('confirmSubmit'))) mutation.mutate({ kind: 'submit' });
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

export default function StockAdjustmentDetailPage() {
  const params = useParams<{ adjustmentId: string }>();
  return (
    <Protected permission="inventory.adjustment.read">
      <AppHeader />
      <StockAdjustmentDetailContent adjustmentId={params.adjustmentId} />
    </Protected>
  );
}
