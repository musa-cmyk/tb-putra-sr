'use client';

import { useEffect, useRef, useState } from 'react';
import { Notice } from '@tbpsr/ui';
import { ApiError } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useLocale } from '../../lib/i18n';
import { usePlaceNames } from '../../lib/place-names';
import { Quantity } from '../../components/quantity';
import { useSession } from '../../providers';
import {
  cashOpeningScope,
  openCashSession,
  openingAmount,
  openingReceipt,
  type CashOpeningIntent,
  type CashOpeningReceipt,
} from './cash-session-api';
import { cashOpeningMessages } from './cash-session-i18n';

type Phase =
  | 'idle'
  | 'pending'
  | 'unknown'
  | 'invalid'
  | 'approval'
  | 'forbidden'
  | 'conflict'
  | 'missing'
  | 'error'
  | 'success';
type Command = {
  intent: CashOpeningIntent;
  context: string;
  branch: string;
  counter: string;
  user: string;
  uncertain: boolean;
};

// No environment, URL or storage switch. The source page passes false explicitly.
export function CashSessionOpenForm({ enabled = false }: { enabled?: boolean }) {
  const { profile } = useSession();
  const principal = JSON.stringify([profile?.session.context.company_id, profile?.user.id]);
  return <OpeningForm key={principal} enabled={enabled} />;
}

