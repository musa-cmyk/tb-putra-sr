'use client';
import { useEffect, useRef, useState } from 'react';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import type { OrganizationContext, OrganizationKind, OrganizationRecord } from './organization-api';
import { organizationDeactivateMessages } from './organization-deactivate-i18n';
import { IconButton } from '../../components/tidy';
type Queued = components['schemas']['OrganizationDeactivationQueued'];
type Intent = Readonly<{
  key: string;
  body: Readonly<{ comment: string; expected_version: number }>;
}>;
type Status =
  | 'idle'
  | 'pending'
  | 'unknown'
  | 'dependencies'
  | 'unverified'
  | 'conflict'
  | 'denied'
  | 'error'
  | 'queued';
export function OrganizationDeactivateForm({
  context,
  kind,
  record,
  permissions,
  disabled = false,
  onBlockingChange,
  onReload,
}: {
  context: OrganizationContext;
  kind: OrganizationKind;
  record: OrganizationRecord;
  permissions: string[];
  disabled?: boolean;
  onBlockingChange: (v: boolean) => void;
  onReload: () => Promise<OrganizationRecord | undefined>;
}) {
  const { locale } = useLocale(),
    t = organizationDeactivateMessages[locale];
  const [comment, setComment] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [version, setVersion] = useState(record.version_no);
  const [status, setStatus] = useState<Status>('idle'),
    [intent, setIntent] = useState<Intent | null>(null),
    [receipt, setReceipt] = useState<Queued | null>(null),
    [requestId, setRequestId] = useState<string>();
  const busy = useRef(false),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const locked = ['pending', 'unknown', 'queued', 'denied'].includes(status),
    stale = record.version_no > version;
  useEffect(() => {
    onBlockingChange(status === 'pending' || status === 'unknown');
    return () => onBlockingChange(false);
  }, [status, onBlockingChange]);
  async function submit() {
    if (
      disabled ||
      busy.current ||
      !permissions.includes(`admin.${kind}.deactivate`) ||
      status === 'queued' ||
      status === 'denied' ||
      (status !== 'unknown' &&
        (!record.active || stale || status === 'conflict' || !confirmed || !comment.trim()))
    )
      return;
    const command =
      intent ??
      Object.freeze({
        key: crypto.randomUUID(),
        body: Object.freeze({
          comment: comment.normalize('NFC').trim(),
          expected_version: version,
        }),
      });
    setIntent(command);
    busy.current = true;
    setStatus('pending');
    setRequestId(undefined);
    try {
      const resource = {
        branch: 'branches',
        warehouse: 'warehouses',
        counter: 'counters',
      } as const;
      const { data } = await apiRequest<Queued>(
        `/api/v1/${resource[kind]}/${encodeURIComponent(record.id)}/deactivate`,
        {
          ...context,
          method: 'POST',
          body: command.body,
          expectedVersion: command.body.expected_version,
          idempotencyKey: command.key,
          idempotent: true,
        },
      );
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (
        !data ||
        data.organization_id !== record.id ||
        !uuid.test(data.approval_request_id) ||
        data.status !== 'PENDING' ||
        data.version_no !== 1 ||
        typeof data.document_no !== 'string' ||
        !data.document_no.length ||
        data.document_no.length > 64
      )
        throw new Error('Invalid admission receipt');
      if (mounted.current) {
        setReceipt(data);
        setStatus('queued');
      }
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && /^[\w-]{1,96}$/.test(error.requestId ?? ''))
        setRequestId(error.requestId);
      if (
        error instanceof ApiError &&
        ([401, 403].includes(error.status ?? 0) ||
          ['AUTH_SESSION_CHANGED', 'AUTH_SESSION_REVOKED', 'IDEMPOTENCY_CONFLICT'].includes(
            error.code,
          ))
      ) {
        setIntent(null);
        setStatus('denied');
      } else if (
        error instanceof ApiError &&
        error.code === 'DEPENDENCY_UNAVAILABLE' &&
        error.fieldErrors.some(
          (f) => f.field === 'dependencies' && f.code === 'DEACTIVATION_UNKNOWN',
        )
      ) {
        setIntent(null);
        setStatus('unverified');
      } else if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500)
        setStatus('unknown');
      else {
        setIntent(null);
        setStatus(
          error.code === 'VERSION_CONFLICT'
            ? 'conflict'
            : error.fieldErrors.some(
                  (f) => f.field === 'dependencies' && f.code === 'ACTIVE_DEPENDENCIES',
                )
              ? 'dependencies'
              : 'error',
        );
      }
    } finally {
      busy.current = false;
    }
  }
  async function reload() {
    if (disabled || busy.current || locked) return;
    busy.current = true;
    try {
      const r = await onReload();
      if (!r || r.id !== record.id || !Number.isInteger(r.version_no) || r.version_no < version)
        throw new Error();
      if (mounted.current) {
        setVersion(r.version_no);
        setConfirmed(false);
        setIntent(null);
        setStatus(r.active ? 'idle' : 'denied');
      }
    } catch {
      if (mounted.current) setStatus('error');
    } finally {
      busy.current = false;
    }
  }
  if (!permissions.includes(`admin.${kind}.deactivate`)) return null;
  if (!record.active && status !== 'queued') return <p role="status">{t.inactive}</p>;
  return (
    <section className="card stack">
      <h3>{t.title}</h3>
      <p id="org-deactivate-help">{t.help}</p>
      <p>
        {record.code} — {record.name} ({t.version} {version})
      </p>
      <form
        aria-label={t.title}
        aria-describedby="org-deactivate-help"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={disabled || locked}>
          <div className="field">
            <label htmlFor="org-deactivate-comment">{t.comment}</label>
            <textarea
              id="org-deactivate-comment"
              required
              maxLength={2000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
          <label>
            <input
              type="checkbox"
              required
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {t.confirm}
          </label>
        </fieldset>
        {status !== 'queued' ? (
          <button
            type="submit"
            disabled={
              disabled ||
              status === 'pending' ||
              status === 'denied' ||
              (status !== 'unknown' &&
                (stale || status === 'conflict' || !confirmed || !comment.trim()))
            }
          >
            {status === 'pending' ? t.pending : status === 'unknown' ? t.retry : t.submit}
          </button>
        ) : null}
        {status === 'unknown' ? <p role="status">{t.unknown}</p> : null}
        {(['dependencies', 'unverified', 'denied', 'error'] as Status[]).includes(status) ? (
          <p role="alert">{t[status as 'dependencies' | 'unverified' | 'denied' | 'error']}</p>
        ) : null}
        {status === 'conflict' || (stale && !locked) ? (
          <>
            <p role="alert">{t.conflict}</p>
            <IconButton
              icon="refresh"
              label={t.reload}
              disabled={disabled}
              onClick={() => void reload()}
            />
          </>
        ) : null}
        {requestId ? (
          <p>
            {t.request}: {requestId}
          </p>
        ) : null}
        {receipt ? (
          <div role="status">
            <p>
              {t.queued}: {receipt.document_no}
            </p>
            <p>{t.queuedHelp}</p>
            {permissions.includes('approval.request.read') ? (
              <a href={`/approvals/${encodeURIComponent(receipt.approval_request_id)}`}>{t.open}</a>
            ) : null}
          </div>
        ) : null}
      </form>
    </section>
  );
}
