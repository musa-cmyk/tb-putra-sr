'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Notice } from '@tbpsr/ui';
import { useSession } from '../../../providers';
import { useLocale } from '../../../lib/i18n';
import { ApiError } from '../../../lib/api';
import { withErrorTrace } from '../../../lib/error-feedback';
import { paymentScope } from '../../receipts/cash-payment-api';
import {
  emptySequenceDraft,
  sequenceDraftBody,
  NUMBERED_DOCUMENTS,
  proposeReceiptNumbering,
  queuedSchema,
  uncertainProposal,
  type SequenceDraft,
  type SequenceBody,
  type Queued,
} from './receipt-numbering-api';
import { numberingMessages } from './receipt-numbering-i18n';
import { PageHelp } from '../../../components/tidy';
type Command = { key: string; body: Readonly<SequenceBody>; origin: string; uncertain: boolean };
type Phase =
  'idle' | 'invalid' | 'pending' | 'unknown' | 'success' | 'conflict' | 'error' | 'forbidden';
export function ReceiptNumberingForm({ enabled = false }: { enabled?: boolean }) {
  const s = useSession(),
    { locale } = useLocale(),
    t = numberingMessages[locale],
    context = s.profile?.session.context;
  const origin = JSON.stringify([s.profile?.user.id, s.profile?.session.id, context]);
  const frame = JSON.stringify([
    origin,
    s.profile?.session.version_no,
    s.profile?.permissions,
    s.profile?.effective_scopes,
    s.status,
    enabled,
  ]);
  const live = useRef(frame);
  live.current = frame;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [draft, setDraft] = useState<SequenceDraft>({ ...emptySequenceDraft }),
    [draftOrigin, setDraftOrigin] = useState(origin),
    [command, setCommand] = useState<Command | null>(null),
    [phase, setPhase] = useState<Phase>('idle'),
    [receipt, setReceipt] = useState<Queued | null>(null),
    [trace, setTrace] = useState(''),
    [deniedFrame, setDeniedFrame] = useState<string | null>(null);
  const pending = useRef(false);
  const authorized = Boolean(
    s.status === 'authenticated' &&
    s.accessToken &&
    context?.branch_id &&
    s.profile?.permissions.includes('admin.document_sequence.create') &&
    paymentScope(
      { company_id: context.company_id, branch_id: context.branch_id, counter_id: null },
      s.profile.effective_scopes,
    ) &&
    deniedFrame !== frame,
  );
  const can = enabled && authorized;
  const held = Boolean(
    command && command.origin !== origin && (command.uncertain || phase === 'pending'),
  );
  const visible = can && draftOrigin === origin && !held,
    locked = phase === 'pending' || phase === 'unknown' || phase === 'success';
  const values = visible ? draft : emptySequenceDraft;
  function change<K extends keyof SequenceDraft>(key: K, value: SequenceDraft[K]) {
    if (!visible || locked || pending.current) return;
    setDraft((d) => ({ ...d, [key]: value }));
    setPhase('idle');
    setTrace('');
  }
  async function submit() {
    if (!can || !visible || held || pending.current || phase === 'success') return;
    const body = command?.uncertain ? command.body : sequenceDraftBody(draft, context!.branch_id!);
    if (!body) {
      setPhase('invalid');
      return;
    }
    const next = command?.uncertain
      ? command
      : { key: crypto.randomUUID(), body, origin, uncertain: false };
    if (next.origin !== origin) return;
    setCommand(next);
    setPhase('pending');
    setTrace('');
    pending.current = true;
    const authority = frame;
    try {
      const result = await proposeReceiptNumbering(
          { accessToken: s.accessToken!, companyId: context!.company_id },
          next,
        ),
        parsed = queuedSchema.safeParse(result.data);
      if (!mounted.current) return;
      if (live.current !== authority || !parsed.success) {
        setCommand({ ...next, uncertain: true });
        setPhase('unknown');
        return;
      }
      setReceipt(parsed.data);
      setPhase('success');
    } catch (error) {
      if (!mounted.current) return;
      const uncertain = next.uncertain || live.current !== authority || uncertainProposal(error);
      if (uncertain) {
        setCommand({ ...next, uncertain: true });
        setPhase('unknown');
      } else {
        setCommand(null);
        const forbidden = error instanceof ApiError && [401, 403].includes(error.status ?? 0);
        if (forbidden) setDeniedFrame(authority);
        setPhase(
          forbidden
            ? 'forbidden'
            : error instanceof ApiError && error.status === 409
              ? 'conflict'
              : 'error',
        );
      }
      if (live.current === authority && error instanceof ApiError)
        setTrace(withErrorTrace('', error));
    } finally {
      pending.current = false;
    }
  }
  const feedback =
    phase === 'invalid'
      ? t.validation
      : phase === 'unknown'
        ? t.unknown
        : phase === 'conflict'
          ? t.conflict
          : phase === 'error'
            ? t.error
            : phase === 'forbidden'
              ? t.forbidden
              : null;
  return (
    <section className="card stack">
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      <PageHelp>{t.scope}</PageHelp>
      <p id="receipt-numbering-syntax" className="muted">
        {t.syntax}
      </p>
      {!authorized ? (
        <Notice kind="error">
          <span>{t.forbidden}</span>
          {deniedFrame === frame && trace ? <p>{trace}</p> : null}
        </Notice>
      ) : null}
      {held ? <Notice>{t.held}</Notice> : null}
      {draftOrigin !== origin && !held ? (
        <Notice>
          {t.changed}{' '}
          <button
            type="button"
            disabled={!can || pending.current || Boolean(command?.uncertain)}
            onClick={() => {
              if (!can || pending.current || command?.uncertain) return;
              setDraft({ ...emptySequenceDraft });
              setDraftOrigin(origin);
              setCommand(null);
              setReceipt(null);
              setPhase('idle');
              setTrace('');
            }}
          >
            {t.reset}
          </button>
        </Notice>
      ) : null}
      <form
        className="form-grid"
        aria-label={t.form}
        aria-busy={phase === 'pending'}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label>
          {t.document}
          <select
            value={values.document}
            disabled={!visible || locked}
            onChange={(e) => change('document', e.target.value as SequenceDraft['document'])}
          >
            {NUMBERED_DOCUMENTS.map((code) => (
              <option key={code} value={code}>
                {t.documents[code]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t.template}
          <input
            required
            aria-describedby="receipt-numbering-syntax"
            value={values.template}
            maxLength={64}
            disabled={!visible || locked}
            aria-invalid={phase === 'invalid'}
            onChange={(e) => change('template', e.target.value)}
          />
        </label>
        <label>
          {t.period}
          <select
            required
            aria-describedby="receipt-numbering-syntax"
            value={values.period}
            disabled={!visible || locked}
            aria-invalid={phase === 'invalid'}
            onChange={(e) => change('period', e.target.value)}
          >
            <option value="">{t.choose}</option>
            <option value="NONE">{t.none}</option>
            <option value="YYYY">{t.year}</option>
            <option value="YYYYMM">{t.month}</option>
          </select>
        </label>
        <label>
          {t.from}
          <input
            required
            type="datetime-local"
            value={values.from}
            disabled={!visible || locked}
            aria-invalid={phase === 'invalid'}
            onChange={(e) => change('from', e.target.value)}
          />
        </label>
        <label>
          {t.until}
          <input
            required={!values.noEnd}
            type="datetime-local"
            value={values.until}
            disabled={!visible || locked || values.noEnd}
            aria-invalid={phase === 'invalid'}
            onChange={(e) => change('until', e.target.value)}
          />
        </label>
        <label className="inline-check">
          <input
            type="checkbox"
            checked={values.noEnd}
            disabled={!visible || locked}
            onChange={(e) => change('noEnd', e.target.checked)}
          />
          {t.noEnd}
        </label>
        <button type="submit" disabled={!visible || locked}>
          {t.submit}
        </button>
      </form>
      {phase === 'pending' && visible ? <p role="status">{t.pending}</p> : null}
      {feedback && visible ? (
        <Notice kind="error">
          <span>{feedback}</span>
          {trace ? <p>{trace}</p> : null}
        </Notice>
      ) : null}
      {phase === 'unknown' && visible ? (
        <button type="button" disabled={!visible || pending.current} onClick={() => void submit()}>
          {t.retry}
        </button>
      ) : null}
      {phase === 'success' && receipt && visible ? (
        <div role="status">
          <p>{t.saved}</p>
          <p>
            {t.number}: {receipt.document_no}
          </p>
          <p>{t.original}</p>
          {s.profile?.permissions.includes('approval.request.read') ? (
            <Link
              className="button-link secondary-link"
              href={{ pathname: `/approvals/${receipt.approval_request_id}` }}
            >
              {t.open}
            </Link>
          ) : (
            <p>{t.noRead}</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
