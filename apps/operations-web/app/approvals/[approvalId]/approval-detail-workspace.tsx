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
import { SalesApprovalAttachments } from '../../sales/manual-pricing/approval-attachments';
import { ApprovalData, ApprovalTechnical, PlaceName, useApprovalNames } from '../approval-data';
import {
  actionMessageKeys,
  statusMessageKeys,
  type ApprovalAction,
  type ApprovalActionRecorded,
  type ApprovalActionRequest,
  type ApprovalDetail,
} from '../approval-ui';
import { priceRequest, readableEntries, splitRequest } from '../approval-view';
import { useApprovalWords } from '../approval-words';
import { IconLink, DocumentNumber } from '../../components/tidy';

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
  const { profile } = useSession();
  const identity = JSON.stringify([
    approvalId,
    profile?.user.id,
    profile?.session.id,
    profile?.session.context,
  ]);
  return <ApprovalDetailState key={identity} approvalId={approvalId} />;
}

function ApprovalDetailState({ approvalId }: { approvalId: string }) {
  const { accessToken, profile } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const queryClient = useQueryClient();
  const authority = JSON.stringify([
    profile?.permissions,
    profile?.roles,
    profile?.effective_scopes,
  ]);
  const [choice, setChoice] = useState<{
    action: ApprovalAction;
    version: number;
    authority: string;
  } | null>(null);
  const [pendingIntent, setPendingIntent] = useState<{
    authority: string;
    body: Readonly<ApprovalActionRequest>;
  } | null>(null);
  const inFlight = useRef(false);
  const lastChosenAction = useRef<ApprovalAction | null>(null);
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
    queryKey: ['approval-request', companyId, approvalId, authority],
    enabled: Boolean(accessToken && companyId && approvalId),
    queryFn: async () =>
      (
        await apiRequest<ApprovalDetail>(`/api/v1/approval-requests/${approvalId}`, {
          accessToken: accessToken!,
          companyId: companyId!,
        })
      ).data,
  });

  const words = useApprovalWords();
  const priced = detail.data ? priceRequest(detail.data.proposed_change) : null;
  const request = detail.data
    ? splitRequest({
        summary: detail.data.subject_summary,
        change: priced ?? detail.data.proposed_change,
        current: detail.data.current_subject,
      })
    : { requested: {}, current: {} };
  const scopeKey =
    detail.data && detail.data.scope.type !== 'COMPANY'
      ? `${detail.data.scope.type.toLowerCase()}_id`
      : null;
  const names = useApprovalNames([
    request.requested,
    request.current,
    ...(scopeKey ? [{ [scopeKey]: detail.data!.scope.id }] : []),
  ]);
  const actionName = detail.data ? words.action(detail.data.action_code) : undefined;

  const canCreateAction = Boolean(profile?.permissions.includes('approval.action.create'));
  // OWNER-DIRECT-01: the server offers APPROVE on one's own request only to the Owner.
  const ownRequest = Boolean(detail.data && detail.data.maker.id === profile?.user?.id);
  const actionable = Boolean(
    accessToken &&
    companyId &&
    canCreateAction &&
    !detail.isError &&
    detail.data?.is_actionable &&
    !detail.data.is_expired,
  );
  const selectedAction =
    choice &&
    actionable &&
    choice.authority === authority &&
    choice.version === detail.data?.version_no &&
    detail.data.permitted_actions.includes(choice.action)
      ? choice.action
      : null;
  const needsReason =
    selectedAction === 'REJECT' ||
    selectedAction === 'RETURN' ||
    (selectedAction === 'APPROVE' && ownRequest);
  const canReplay = Boolean(
    pendingIntent &&
    pendingIntent.authority === authority &&
    actionable &&
    detail.data?.permitted_actions.includes(pendingIntent.body.action) &&
    !detail.isFetching,
  );
  const decisionLocked = submitting || Boolean(pendingIntent) || detail.isFetching;

  useEffect(() => {
    if (choice && !selectedAction) {
      setChoice(null);
      setCommentError(null);
      if (choice.authority !== authority) {
        setComment('');
        lastChosenAction.current = null;
      }
    }
  }, [choice, selectedAction, authority]);

  useEffect(() => {
    if (!selectedAction) return;
    if (needsReason) commentRef.current?.focus();
    else confirmRef.current?.focus();
  }, [selectedAction, needsReason]);

  useEffect(() => {
    if (message) feedbackRef.current?.focus();
  }, [message]);

  async function submitAction(replay = false) {
    if (inFlight.current || !accessToken || !companyId) return;
    if (replay ? !canReplay : decisionLocked || !selectedAction || !choice) return;
    if (!replay && needsReason && !comment.trim()) {
      setCommentError(t('approvalCommentRequired'));
      commentRef.current?.focus();
      return;
    }
    // Keep the unresolved command immutable. The transport retains its idempotency key
    // for this exact body; refreshing detail must never turn replay into a new command.
    const intent = replay
      ? pendingIntent
      : {
          authority,
          body: Object.freeze({
            action: selectedAction!,
            comment: comment.trim() || null,
            expected_version: choice!.version,
          }),
        };
    if (!intent) return;
    inFlight.current = true;
    setPendingIntent(intent);
    setSubmitting(true);
    setCommentError(null);
    setMessage(null);
    try {
      await apiRequest<ApprovalActionRecorded>(`/api/v1/approval-requests/${approvalId}/actions`, {
        method: 'POST',
        accessToken: accessToken,
        companyId: companyId,
        idempotent: true,
        body: intent.body,
      });
      setPendingIntent(null);
      setRetryable(false);
      setMessage({ kind: 'success', text: t('approvalActionSucceeded') });
      setChoice(null);
      setComment('');
      lastChosenAction.current = null;
      await Promise.allSettled([
        detail.refetch(),
        queryClient.invalidateQueries({ queryKey: ['approval-requests', companyId] }),
      ]);
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null;
      const conflict = apiError?.code === 'VERSION_CONFLICT' || apiError?.code === 'STATE_CONFLICT';
      if (conflict) {
        setChoice(null);
        setPendingIntent(null);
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
        setPendingIntent(null);
        if (
          [
            'FORBIDDEN',
            'SCOPE_FORBIDDEN',
            'AUTH_SESSION_CHANGED',
            'AUTHENTICATION_REQUIRED',
          ].includes(apiError.code)
        ) {
          setChoice(null);
        }
        setMessage({ kind: 'error', code: apiError.code, text: apiError.message });
        setRetryable(false);
      } else {
        setMessage({ kind: 'error', text: t('approvalActionUncertain') });
        setRetryable(true);
      }
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  const error = detail.error instanceof ApiError ? detail.error : null;
  const notFound = error?.code === 'RESOURCE_NOT_FOUND';
  const forbidden = error?.code === 'FORBIDDEN' || error?.code === 'SCOPE_FORBIDDEN';

  return (
    <PageShell
      eyebrow="CTL-02 / CTL-03 / APR-01"
      title={actionName ?? detail.data?.document_no ?? t('approvalDetail')}
      actions={
        <IconLink icon="back" label={t('approvalBackToInbox')} href={{ pathname: '/approvals' }} />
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
                disabled={submitting || !canReplay}
                onClick={() => void submitAction(true)}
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
        <div className="approval-detail-layout" data-version={detail.data.version_no}>
          <section
            className="card stack approval-request-data"
            aria-labelledby="approval-change-heading"
          >
            <div className="approval-list-heading">
              <div>
                {actionName ? null : <p className="eyebrow">{detail.data.action_code}</p>}
                <h2 id="approval-change-heading">{t('approvalProposedChange')}</h2>
                <p className="muted">
                  {t('approvalMaker')}: {detail.data.maker.full_name ?? detail.data.maker.username},{' '}
                  {formatDateTime(detail.data.requested_at, 'medium')}
                </p>
              </div>
              <StatusBadge status={detail.data.effective_status}>
                {t(statusMessageKeys[detail.data.effective_status])}
              </StatusBadge>
            </div>
            {detail.data.is_overdue ? (
              <p className="approval-warning" role="status">
                <span aria-hidden="true">⚠</span> {t('approvalOverdueStillActionable')}
              </p>
            ) : null}
            {detail.data.is_expired ? (
              <Notice kind="error">{t('approvalExpiredNonActionable')}</Notice>
            ) : null}
            <ApprovalData
              data={request.requested}
              names={names}
              empty={t('approvalNoProposedChange')}
            />
            {readableEntries(request.current).length ? (
              <>
                <h3>{t('approvalCurrentSubject')}</h3>
                <ApprovalData data={request.current} names={names} />
              </>
            ) : null}
            {['sales.manual_price', 'sales.order_confirmation'].includes(
              detail.data.subject_type,
            ) ? (
              <SalesApprovalAttachments
                payload={detail.data.proposed_change}
                approvalId={approvalId}
              />
            ) : null}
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
            {ownRequest && detail.data.permitted_actions.includes('APPROVE') ? (
              <Notice>{t('approvalOwnerDirectHint')}</Notice>
            ) : null}
            {canCreateAction && detail.data.permitted_actions.length > 0 ? (
              <div className="page-actions">
                {detail.data.permitted_actions.map((action) => (
                  <button
                    key={action}
                    type="button"
                    disabled={decisionLocked || !actionable}
                    className={
                      action === 'APPROVE'
                        ? 'go'
                        : action === 'CANCEL'
                          ? 'danger'
                          : action === 'REJECT'
                            ? 'secondary refuse'
                            : 'secondary'
                    }
                    onClick={() => {
                      if (decisionLocked || !actionable) return;
                      setChoice({ action, version: detail.data.version_no, authority });
                      if (lastChosenAction.current !== action) setComment('');
                      lastChosenAction.current = action;
                      setCommentError(null);
                      setMessage(null);
                    }}
                  >
                    {action === 'APPROVE' && ownRequest
                      ? t('approvalOwnerDirect')
                      : t(actionMessageKeys[action])}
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
                {needsReason ? (
                  <div className="field">
                    <label htmlFor="approval-comment">
                      {selectedAction === 'APPROVE'
                        ? t('approvalOwnerReason')
                        : t('approvalComment')}
                    </label>
                    <textarea
                      ref={commentRef}
                      id="approval-comment"
                      rows={4}
                      disabled={decisionLocked}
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
                <div className="page-actions">
                  <button
                    ref={confirmRef}
                    type="button"
                    className={
                      selectedAction === 'APPROVE'
                        ? 'go'
                        : selectedAction === 'CANCEL' || selectedAction === 'REJECT'
                          ? 'danger'
                          : undefined
                    }
                    disabled={decisionLocked}
                    onClick={() => void submitAction()}
                  >
                    {submitting ? t('approvalSubmitting') : t('approvalConfirmAction')}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={submitting || Boolean(pendingIntent)}
                    onClick={() => {
                      setChoice(null);
                      setComment('');
                      lastChosenAction.current = null;
                      setCommentError(null);
                    }}
                  >
                    {t('approvalDismiss')}
                  </button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="card stack" aria-labelledby="approval-overview-heading">
            <h2 id="approval-overview-heading">{t('approvalRequestMetadata')}</h2>
            <dl className="approval-metadata">
              <div>
                <dt>{t('approvalDocumentNumber')}</dt>
                <dd>
                  <DocumentNumber value={detail.data.document_no} />
                </dd>
              </div>
              <div>
                <dt>{t('approvalScope')}</dt>
                <dd>
                  {scopeKey ? (
                    <PlaceName field={scopeKey} id={detail.data.scope.id} names={names} />
                  ) : (
                    words.value('scope_type', detail.data.scope.type)
                  )}
                </dd>
              </div>
              {detail.data.sla_due_at ? (
                <div>
                  <dt>{t('approvalSlaDue')}</dt>
                  <dd>{formatDateTime(detail.data.sla_due_at, 'medium')}</dd>
                </div>
              ) : null}
              {detail.data.expires_at ? (
                <div>
                  <dt>{t('approvalExpiry')}</dt>
                  <dd>{formatDateTime(detail.data.expires_at, 'medium')}</dd>
                </div>
              ) : null}
            </dl>
          </section>

          <section className="card stack" aria-labelledby="approval-policy-heading">
            <h2 id="approval-policy-heading">{t('approvalPolicySnapshot')}</h2>
            {detail.data.approval_policy.expires_after_minutes ? (
              <p className="muted">{`${t('approvalExpiryPolicy')}: ${detail.data.approval_policy.expires_after_minutes}`}</p>
            ) : null}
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
                    <strong>
                      {action.action === 'APPROVE' && action.actor.id === detail.data.maker.id
                        ? t('approvalOwnerDirectDone')
                        : t(actionMessageKeys[action.action])}
                    </strong>
                    <span>{action.actor.full_name ?? action.actor.username}</span>
                    <span>{formatDateTime(action.occurred_at, 'medium')}</span>
                    {action.comment ? <blockquote>{action.comment}</blockquote> : null}
                  </li>
                ))}
              </ol>
            )}
          </section>
          <ApprovalTechnical
            sections={[
              [
                t('approvalRequestMetadata'),
                {
                  document_no: detail.data.document_no,
                  action_code: detail.data.action_code,
                  scope: detail.data.scope,
                  etag: `"v${detail.data.version_no}"`,
                },
              ],
              [t('approvalSubjectSummary'), detail.data.subject_summary],
              [t('approvalCurrentSubject'), detail.data.current_subject],
              [t('approvalProposedChange'), detail.data.proposed_change],
              [t('approvalPolicySnapshot'), { ...detail.data.approval_policy }],
            ]}
          />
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
