'use client';
import { useEffect, useRef, useState } from 'react';
import { Notice } from '@tbpsr/ui';
import { ApiError } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { organizationMessages } from './organization-i18n';
import {
  updateOrganizationName,
  type OrganizationContext,
  type OrganizationKind,
  type OrganizationNameIntent,
  type OrganizationRecord,
} from './organization-api';

type Status = 'idle' | 'saving' | 'uncertain' | 'conflict' | 'approval' | 'blocked' | 'error';
export function OrganizationNameEditor({
  context,
  kind,
  record,
  onSaved,
  onBlockingChange,
  onReload,
}: {
  context: OrganizationContext;
  kind: OrganizationKind;
  record: OrganizationRecord;
  onSaved: () => void;
  onBlockingChange: (blocked: boolean) => void;
  onReload: () => Promise<OrganizationRecord | undefined>;
}) {
  const { locale } = useLocale();
  const text = organizationMessages[locale];
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(record.name);
  const [comment, setComment] = useState('');
  const [version, setVersion] = useState(record.version_no);
  const [intent, setIntent] = useState<OrganizationNameIntent | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [requestId, setRequestId] = useState<string>();
  const [reloadError, setReloadError] = useState(false);
  const inFlight = useRef(false);
  const locked = status === 'saving' || status === 'uncertain';
  // A just-reloaded snapshot can precede the parent cache notification. Older
  // props must not invalidate it; a newer server version still blocks a new intent.
  const stale = record.version_no > version;
  useEffect(() => {
    onBlockingChange(locked);
    return () => onBlockingChange(false);
  }, [locked, onBlockingChange]);

  async function submit() {
    if (
      inFlight.current ||
      ['approval', 'blocked', 'conflict'].includes(status) ||
      (stale && status !== 'uncertain')
    )
      return;
    inFlight.current = true;
    onBlockingChange(true);
    const original = intent ?? Object.freeze({ name, comment, expected_version: version });
    setIntent(original);
    setStatus('saving');
    setRequestId(undefined);
    let confirmed = false;
    try {
      const result = await updateOrganizationName(context, kind, record.id, original);
      if (
        result.id.toLowerCase() !== record.id.toLowerCase() ||
        !Number.isInteger(result.version_no) ||
        result.version_no <= original.expected_version
      )
        throw new ApiError('REQUEST_FAILED', 'Command receipt could not be verified');
      setStatus('idle');
      setIntent(null);
      setEditing(false);
      confirmed = true;
    } catch (error) {
      if (error instanceof ApiError) setRequestId(error.requestId);
      if (
        error instanceof ApiError &&
        (error.status === 401 ||
          error.status === 403 ||
          [
            'FORBIDDEN',
            'SCOPE_FORBIDDEN',
            'AUTH_SESSION_CHANGED',
            'AUTH_SESSION_REVOKED',
            'IDEMPOTENCY_CONFLICT',
          ].includes(error.code))
      ) {
        setIntent(null);
        setStatus('blocked');
      } else if (
        !(error instanceof ApiError) ||
        error.status === undefined ||
        error.status >= 500
      ) {
        setStatus('uncertain'); // do not rebuild the original payload/version on retry
      } else {
        setIntent(null);
        if (error.code === 'VERSION_CONFLICT') setStatus('conflict');
        else if (error.fieldErrors.some((field) => field.code === 'APPROVAL_REQUIRED'))
          setStatus('approval');
        else setStatus('error');
      }
    } finally {
      inFlight.current = false;
    }
    if (confirmed) {
      onBlockingChange(false);
      onSaved();
    }
  }
  async function reload() {
    if (inFlight.current) return;
    inFlight.current = true;
    setReloadError(false);
    try {
      const latest = await onReload();
      if (
        latest &&
        latest.id.toLowerCase() === record.id.toLowerCase() &&
        Number.isInteger(latest.version_no) &&
        latest.version_no > 0
      ) {
        setVersion(latest.version_no);
        setIntent(null);
        setStatus('idle');
      } else throw new Error('Reloaded resource could not be verified');
    } catch {
      setReloadError(true);
    } finally {
      // keep the conflict/stale gate closed
      inFlight.current = false;
    }
  }
  if (!editing)
    return (
      <button
        type="button"
        onClick={() => {
          setEditing(true);
          setName(record.name);
          setComment('');
          setVersion(record.version_no);
          setIntent(null);
          setStatus('idle');
          setReloadError(false);
        }}
      >
        {text.editName}
      </button>
    );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      aria-label={text.editName}
    >
      <p className="tip-text">{text.nameHelp}</p>
      {kind === 'branch' ? <p>{text.publicNameHint}</p> : null}
      <div className="field">
        <label htmlFor="organization-edit-name">{text.name}</label>
        <input
          id="organization-edit-name"
          required
          maxLength={kind === 'counter' ? 96 : 160}
          value={name}
          disabled={locked || status === 'approval' || status === 'blocked'}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="organization-edit-comment">{text.changeReason}</label>
        <textarea
          id="organization-edit-comment"
          required
          maxLength={2000}
          value={comment}
          disabled={locked || status === 'approval' || status === 'blocked'}
          onChange={(event) => setComment(event.target.value)}
        />
      </div>
      {status === 'saving' ? <p role="status">{text.savingName}</p> : null}
      {status === 'uncertain' ? <Notice kind="error">{text.unknownName}</Notice> : null}
      {status === 'conflict' || (stale && !locked) ? (
        <Notice kind="error">{text.versionConflict}</Notice>
      ) : null}
      {status === 'approval' ? <Notice kind="error">{text.approvalName}</Notice> : null}
      {status === 'blocked' ? <Notice kind="error">{text.nameBlocked}</Notice> : null}
      {status === 'error' ? <Notice kind="error">{text.nameError}</Notice> : null}
      {reloadError ? <Notice kind="error">{text.nameError}</Notice> : null}
      {requestId ? (
        <p>
          {text.requestId}: {requestId}
        </p>
      ) : null}
      {(status === 'conflict' || stale) && !locked ? (
        <button
          type="button"
          onClick={() => {
            void reload();
          }}
        >
          {text.loadLatest}
        </button>
      ) : null}
      <button
        type="submit"
        disabled={
          status === 'saving' ||
          ['approval', 'blocked', 'conflict'].includes(status) ||
          (stale && status !== 'uncertain')
        }
      >
        {status === 'uncertain' ? text.retryOriginal : text.saveName}
      </button>
      <button type="button" disabled={locked} onClick={() => setEditing(false)}>
        {text.cancelName}
      </button>
    </form>
  );
}
