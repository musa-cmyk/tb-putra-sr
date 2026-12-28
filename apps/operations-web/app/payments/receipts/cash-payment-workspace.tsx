'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Notice, StatusBadge } from '@tbpsr/ui';
import { ApiError } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { CancelDraftPanel } from './cancel-draft-panel';
import { cashPaymentMessages } from './cash-payment-i18n';
import type { LinkedInvoice } from './invoice-from-link';
import { CASH_METHOD_CODE } from '../../pos/quick-cash';
import {
  createCashDraft,
  readCashDraft,
  postCashDraft,
  tenderInput,
  validateDetail,
  validPost,
  uncertain,
  paymentScope,
  type CashDraftBody,
  type CashDraftReceipt,
  type PostBody,
  type Intent,
} from './cash-payment-api';
import { HeaderActions, IconButton, IconLink, PageHelp } from '../../components/tidy';
import { rupiah } from '../../finance/receivables/receivables-model';
type Command<T> = { intent: Intent<T>; context: string; uncertain: boolean };
function useFrame(enabled: boolean) {
  const s = useSession(),
    context = s.profile?.session.context;
  const frame = JSON.stringify([
    s.profile?.user.id,
    s.profile?.session,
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
  return {
    ...s,
    context,
    contextKey: JSON.stringify(context),
    frame,
    live,
    mounted,
    authenticated: Boolean(s.status === 'authenticated' && s.accessToken && context?.company_id),
    boundary: { accessToken: s.accessToken!, companyId: context?.company_id ?? '' },
  };
}
function frozen<T>(body: T): Readonly<T> {
  const copy = JSON.parse(JSON.stringify(body)) as T;
  function lock(v: unknown) {
    if (v && typeof v === 'object') {
      Object.values(v).forEach(lock);
      Object.freeze(v);
    }
  }
  lock(copy);
  return copy;
}
function draftInput(v: {
  invoice: string;
  method: string;
  amount: string;
  tender: string;
  reference: string;
}): CashDraftBody | null {
  const amounts = tenderInput(v.amount, v.tender);
  if (
    !amounts ||
    !v.invoice.trim() ||
    v.invoice !== v.invoice.trim() ||
    v.invoice.length > 64 ||
    !v.method.trim() ||
    v.method !== v.method.trim() ||
    v.method.length > 32 ||
    v.reference.length > 160
  )
    return null;
  return {
    invoice_document_no: v.invoice,
    payment_method_code: v.method,
    ...amounts,
    reference_no: v.reference || null,
  };
}
const noInvoice: LinkedInvoice = { invoice: '', amount: '' };
export function CashPaymentCreate({
  enabled = false,
  linked = noInvoice,
}: {
  enabled?: boolean;
  linked?: LinkedInvoice;
}) {
  const { profile } = useSession();
  return (
    <CreateForm
      key={JSON.stringify([profile?.user.id, profile?.session.context.company_id])}
      enabled={enabled}
      linked={linked}
    />
  );
}
function CreateForm({ enabled, linked }: { enabled: boolean; linked: LinkedInvoice }) {
  const f = useFrame(enabled),
    { locale } = useLocale(),
    t = cashPaymentMessages[locale];
  const [draft, setDraft] = useState({
    context: f.contextKey,
    invoice: linked.invoice,
    method: linked.invoice ? CASH_METHOD_CODE : '',
    amount: linked.amount,
    tender: '',
    reference: '',
  });
  const [command, setCommand] = useState<Command<CashDraftBody> | null>(null),
    [phase, setPhase] = useState('idle');
  const [receipt, setReceipt] = useState<CashDraftReceipt | null>(null),
    [trace, setTrace] = useState('');
  const pending = useRef(false);
  const can = Boolean(
    f.authenticated &&
    f.context?.branch_id &&
    f.context.counter_id &&
    f.profile?.permissions.includes('payment.receipt.create') &&
    paymentScope(f.context, f.profile.effective_scopes),
  );
  const held = Boolean(
    command &&
    command.context !== f.contextKey &&
    (command.uncertain || phase === 'pending' || phase === 'success'),
  );
  const visible = can && !held && draft.context === f.contextKey,
    locked = pending.current || Boolean(command?.uncertain) || phase === 'success';
  const values = visible
    ? draft
    : { context: f.contextKey, invoice: '', method: '', amount: '', tender: '', reference: '' };
  async function submit() {
    if (!enabled || !can || held || pending.current || phase === 'success') return;
    const input = draftInput(values);
    if (!input) {
      setPhase('invalid');
      return;
    }
    const next =
      command &&
      command.context === f.contextKey &&
      (command.uncertain || JSON.stringify(command.intent.body) === JSON.stringify(input))
        ? command
        : {
            context: f.contextKey,
            uncertain: false,
            intent: { key: crypto.randomUUID(), body: frozen(input) },
          };
    setCommand(next);
    pending.current = true;
    setPhase('pending');
    setTrace('');
    const frame = f.frame;
    try {
      const result = await createCashDraft(f.boundary, next.intent);
      if (!f.mounted.current) return;
      const d = validateDetail(result.data);
      if (
        f.live.current !== frame ||
        !d ||
        d.status !== 'DRAFT' ||
        d.permitted_actions.length ||
        d.branch_id !== f.context!.branch_id ||
        d.counter_id !== f.context!.counter_id ||
        d.invoice.document_no !== next.intent.body.invoice_document_no ||
        d.method.code !== next.intent.body.payment_method_code ||
        d.total_amount !== next.intent.body.amount ||
        d.draft_post_intent.cash_tenders[0]!.tendered_amount !== next.intent.body.tendered_amount ||
        d.draft_post_intent.cash_tenders[0]!.change_amount !== next.intent.body.change_amount
      ) {
        setCommand({ ...next, uncertain: true });
        setPhase('unknown');
        return;
      }
      setReceipt(d);
      setPhase('success');
    } catch (error) {
      if (!f.mounted.current) return;
      const unknown = next.uncertain || f.live.current !== frame || uncertain(error);
      setCommand({ ...next, uncertain: unknown });
      setPhase(unknown ? 'unknown' : 'error');
      if (f.live.current === frame && error instanceof ApiError)
        setTrace(withErrorTrace('', error));
    } finally {
      pending.current = false;
    }
  }
  return (
    <section className="card stack">
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      {!can ? <Notice kind="error">{t.forbidden}</Notice> : null}
      {held ? <Notice>{t.held}</Notice> : null}
      <PageHelp>{t.coverage}</PageHelp>
      <form
        aria-label={t.form}
        aria-busy={phase === 'pending'}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="form-grid"
      >
        {(['invoice', 'method', 'amount', 'tender', 'reference'] as const).map((field) => (
          <div className="field" key={field}>
            <label htmlFor={`cash-payment-${field}`}>{t[field]}</label>
            <input
              id={`cash-payment-${field}`}
              value={values[field]}
              required={field !== 'reference'}
              maxLength={
                field === 'reference'
                  ? 160
                  : field === 'invoice'
                    ? 64
                    : field === 'method'
                      ? 32
                      : 20
              }
              inputMode={field === 'amount' || field === 'tender' ? 'decimal' : undefined}
              aria-describedby="cash-payment-help"
              disabled={!enabled || !can || locked || held}
              onChange={(e) => {
                if (!enabled || !can || locked || held) return;
                setDraft({ ...values, context: f.contextKey, [field]: e.target.value });
                setPhase('idle');
                setTrace('');
              }}
            />
          </div>
        ))}
        <p id="cash-payment-help" className="sr-only">
          {t.help}
        </p>
        <p>
          {t.change}:{' '}
          <output aria-label={t.change}>
            {tenderInput(values.amount, values.tender)?.change_amount ?? '—'}
          </output>
        </p>
        <button
          type="submit"
          disabled={!enabled || !can || held || phase === 'pending' || phase === 'success'}
        >
          {command?.uncertain ? t.retry : t.create}
        </button>
      </form>
      {phase === 'pending' ? <p role="status">{t.pending}</p> : null}
      {can && !held && ['invalid', 'unknown', 'error'].includes(phase) ? (
        <Notice kind="error">
          <p>
            {phase === 'invalid' ? t.invalid : phase === 'unknown' ? t.unknown : t.error} {trace}
          </p>
        </Notice>
      ) : null}
      {receipt && can && !held && phase === 'success' ? (
        <Notice>
          <p role="status">{t.saved}</p>
          {f.profile?.permissions.includes('payment.receipt.read') ? (
            <Link
              className="button-link secondary-link"
              href={{ pathname: `/payments/receipts/${receipt.id}` }}
            >
              {t.open}
            </Link>
          ) : (
            <p>{t.forbidden}</p>
          )}
        </Notice>
      ) : null}
    </section>
  );
}
const policy = {
  retry: false,
  retryOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  gcTime: 0,
} as const;
export function CashPaymentDetail({ id, enabled = false }: { id: string; enabled?: boolean }) {
  const { profile } = useSession();
  return (
    <Detail
      key={JSON.stringify([id, profile?.user.id, profile?.session.context.company_id])}
      id={id}
      enabled={enabled}
    />
  );
}
function Detail({ id, enabled }: { id: string; enabled: boolean }) {
  const f = useFrame(enabled),
    { locale } = useLocale(),
    t = cashPaymentMessages[locale];
  const canRead = Boolean(
    f.authenticated && f.profile?.permissions.includes('payment.receipt.read'),
  );
  const active = enabled && canRead;
  const query = useQuery({
    queryKey: ['cash-receipt', id, f.frame],
    enabled: active,
    queryFn: () => readCashDraft(f.boundary, id),
    ...policy,
  });
  const candidate = active && !query.isFetching && !query.isError ? query.data?.data : undefined;
  const data =
    candidate &&
    paymentScope(
      {
        company_id: f.boundary.companyId,
        branch_id: candidate.branch_id,
        counter_id: candidate.counter_id,
      },
      f.profile?.effective_scopes ?? [],
    )
      ? candidate
      : undefined;
  const [confirmed, setConfirmed] = useState(false),
    [phase, setPhase] = useState('idle'),
    [trace, setTrace] = useState('');
  const [command, setCommand] = useState<(Command<PostBody> & { origin: CashDraftReceipt }) | null>(
    null,
  );
  const pending = useRef(false);
  const held = Boolean(command && command.context !== f.contextKey);
  const canPost = Boolean(
    data &&
    f.profile?.permissions.includes('payment.receipt.post') &&
    f.context?.branch_id === data.branch_id &&
    f.context.counter_id === data.counter_id &&
    (data.permitted_actions.includes('post') || command?.uncertain) &&
    ['DRAFT', 'PENDING_VERIFICATION'].includes(data.status),
  );
  async function submit() {
    if (
      !active ||
      !data ||
      !canPost ||
      !confirmed ||
      held ||
      pending.current ||
      phase === 'success'
    )
      return;
    const next =
      command &&
      command.context === f.contextKey &&
      (command.uncertain ||
        JSON.stringify(command.intent.body) === JSON.stringify(data.draft_post_intent))
        ? command
        : {
            context: f.contextKey,
            uncertain: false,
            origin: data,
            intent: { key: crypto.randomUUID(), body: frozen(data.draft_post_intent) },
          };
    setCommand(next);
    pending.current = true;
    setPhase('pending');
    setTrace('');
    const frame = f.frame;
    try {
      const result = await postCashDraft(f.boundary, id, next.intent);
      if (!f.mounted.current) return;
      if (f.live.current !== frame || !validPost(result.data, next.origin)) {
        setCommand({ ...next, uncertain: true });
        setPhase('unknown');
        return;
      }
      setPhase('success');
      void query.refetch();
    } catch (error) {
      if (!f.mounted.current) return;
      const unknown = next.uncertain || f.live.current !== frame || uncertain(error);
      setCommand({ ...next, uncertain: unknown });
      setPhase(unknown ? 'unknown' : 'error');
      if (f.live.current === frame && error instanceof ApiError)
        setTrace(withErrorTrace('', error));
    } finally {
      pending.current = false;
    }
  }
  const status =
    data?.status === 'DRAFT'
      ? t.draft
      : data?.status === 'POSTED'
        ? t.postedStatus
        : data?.status === 'REVERSED'
          ? t.reversed
          : data?.status === 'FAILED'
            ? t.failedStatus
            : t.pendingStatus;
  return (
    <section className="stack">
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      {!canRead ? <Notice kind="error">{t.forbidden}</Notice> : null}
      <PageHelp>{t.coverage}</PageHelp>
      {active && query.isFetching ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {active && (query.isError || (!query.isFetching && query.data && !data)) ? (
        <Notice kind="error">
          <p>
            {t.error} {query.error instanceof ApiError ? withErrorTrace('', query.error) : ''}
          </p>
        </Notice>
      ) : null}
      <HeaderActions>
        <IconLink icon="back" label={t.list} href={{ pathname: '/payments/receipts' }} />
        <IconButton
          icon="refresh"
          label={t.refresh}
          disabled={!active || query.isFetching || phase === 'pending'}
          onClick={() => void query.refetch()}
        />
      </HeaderActions>
      {held ? <Notice>{t.held}</Notice> : null}
      {data ? (
        <div className="card stack">
          <dl>
            <div>
              <dt>{t.number}</dt>
              <dd>{data.document_no}</dd>
            </div>
            <div>
              <dt>{t.invoice}</dt>
              <dd>{data.invoice.document_no}</dd>
            </div>
            <div>
              <dt>{t.method}</dt>
              <dd>{data.method.name}</dd>
            </div>
            <div>
              <dt>{t.status}</dt>
              <dd>
                <StatusBadge status={data.status}>{status}</StatusBadge>
              </dd>
            </div>
            <div>
              <dt>{t.amount}</dt>
              <dd>{rupiah(data.total_amount, locale)}</dd>
            </div>
            <div>
              <dt>{t.tender}</dt>
              <dd>{rupiah(data.draft_post_intent.cash_tenders[0]!.tendered_amount, locale)}</dd>
            </div>
            <div>
              <dt>{t.change}</dt>
              <dd>{rupiah(data.draft_post_intent.cash_tenders[0]!.change_amount, locale)}</dd>
            </div>
            <div>
              <dt>{t.reference}</dt>
              <dd>{data.reference_no ?? '—'}</dd>
            </div>
          </dl>
          {data.status === 'POSTED' || data.status === 'REVERSED' ? null : (
            <form
              className="action-row"
              aria-label={t.post}
              aria-busy={phase === 'pending'}
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <label className="inline-check" data-tip={t.verification}>
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={!canPost || held || phase === 'pending' || phase === 'success'}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                {t.check}
              </label>
              <button
                type="submit"
                disabled={
                  !canPost || !confirmed || held || phase === 'pending' || phase === 'success'
                }
              >
                {command?.uncertain ? t.retry : t.post}
              </button>
            </form>
          )}
          {!canPost && data.status === 'DRAFT' ? <Notice>{t.notReady}</Notice> : null}
          {phase !== 'pending' && phase !== 'success' && !command?.uncertain ? (
            <CancelDraftPanel receipt={data} onCancelled={() => void query.refetch()} />
          ) : null}
        </div>
      ) : null}
      {active && !held && phase === 'pending' ? <p role="status">{t.pending}</p> : null}
      {active && !held && (phase === 'unknown' || phase === 'error') ? (
        <Notice kind="error">
          <p>
            {phase === 'unknown' ? t.unknown : t.error} {trace}
          </p>
        </Notice>
      ) : null}
      {active && !held && phase === 'success' ? (
        <Notice>
          <p role="status">{t.posted}</p>
        </Notice>
      ) : null}
    </section>
  );
}
