'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import {
  actionMessageKeys,
  SafeData,
  statusMessageKeys,
  type ApprovalAction,
  type ApprovalActionRecorded,
  type ApprovalDetail,
} from '../approval-ui';

function actionConsequenceKey(action: ApprovalAction) {
  return action === 'APPROVE'
    ? 'approvalConfirmApprove'
    : action === 'REJECT'
      ? 'approvalConfirmReject'
      : action === 'RETURN'
        ? 'approvalConfirmReturn'
        : 'approvalConfirmCancel';
}

export function ApprovalDetailContent({ approvalId }: { approvalId: string }) {
  const { accessToken, profile } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const queryClient = useQueryClient();
  const [selectedAction, setSelectedAction] = useState<ApprovalAction | null>(null);
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [retryable, setRetryable] = useState(false);
  const [message, setMessage] = useState<{
    kind: 'error' | 'success';
    text: string;
    code?: string;
  } | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);

  const detail = useQuery({
    queryKey: ['approval-request', companyId, approvalId],
    enabled: Boolean(accessToken && companyId && approvalId),
    queryFn: async () =>
      (
        await apiRequest<ApprovalDetail>(`/api/v1/approval-requests/${approvalId}`, {
          accessToken: accessToken!,
          companyId: companyId!,
        })
      ).data,
  });

  useEffect(() => {
    if (!selectedAction) return;
    if (selectedAction === 'REJECT' || selectedAction === 'RETURN') commentRef.current?.focus();
    else confirmRef.current?.focus();
  }, [selectedAction]);

  useEffect(() => {
    if (message) feedbackRef.current?.focus();
  }, [message]);

  async function submitAction() {
    if (!selectedAction || !detail.data) return;
    const requiresComment = selectedAction === 'REJECT' || selectedAction === 'RETURN';
    if (requiresComment && !comment.trim()) {
      setCommentError(t('approvalCommentRequired'));
      commentRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setCommentError(null);
    setMessage(null);
    try {
      await apiRequest<ApprovalActionRecorded>(`/api/v1/approval-requests/${approvalId}/actions`, {
        method: 'POST',
        accessToken: accessToken!,
        companyId: companyId!,
        idempotent: true,
        body: {
          action: selectedAction,
          comment: comment.trim() || null,
          expected_version: detail.data.version_no,
        },
      });
      setRetryable(false);
      setMessage({ kind: 'success', text: t('approvalActionSucceeded') });
      setSelectedAction(null);
      setComment('');
      await Promise.allSettled([
        detail.refetch(),
        queryClient.invalidateQueries({ queryKey: ['approval-requests', companyId] }),
      ]);
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      const conflict = apiError?.code === 'VERSION_CONFLICT' || apiError?.code === 'STATE_CONFLICT';
      if (conflict) {
        setMessage({
          kind: 'error',
          code: apiError.code,
          text:
            apiError.code === 'VERSION_CONFLICT'
              ? t('approvalVersionConflict')
              : t('approvalStateConflict'),
        });
        setRetryable(false);
        await detail.refetch();
      } else if (apiError) {
        setMessage({ kind: 'error', code: apiError.code, text: apiError.message });
        setRetryable(false);
      } else {
        setMessage({ kind: 'error', text: t('approvalActionUncertain') });
        setRetryable(true);
      }
    } finally {
      setSubmitting(false);
    }
  }

  const error = detail.error instanceof ApiError ? detail.error : null;
  const notFound = error?.code === 'RESOURCE_NOT_FOUND';
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';
  const canCreateAction = Boolean(profile?.permissions.includes('approval.action.create'));

  return (
    <PageShell
      eyebrow="CTL-02 / CTL-03 / APR-01"
      title={detail.data?.document_no ?? t('approvalDetail')}
      actions={
        <Link className="button-link" href={{ pathname: '/approvals' }}>
          {t('approvalBackToInbox')}
        </Link>
      }
    >
      {detail.isLoading ? (
        <div className="loading" role="status">
          {t('approvalLoadingDetail')}
        </div>
      ) : null}
      {notFound ? <Notice kind="error">{t('approvalNotFound')}</Notice> : null}
      {forbidden ? <Notice kind="error">{t('approvalForbidden')}</Notice> : null}
      {detail.isError && !notFound && !forbidden ? (
        <Notice kind="error">
          <span>{t('approvalDetailUnavailable')}</span>{' '}
          <button
            type="button"
            className="secondary inline-action"
            onClick={() => void detail.refetch()}
          >
            {t('approvalRetry')}
          </button>
        </Notice>
      ) : null}

      {message ? (
        <div ref={feedbackRef} tabIndex={-1} className="focus-feedback">
          <Notice kind={message.kind}>
            <strong>{message.code ? `${message.code}: ` : ''}</strong>
            {message.text}
            {retryable ? (
              <button
                type="button"
                className="secondary inline-action"
                disabled={submitting}
                onClick={() => void submitAction()}
              >
                {t('approvalRetrySameAction')}
              </button>
            ) : null}
          </Notice>
        </div>
      ) : null}
      {detail.data?.subject_type === 'public_site' &&
      ['RETURNED', 'REJECTED'].includes(detail.data.status) &&
      profile?.permissions.includes('public.site.read') &&
      profile.permissions.includes('public.site.publish') ? (
        <Notice>
          Pengajuan ini tidak mengubah situs.{' '}
          <Link href={{ pathname: '/admin/publication/site', query: { supersedes: approvalId } }}>
            Buat pengajuan publikasi baru
          </Link>{' '}
          setelah meninjau konfigurasi terkini.
        </Notice>
      ) : null}

      {detail.data ? (
        <div className="approval-detail-layout">
          <section className="card stack" aria-labelledby="approval-overview-heading">
            <div className="approval-list-heading">
              <div>
                <p className="eyebrow">{detail.data.action_code}</p>
                <h2 id="approval-overview-heading">{t('approvalRequestMetadata')}</h2>
              </div>
              <StatusBadge>{t(statusMessageKeys[detail.data.effective_status])}</StatusBadge>
            </div>
            <dl className="approval-metadata">
              <div>
                <dt>{t('approvalDocumentNumber')}</dt>
                <dd>{detail.data.document_no}</dd>
              </div>
              <div>
                <dt>{t('approvalMaker')}</dt>
                <dd>{detail.data.maker.full_name ?? detail.data.maker.username}</dd>
              </div>
              <div>
                <dt>{t('approvalRequestedAt')}</dt>
                <dd>{formatDateTime(detail.data.requested_at, 'medium')}</dd>
              </div>
              <div>
                <dt>{t('approvalCurrentStep')}</dt>
                <dd>{detail.data.current_step_no}</dd>
              </div>
              <div>
                <dt>{t('approvalScope')}</dt>
                <dd>
                  {detail.data.scope.type} · <span className="mono">{detail.data.scope.id}</span>
                </dd>
              </div>
              <div>
                <dt>{t('approvalVersion')}</dt>
                <dd>
                  v{detail.data.version_no} · ETag <code>{`"v${detail.data.version_no}"`}</code>
                </dd>
              </div>
              <div>
                <dt>{t('approvalSlaDue')}</dt>
                <dd>
                  {detail.data.sla_due_at
                    ? formatDateTime(detail.data.sla_due_at, 'medium')
                    : t('approvalNoSla')}
                </dd>
              </div>
              <div>
                <dt>{t('approvalExpiry')}</dt>
                <dd>
                  {detail.data.expires_at
                    ? formatDateTime(detail.data.expires_at, 'medium')
                    : t('approvalNoExpiry')}
                </dd>
              </div>
            </dl>
            {detail.data.is_overdue ? (
              <p className="approval-warning" role="status">
                <span aria-hidden="true">⚠</span> {t('approvalOverdueStillActionable')}
              </p>
            ) : null}
            {detail.data.is_expired ? (
              <Notice kind="error">{t('approvalExpiredNonActionable')}</Notice>
            ) : null}
          </section>

          <section className="card stack" aria-labelledby="approval-subject-heading">
            <h2 id="approval-subject-heading">{t('approvalSubjectSummary')}</h2>
            <SafeData data={detail.data.subject_summary} empty={t('approvalSummaryUnavailable')} />
            <h3>{t('approvalCurrentSubject')}</h3>
            <SafeData data={detail.data.current_subject} empty={t('approvalSummaryUnavailable')} />
          </section>

          <section className="card stack" aria-labelledby="approval-change-heading">
            <h2 id="approval-change-heading">{t('approvalProposedChange')}</h2>
            <SafeData data={detail.data.proposed_change} empty={t('approvalNoProposedChange')} />
          </section>

          <section className="card stack" aria-labelledby="approval-policy-heading">
            <h2 id="approval-policy-heading">{t('approvalPolicySnapshot')}</h2>
            <dl className="approval-metadata">
              <div>
                <dt>{t('module')}</dt>
                <dd>{detail.data.approval_policy.module}</dd>
              </div>
              <div>
                <dt>{t('approvalVersion')}</dt>
                <dd>{detail.data.approval_policy.version_no}</dd>
              </div>
              <div>
                <dt>{t('approvalActionCode')}</dt>
                <dd>{detail.data.approval_policy.action_code}</dd>
              </div>
              <div>
                <dt>{t('approvalExpiryPolicy')}</dt>
                <dd>{detail.data.approval_policy.expires_after_minutes ?? '—'}</dd>
              </div>
            </dl>
            <h3>{t('approvalMatchedConditions')}</h3>
            <SafeData data={detail.data.approval_policy.matched_conditions} />
          </section>

          <section className="card stack" aria-labelledby="approval-progress-heading">
            <h2 id="approval-progress-heading">{t('approvalStepProgress')}</h2>
            <ol className="approval-timeline">
              {detail.data.steps.map((step) => (
                <li key={step.step_no} aria-current={step.is_current ? 'step' : undefined}>
                  <strong>
                    {t('approvalStep')} {step.step_no}
                  </strong>
                  <span>
                    {step.approval_count}/{step.min_approvals} {t('approvalApprovalsRecorded')}
                  </span>
                  <span>
                    {step.is_complete
                      ? t('approvalStepComplete')
                      : step.is_current
                        ? t('approvalStepCurrent')
                        : t('approvalStepWaiting')}
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section className="card stack" aria-labelledby="approval-history-heading">
            <h2 id="approval-history-heading">{t('approvalActionHistory')}</h2>
            {detail.data.action_history.length === 0 ? (
              <p className="muted">{t('approvalHistoryEmpty')}</p>
            ) : (
              <ol className="approval-timeline">
                {detail.data.action_history.map((action) => (
                  <li key={action.id}>
                    <strong>{t(actionMessageKeys[action.action])}</strong>
                    <span>{action.actor.full_name ?? action.actor.username}</span>
                    <span>{formatDateTime(action.occurred_at, 'medium')}</span>
                    {action.comment ? <blockquote>{action.comment}</blockquote> : null}
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section
            className="card stack approval-actions"
            aria-labelledby="approval-actions-heading"
          >
            <h2 id="approval-actions-heading">{t('approvalActions')}</h2>
            {!canCreateAction ? <Notice>{t('approvalNoActionPermission')}</Notice> : null}
            {canCreateAction && detail.data.permitted_actions.length === 0 ? (
              <Notice>{t('approvalNoPermittedActions')}</Notice>
            ) : null}
            {canCreateAction && detail.data.permitted_actions.length > 0 ? (
              <div className="page-actions">
                {detail.data.permitted_actions.map((action) => (
                  <button
                    key={action}
                    type="button"
                    className={
                      action === 'APPROVE'
                        ? undefined
                        : action === 'CANCEL'
                          ? 'danger'
                          : 'secondary'
                    }
                    onClick={() => {
                      setSelectedAction(action);
                      setComment('');
                      setCommentError(null);
                      setMessage(null);
                    }}
                  >
                    {t(actionMessageKeys[action])}
                  </button>
                ))}
              </div>
            ) : null}

            {selectedAction ? (
              <div
                className="approval-confirmation"
                role="group"
                aria-labelledby="approval-confirmation-heading"
              >
                <h3 id="approval-confirmation-heading">{t(actionMessageKeys[selectedAction])}</h3>
                <p>{t(actionConsequenceKey(selectedAction))}</p>
                {selectedAction === 'REJECT' || selectedAction === 'RETURN' ? (
                  <div className="field">
                    <label htmlFor="approval-comment">{t('approvalComment')}</label>
                    <textarea
                      ref={commentRef}
                      id="approval-comment"
                      rows={4}
                      value={comment}
                      aria-invalid={Boolean(commentError)}
                      aria-describedby={commentError ? 'approval-comment-error' : undefined}
                      onChange={(event) => setComment(event.target.value)}
                    />
                    {commentError ? (
                      <p id="approval-comment-error" className="field-error" role="alert">
                        {commentError}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                <p className="muted">
                  {t('approvalExpectedVersion')}: {detail.data.version_no}
                </p>
                <div className="page-actions">
                  <button
                    ref={confirmRef}
                    type="button"
                    className={selectedAction === 'CANCEL' ? 'danger' : undefined}
                    disabled={submitting}
                    onClick={() => void submitAction()}
                  >
                    {submitting ? t('approvalSubmitting') : t('approvalConfirmAction')}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={submitting}
                    onClick={() => {
                      setSelectedAction(null);
                      setComment('');
                      setCommentError(null);
                    }}
                  >
                    {t('approvalDismiss')}
                  </button>
                </div>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}
    </PageShell>
  );
}

export default function ApprovalDetailPage() {
  const params = useParams<{ approvalId: string }>();
  return (
    <Protected permission="approval.request.read">
      <AppHeader />
      <ApprovalDetailContent approvalId={params.approvalId} />
    </Protected>
  );
}
