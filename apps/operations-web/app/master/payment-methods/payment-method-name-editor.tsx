'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { Notice } from '@tbpsr/ui';
import { useLocale } from '../../lib/i18n';
import { ApiError } from '../../lib/api';
import type { PaymentMethod } from './payment-method-api';
import {
  correctPaymentMethodName,
  proposePaymentMethodName,
  type NameCorrectionQueued,
  correctionSchema,
  type NameCorrection,
} from './payment-method-name-api';
import { nameCorrectionMessages } from './payment-method-name-i18n';
import { IconButton } from '../../components/tidy';
type Status =
  | 'idle'
  | 'saving'
  | 'uncertain'
  | 'conflict'
  | 'approval'
  | 'blocked'
  | 'error'
  | 'saved'
  | 'invalid'
  | 'pending';
type Intent = Readonly<{
  frame: string;
  operation: 'direct' | 'proposal';
  supersedes: string | null;
  id: string;
  company: string;
  key: string;
  body: Readonly<NameCorrection>;
}>;
export function PaymentMethodNameEditor({
  record,
  enabled,
  allowed,
  busy,
  frame,
  accessToken,
  companyId,
  onReload,
  canReadApproval = false,
}: {
  canReadApproval?: boolean;
  record: PaymentMethod | null;
  enabled: boolean;
  allowed: boolean;
  busy: boolean;
  frame: string;
  accessToken: string | null;
  companyId: string | undefined;
  onReload: () => Promise<unknown>;
}) {
  const { locale } = useLocale(),
    t = nameCorrectionMessages[locale];
  const [draft, setDraft] = useState<{
      frame: string;
      id: string;
      version: number;
      name: string;
      comment: string;
      confirmed: boolean;
    } | null>(null),
    [parent, setParent] = useState(''),
    [needsApproval, setNeedsApproval] = useState(false),
    [queued, setQueued] = useState<{ frame: string; receipt: NameCorrectionQueued } | null>(null),
    [intent, setIntent] = useState<Intent | null>(null),
    [status, setStatus] = useState<Status>('idle'),
    [requestId, setRequestId] = useState<string | undefined>();
  const inFlight = useRef(false),
    live = useRef({ frame, enabled, allowed });
  live.current = { frame, enabled, allowed };
  const held = intent !== null || status === 'saving' || status === 'uncertain',
    sameBoundary = !intent || intent.frame === frame,
    stale = Boolean(
      draft &&
      (draft.frame !== frame ||
        (record && (record.id !== draft.id || record.version_no !== draft.version))),
    );
  async function submit(proposal = false) {
    if (
      inFlight.current ||
      !enabled ||
      !allowed ||
      !accessToken ||
      !companyId ||
      !sameBoundary ||
      ['conflict', 'blocked', 'pending'].includes(status) ||
      (needsApproval && !proposal && status !== 'uncertain') ||
      (stale && status !== 'uncertain') ||
      (busy && status !== 'uncertain')
    )
      return;
    const parsed = correctionSchema.safeParse(
      draft && {
        name: draft.name,
        comment: draft.comment,
        meaning_unchanged: draft.confirmed,
        expected_version: draft.version,
      },
    );
    if (
      proposal &&
      parent &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        parent.trim(),
      )
    ) {
      setStatus('invalid');
      return;
    }
    let original = intent;
    if (!original) {
      if (!parsed.success || !record) {
        setStatus('invalid');
        return;
      }
      try {
        original = Object.freeze({
          frame,
          operation: proposal ? 'proposal' : 'direct',
          supersedes: proposal && parent.trim() ? parent.trim().toLowerCase() : null,
          id: record.id,
          company: companyId,
          key: crypto.randomUUID(),
          body: Object.freeze(parsed.data),
        });
      } catch {
        setStatus('blocked');
        return;
      }
    }
    inFlight.current = true;
    setIntent(original);
    setStatus('saving');
    setRequestId(undefined);
    const wasUncertain = status === 'uncertain';
    try {
      const proposed =
        original.operation === 'proposal'
          ? await proposePaymentMethodName(
              { accessToken, companyId: original.company },
              original.id,
              original.key,
              original.body,
              original.supersedes,
            )
          : (await correctPaymentMethodName(
              { accessToken, companyId: original.company },
              original.id,
              original.key,
              original.body,
            ),
            null);
      if (live.current.frame !== original.frame || !live.current.allowed || !live.current.enabled) {
        setStatus('blocked');
        return;
      }
      setIntent(null);
      setDraft(null);
      if (proposed) {
        setQueued({ frame: original.frame, receipt: proposed });
        setStatus('pending');
      } else {
        setStatus('saved');
        await onReload().catch(() => undefined);
      }
    } catch (e) {
      if (e instanceof ApiError) setRequestId(e.requestId);
      const unknown = !(e instanceof ApiError) || e.status === undefined || e.status >= 500;
      if (unknown) setStatus('uncertain');
      else if (wasUncertain)
        setStatus('blocked'); // An authorization failure on retry does not resolve an earlier unknown outcome.
      else {
        setIntent(null);
        if (
          e.status === 401 ||
          e.status === 403 ||
          ['AUTH_SESSION_CHANGED', 'AUTH_SESSION_REVOKED', 'IDEMPOTENCY_CONFLICT'].includes(e.code)
        )
          setStatus('blocked');
        else if (e.fieldErrors.some((v) => v.code === 'APPROVAL_REQUIRED')) {
          setNeedsApproval(true);
          setStatus('approval');
        } else if (e.code === 'VERSION_CONFLICT') setStatus('conflict');
        else if (original.operation === 'proposal' && e.status === 409) setStatus('error');
        else if (e.status === 409) setStatus('conflict');
        else setStatus('error');
      }
    } finally {
      inFlight.current = false;
    }
  }
  if (!enabled) return null;
  if (
    !allowed ||
    !sameBoundary ||
    (queued && queued.frame !== frame) ||
    (draft && draft.frame !== frame)
  )
    return intent || draft || queued ? <Notice kind="error">{t.blocked}</Notice> : null;
  if (queued)
    return (
      <Notice>
        <p>{t.queued}</p>
        <p>
          {queued.receipt.document_no} — {queued.receipt.status}
        </p>
        {canReadApproval ? (
          <Link
            className="button-link secondary-link"
            href={{ pathname: `/approvals/${queued.receipt.approval_request_id}` }}
          >
            {t.openApproval}
          </Link>
        ) : (
          <p>{t.approvalRead}</p>
        )}
      </Notice>
    );
  if (!draft)
    return (
      <>
        {status === 'saved' ? <p role="status">{t.saved}</p> : null}
        <button
          type="button"
          disabled={!record || busy}
          onClick={() => {
            if (!record || busy) return;
            setDraft({
              frame,
              id: record.id,
              version: record.version_no,
              name: record.name,
              comment: '',
              confirmed: false,
            });
            setStatus('idle');
            setRequestId(undefined);
            setParent('');
            setNeedsApproval(false);
          }}
        >
          {t.edit}
        </button>
      </>
    );
  return (
    <form
      aria-label={t.edit}
      className="stack"
      aria-busy={status === 'saving'}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p>{t.help}</p>
      <label>
        {t.name}
        <input
          required
          maxLength={96}
          value={draft.name}
          disabled={held || status === 'approval' || status === 'blocked'}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
      </label>
      <label>
        {t.reason}
        <textarea
          required
          maxLength={2000}
          value={draft.comment}
          disabled={held || status === 'approval' || status === 'blocked'}
          onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
        />
      </label>
      <label>
        <input
          type="checkbox"
          required
          checked={draft.confirmed}
          disabled={held || status === 'approval' || status === 'blocked'}
          onChange={(e) => setDraft({ ...draft, confirmed: e.target.checked })}
        />
        {t.confirm}
      </label>
      {needsApproval && !held ? (
        <label>
          {t.supersedes}
          <input value={parent} maxLength={36} onChange={(e) => setParent(e.target.value)} />
        </label>
      ) : null}
      {status === 'saving' ? <p role="status">{t.saving}</p> : null}
      {['uncertain', 'approval', 'blocked', 'invalid', 'error'].some((v) => v === status) ? (
        <Notice kind="error">
          {status === 'uncertain'
            ? t.unknown
            : status === 'approval'
              ? t.approval
              : status === 'blocked'
                ? t.blocked
                : status === 'invalid'
                  ? t.invalid
                  : needsApproval
                    ? t.proposalError
                    : t.error}
        </Notice>
      ) : null}
      {(status === 'conflict' || stale) && !held ? (
        <Notice kind="error">{t.conflict}</Notice>
      ) : null}
      {requestId ? (
        <p>
          {t.request}: {requestId}
        </p>
      ) : null}
      {(status === 'conflict' || stale) && !held && !intent ? (
        <IconButton
          icon="refresh"
          label={t.refresh}
          disabled={busy}
          onClick={() => {
            if (inFlight.current) return;
            inFlight.current = true;
            void (async () => {
              try {
                await onReload();
                setDraft(null);
                setStatus('idle');
              } catch {
                setStatus('conflict');
              } finally {
                inFlight.current = false;
              }
            })();
          }}
        />
      ) : null}
      {needsApproval && !held ? (
        <button type="button" disabled={busy || stale} onClick={() => void submit(true)}>
          {t.propose}
        </button>
      ) : null}
      <button
        type="submit"
        disabled={
          status === 'saving' ||
          ['conflict', 'approval', 'blocked'].includes(status) ||
          (needsApproval && status !== 'uncertain') ||
          (stale && status !== 'uncertain') ||
          (busy && status !== 'uncertain')
        }
      >
        {status === 'uncertain' ? t.retry : t.save}
      </button>
      <button
        type="button"
        disabled={held}
        onClick={() => {
          setDraft(null);
          setStatus('idle');
          setIntent(null);
        }}
      >
        {t.cancel}
      </button>
    </form>
  );
}