function OpeningForm({ enabled }: { enabled: boolean }) {
  const { accessToken, profile, status } = useSession();
  const { locale } = useLocale();
  const t = cashOpeningMessages[locale];
  const names = usePlaceNames(enabled);
  const context = profile?.session.context;
  const contextKey = JSON.stringify(context);
  const frame = JSON.stringify([
    profile?.session,
    profile?.permissions,
    profile?.effective_scopes,
    enabled,
    status,
  ]);
  const currentFrame = useRef(frame);
  currentFrame.current = frame;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [draft, setDraft] = useState({ context: contextKey, amount: '' });
  const [command, setCommand] = useState<Command | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [receipt, setReceipt] = useState<CashOpeningReceipt | null>(null);
  const [trace, setTrace] = useState('');
  const pending = useRef(false);
  const canOpen = Boolean(
    status === 'authenticated' &&
    accessToken &&
    context?.company_id &&
    context.branch_id &&
    context.counter_id &&
    profile?.permissions.includes('cash.session.open') &&
    cashOpeningScope(context, profile.effective_scopes),
  );
  const sameContext = !command || command.context === contextKey;
  const heldContext =
    !sameContext && (Boolean(command?.uncertain) || phase === 'pending' || phase === 'success');
  const showResult = sameContext && canOpen;
  const amount = draft.context === contextKey ? draft.amount : '';
  const locked = pending.current || Boolean(command?.uncertain) || phase === 'success';
  const message = phase === 'idle' || phase === 'pending' || phase === 'success' ? '' : t[phase];

  async function submit() {
    if (!enabled || !canOpen || pending.current || phase === 'success' || heldContext) return;
    const normalized = openingAmount(amount);
    if (normalized === null) {
      setPhase('invalid');
      return;
    }
    const next: Command =
      command &&
      sameContext &&
      (command.uncertain || command.intent.body.opening_amount === normalized)
        ? command
        : {
            intent: Object.freeze({
              key: crypto.randomUUID(),
              body: Object.freeze({ counter_id: context!.counter_id!, opening_amount: normalized }),
            }),
            context: contextKey,
            branch: context!.branch_id!,
            counter: context!.counter_id!,
            user: profile!.user.id,
            uncertain: false,
          };
    setCommand(next);
    pending.current = true;
    setPhase('pending');
    setTrace('');
    const requestFrame = frame;
    try {
      const result = await openCashSession(
        { accessToken: accessToken!, companyId: context!.company_id },
        next.intent,
      );
      if (!mounted.current) return;
      const valid = openingReceipt(result.data, {
        ...next,
        amount: next.intent.body.opening_amount,
      });
      if (currentFrame.current !== requestFrame || !valid) {
        setCommand({ ...next, uncertain: true });
        setPhase('unknown');
        return;
      }
      setReceipt(valid);
      setPhase('success');
    } catch (error) {
      if (!mounted.current) return;
      const approval =
        error instanceof ApiError &&
        error.fieldErrors.some(
          (f) => f.field === 'opening_amount' && f.code === 'APPROVAL_REQUIRED',
        );
      // STATE_CONFLICT can also mean an original idempotency claim is still in progress.
      const definitive =
        error instanceof ApiError &&
        error.code !== 'AUTH_SESSION_CHANGED' &&
        (error.status !== 409 || approval) &&
        error.status !== undefined &&
        [400, 401, 403, 404, 409, 422].includes(error.status);
      if (currentFrame.current !== requestFrame || next.uncertain || !definitive) {
        setCommand({ ...next, uncertain: true });
        setPhase(
          currentFrame.current === requestFrame &&
            error instanceof ApiError &&
            error.status === 409 &&
            !approval
            ? 'conflict'
            : 'unknown',
        );
      } else {
        setPhase(
          approval
            ? 'approval'
            : error.status === 401 || error.status === 403
              ? 'forbidden'
              : error.status === 404
                ? 'missing'
                : error.status === 409
                  ? 'conflict'
                  : 'error',
        );
      }
      if (currentFrame.current === requestFrame && error instanceof ApiError) {
        setTrace(withErrorTrace('', error));
      }
    } finally {
      pending.current = false;
    }
  }

  return (
    <section className="card stack">
      {!enabled ? (
        <Notice>
          <span role="status">{t.inactive}</span>
        </Notice>
      ) : null}
      {!canOpen ? (
        <Notice kind="error">
          <span role="alert">{t.context}</span>
        </Notice>
      ) : null}
      {heldContext || (command && !canOpen) ? (
        <Notice>
          <span role="status">{t.changed}</span>
        </Notice>
      ) : null}
      <form
        aria-label={t.form}
        aria-busy={phase === 'pending'}
        className="form-grid"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <dl className="wide">
          <div>
            <dt>{t.branch}</dt>
            <dd>{names.branch(context?.branch_id) ?? '—'}</dd>
          </div>
          <div>
            <dt>{t.counter}</dt>
            <dd>{names.counter(context?.counter_id) ?? '—'}</dd>
          </div>
        </dl>
        <div className="field">
          <label htmlFor="cash-opening-amount">{t.amount}</label>
          <input
            id="cash-opening-amount"
            inputMode="decimal"
            required
            maxLength={20}
            aria-describedby="cash-opening-help"
            aria-invalid={phase === 'invalid' && sameContext}
            disabled={!enabled || !canOpen || locked || heldContext}
            value={heldContext ? '' : amount}
            onChange={(event) => {
              if (!enabled || !canOpen || locked || heldContext) return;
              setDraft({ context: contextKey, amount: event.target.value });
              setPhase('idle');
              setTrace('');
            }}
          />
          <p id="cash-opening-help" className="tip-text">
            {t.help}
          </p>
        </div>
        {phase !== 'success' ? (
          <button
            type="submit"
            disabled={!enabled || !canOpen || phase === 'pending' || heldContext}
          >
            {phase === 'pending' ? t.pending : command?.uncertain ? t.retry : t.submit}
          </button>
        ) : null}
        {showResult && message ? (
          <Notice kind={phase === 'unknown' ? 'info' : 'error'}>
            <span role={phase === 'unknown' ? 'status' : 'alert'}>{message}</span>
          </Notice>
        ) : null}
        {showResult && command?.uncertain && phase === 'conflict' ? (
          <Notice>
            <span role="status">{t.unknown}</span>
          </Notice>
        ) : null}
        {showResult && trace ? <p className="mono">{trace}</p> : null}
        {showResult && phase === 'success' && receipt ? (
          <Notice>
            <p role="status">
              {t.success}: {receipt.document_no}
            </p>
            <p>
              {t.amount}: <Quantity value={receipt.opening_amount} />
            </p>
            <p>{t.receiptHelp}</p>
          </Notice>
        ) : null}
      </form>
    </section>
  );
}
