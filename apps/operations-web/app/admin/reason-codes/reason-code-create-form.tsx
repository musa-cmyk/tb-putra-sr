'use client';
import { useRef, useState } from 'react';
import type { components } from '@tbpsr/api-client/src/generated.js';
import { Notice } from '@tbpsr/ui';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { reasonMessages } from './reason-code-i18n';
import { Fold } from '../../components/tidy';
type Body = components['schemas']['ReasonCodeCreateRequest'];
type Created = components['schemas']['ReasonCodeCreated'];
type Queued = components['schemas']['ReasonCodeCreationQueued'];
type Intent = Readonly<{
  key: string;
  kind: 'create' | 'proposal';
  body: Readonly<Body & { supersedes_approval_request_id?: string | null }>;
}>;
const empty = { module: '', code: '', name: '', requires_note: '', requires_attachment: '' };
type State =
  | 'idle'
  | 'pending'
  | 'unknown'
  | 'success'
  | 'queued'
  | 'proposalError'
  | 'validation'
  | 'createError'
  | 'duplicate'
  | 'approval'
  | 'forbidden';
export function ReasonCodeCreateForm({ onCreated }: { onCreated: (record: Created) => void }) {
  const { accessToken, profile } = useSession();
  const { locale } = useLocale();
  const t = reasonMessages[locale];
  const [draft, setDraft] = useState(empty);
  const [intent, setIntent] = useState<Intent | null>(null);
  const [state, setState] = useState<State>('idle');
  const [created, setCreated] = useState<Created | null>(null);
  const [queued, setQueued] = useState<Queued | null>(null);
  const [predecessor, setPredecessor] = useState('');
  const [request, setRequest] = useState<string>();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const pending = useRef(false);
  const allowed = Boolean(
    accessToken &&
    profile?.session.context.company_id &&
    profile.permissions.includes('admin.reason_code.read') &&
    profile.permissions.includes('admin.reason_code.create'),
  );
  const locked =
    state === 'pending' || state === 'unknown' || state === 'success' || state === 'queued';
  async function submit(kind: 'create' | 'proposal' = 'create') {
    if (
      !allowed ||
      pending.current ||
      state === 'success' ||
      state === 'queued' ||
      state === 'forbidden'
    )
      return;
    if (
      !intent &&
      predecessor.trim() &&
      (kind !== 'proposal' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          predecessor.trim(),
        ))
    ) {
      setState('proposalError');
      return;
    }
    if (
      !intent &&
      (!draft.module.trim() ||
        !draft.code.trim() ||
        !draft.name.trim() ||
        !['yes', 'no'].includes(draft.requires_note) ||
        !['yes', 'no'].includes(draft.requires_attachment))
    ) {
      setState('validation');
      return;
    }
    const command =
      intent ??
      Object.freeze({
        key: crypto.randomUUID(),
        kind,
        body: Object.freeze({
          module: draft.module.normalize('NFC').trim(),
          code: draft.code.normalize('NFC').trim(),
          name: draft.name.normalize('NFC').trim(),
          requires_note: draft.requires_note === 'yes',
          requires_attachment: draft.requires_attachment === 'yes',
          ...(kind === 'proposal'
            ? { supersedes_approval_request_id: predecessor.trim().toLowerCase() || null }
            : {}),
        }),
      });
    setIntent(command);
    setState('pending');
    setRequest(undefined);
    pending.current = true;
    let receipt: Created | null = null;
    let proposal: Queued | null = null;
    try {
      const result = await apiRequest<Created | Queued>(
        command.kind === 'proposal'
          ? '/api/v1/reason-codes/creation-requests'
          : '/api/v1/reason-codes',
        {
          accessToken: accessToken!,
          companyId: profile!.session.context.company_id,
          method: 'POST',
          idempotent: true,
          idempotencyKey: command.key,
          body: command.body,
        },
      );
      if (command.kind === 'proposal') {
        const data = result.data;
        const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
        if (
          !data ||
          !('approval_request_id' in data) ||
          !uuid.test(data.approval_request_id) ||
          !uuid.test(data.reason_code_id) ||
          data.status !== 'PENDING' ||
          data.version_no !== 1 ||
          typeof data.document_no !== 'string' ||
          !data.document_no.length ||
          data.document_no.length > 96
        )
          throw new Error('Invalid proposal receipt');
        proposal = data;
      } else {
        if (!result.data || !('id' in result.data)) throw new Error('Invalid creation receipt');
        receipt = result.data;
        if (
          !receipt ||
          typeof receipt.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            receipt.id,
          ) ||
          receipt.version_no !== 1 ||
          receipt.module !== command.body.module ||
          receipt.code !== command.body.code
        )
          throw new Error('Invalid creation receipt');
      }
    } catch (error) {
      if (error instanceof ApiError && /^[\w-]{1,96}$/.test(error.requestId ?? ''))
        setRequest(error.requestId);
      if (!(error instanceof ApiError) || error.status === undefined || error.status >= 500) {
        setState('unknown');
        return;
      }
      setIntent(null);
      setState(
        [401, 403].includes(error.status)
          ? 'forbidden'
          : error.fieldErrors.some((f) => f.code === 'APPROVAL_REQUIRED')
            ? 'approval'
            : error.fieldErrors.some((f) => f.field === 'code' && f.code === 'NOT_AVAILABLE')
              ? 'duplicate'
              : command.kind === 'proposal'
                ? 'proposalError'
                : 'createError',
      );
      return;
    } finally {
      pending.current = false;
    }
    if (proposal) {
      setQueued(proposal);
      setState('queued');
      return;
    }
    if (!receipt) return;
    setCreated(receipt);
    setState('success');
    try {
      onCreated(receipt);
    } catch {
      setRefreshFailed(true);
    }
  }
  if (!allowed) return null;
  if (state === 'forbidden')
    return (
      <Notice kind="error">
        <span>{t.forbidden}</span>
      </Notice>
    );
  return (
    <Fold title={t.createTitle}>
      <p id="reason-create-help" className="muted">
        {t.createHelp}
      </p>
      <form
        aria-label={t.createForm}
        aria-describedby="reason-create-help"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={locked} className="form-grid">
          {(
            [
              ['module', t.module, 48],
              ['code', t.code, 48],
              ['name', t.name, 120],
            ] as const
          ).map(([key, label, max]) => (
            <div className="field" key={key}>
              <label htmlFor={`reason-create-${key}`}>{label}</label>
              <input
                id={`reason-create-${key}`}
                required
                maxLength={max}
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </div>
          ))}
          {(
            [
              ['requires_note', t.note],
              ['requires_attachment', t.attachment],
            ] as const
          ).map(([key, label]) => (
            <div className="field" key={key}>
              <label htmlFor={`reason-create-${key}`}>{label}</label>
              <select
                id={`reason-create-${key}`}
                required
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              >
                <option value="">{t.choose}</option>
                <option value="yes">{t.yes}</option>
                <option value="no">{t.no}</option>
              </select>
            </div>
          ))}
          <div className="field">
            <label htmlFor="reason-predecessor">{t.predecessor}</label>
            <input
              id="reason-predecessor"
              maxLength={36}
              value={predecessor}
              aria-describedby="reason-predecessor-help"
              onChange={(e) => setPredecessor(e.target.value)}
            />
            <p id="reason-predecessor-help" className="tip-text">
              {t.predecessorHelp}
            </p>
          </div>
        </fieldset>
        <div className="page-actions">
          {state !== 'success' && state !== 'queued' ? (
            <button type="submit" disabled={state === 'pending'}>
              {state === 'pending' ? t.pending : state === 'unknown' ? t.retrySame : t.create}
            </button>
          ) : null}
          {!locked ? (
            <button type="button" className="secondary" onClick={() => void submit('proposal')}>
              {t.propose}
            </button>
          ) : null}
        </div>
        {state === 'unknown' ? (
          <Notice>
            <span role="status">{t.unknown}</span>
          </Notice>
        ) : null}
        {(
          ['validation', 'createError', 'duplicate', 'approval', 'proposalError'] as State[]
        ).includes(state) ? (
          <Notice kind="error">
            <span>
              {
                t[
                  state as 'validation' | 'createError' | 'duplicate' | 'approval' | 'proposalError'
                ]
              }
            </span>
          </Notice>
        ) : null}
        {request ? (
          <p>
            {t.request}: {request}
          </p>
        ) : null}
        {state === 'success' && created ? (
          <Notice>
            <span role="status">
              {t.created}: {created.module}/{created.code} ({t.version} {created.version_no})
            </span>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setCreated(null);
                setIntent(null);
                setDraft(empty);
                setState('idle');
                setRequest(undefined);
                setRefreshFailed(false);
                setPredecessor('');
              }}
            >
              {t.another}
            </button>
          </Notice>
        ) : null}
        {state === 'queued' && queued ? (
          <Notice>
            <p>
              {t.queued}: {queued.document_no}
            </p>
            <p>{t.queuedHelp}</p>
            {profile?.permissions.includes('approval.request.read') ? (
              <a href={`/approvals/${encodeURIComponent(queued.approval_request_id)}`}>
                {t.openApproval}
              </a>
            ) : null}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setQueued(null);
                setIntent(null);
                setDraft(empty);
                setPredecessor('');
                setState('idle');
                setRequest(undefined);
              }}
            >
              {t.another}
            </button>
          </Notice>
        ) : null}
        {refreshFailed ? <Notice>{t.refreshError}</Notice> : null}
      </form>
    </Fold>
  );
}
