'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useSession } from '../../../providers';
import { useLocale } from '../../../lib/i18n';
import { ApiError } from '../../../lib/api';
import { withErrorTrace } from '../../../lib/error-feedback';
import { cashContextMessages } from './cash-context-i18n';
import {
  globalMasterScope,
  listCashMethods,
  listCashCounters,
  readCashMethod,
  readCashCounter,
  eligibleMethod,
  emptyCashWindow,
  cashWindowBody,
  proposeCashContext,
  cashQueuedSchema,
  uncertainCashProposal,
  type CashMethod,
  type CashCounter,
  type CashContextBody,
  type CashContextQueued,
} from './cash-context-api';
import { IconButton, PageHelp } from '../../../components/tidy';
type Choice = { id: string; code: string; name: string; version_no: number };
const choiceKey = (v: Choice) => `${v.id}:${v.version_no}`;
function MetadataPicker<T extends Choice>({
  kind,
  frame,
  enabled,
  locked,
  selected,
  onChange,
  read,
  allowed,
}: {
  kind: 'method' | 'counter';
  frame: string;
  enabled: boolean;
  locked: boolean;
  selected: T | null;
  onChange: (v: T | null) => void;
  read: (search: string, cursor: string | null) => Promise<{ items: T[]; next: string | null }>;
  allowed: (v: T) => boolean;
}) {
  const { locale } = useLocale(),
    t = cashContextMessages[locale];
  const [search, setSearch] = useState(''),
    [submitted, setSubmitted] = useState<string | null>(null),
    [cursors, setCursors] = useState<Array<string | null>>([null]),
    [invalid, setInvalid] = useState(false),
    cursor = cursors.at(-1) ?? null;
  const query = useQuery({
    queryKey: ['cash-context-metadata', kind, frame, submitted, cursor],
    queryFn: () => read(submitted!, cursor),
    enabled: enabled && submitted !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  const busy = query.isFetching,
    items = enabled && query.isSuccess && !busy ? query.data.items : [],
    retained =
      enabled && selected && !items.some((v) => choiceKey(v) === choiceKey(selected))
        ? [selected]
        : [],
    options = [...retained, ...items];
  function find() {
    if (!enabled || locked || busy) return;
    const value = search.trim();
    setInvalid(value.length > 160);
    if (value.length <= 160) {
      setSubmitted(value);
      setCursors([null]);
      if (value === submitted && cursor === null) void query.refetch();
    }
  }
  return (
    <fieldset className="filter-form picker" aria-busy={enabled && busy}>
      <legend>{kind === 'method' ? t.method : t.counter}</legend>
      <label>
        {kind === 'method' ? t.searchMethod : t.searchCounter}
        <input
          type="search"
          maxLength={160}
          value={enabled ? search : ''}
          disabled={!enabled || locked}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              find();
            }
          }}
        />
      </label>
      <IconButton
        icon="search"
        label={kind === 'method' ? t.findMethod : t.findCounter}
        disabled={!enabled || locked || busy}
        onClick={find}
      />
      {invalid ? <Notice kind="error">{t.searchInvalid}</Notice> : null}
      {enabled && busy ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {enabled && query.isError ? (
        <Notice kind="error">
          <span>{t.readError}</span>{' '}
          {withErrorTrace('', query.error instanceof ApiError ? query.error : {})}
          <button type="button" disabled={locked || busy} onClick={() => void query.refetch()}>
            {kind === 'method' ? t.retryMethod : t.retryCounter}
          </button>
        </Notice>
      ) : null}
      {enabled && !busy && query.isSuccess && !items.length ? <p>{t.empty}</p> : null}
      <label>
        {kind === 'method' ? t.method : t.counter}
        <select
          value={enabled && selected ? choiceKey(selected) : ''}
          disabled={!enabled || locked || busy || !query.isSuccess}
          onChange={(e) => {
            if (!enabled || locked || busy || !query.isSuccess) return;
            if (!e.target.value) {
              onChange(null);
              return;
            }
            const row = options.find((v) => choiceKey(v) === e.target.value);
            if (row && allowed(row)) onChange(row);
          }}
        >
          <option value="">{t.pick}</option>
          {options.map((v) => (
            <option key={choiceKey(v)} value={choiceKey(v)} disabled={!allowed(v)}>
              {v.code} — {v.name} ({t.version} {v.version_no})
              {allowed(v) ? '' : ` — ${t.unsupported}`}
            </option>
          ))}
        </select>
      </label>
      <div className="page-actions">
        <IconButton
          icon="back"
          label={kind === 'method' ? t.previousMethod : t.previousCounter}
          disabled={!enabled || locked || busy || cursors.length < 2}
          onClick={() => setCursors(cursors.slice(0, -1))}
        />
        <IconButton
          icon="next"
          label={kind === 'method' ? t.nextMethod : t.nextCounter}
          disabled={!enabled || locked || busy || !query.isSuccess || !query.data.next}
          onClick={() => {
            if (query.data?.next) setCursors([...cursors, query.data.next]);
          }}
        />
      </div>
    </fieldset>
  );
}
type Command = {
  key: string;
  methodId: string;
  body: Readonly<CashContextBody>;
  origin: string;
  uncertain: boolean;
};
type Phase =
  | 'idle'
  | 'invalid'
  | 'checking'
  | 'pending'
  | 'unknown'
  | 'success'
  | 'stale'
  | 'readError'
  | 'error'
  | 'forbidden';
export function CashContextForm({ enabled = false }: { enabled?: boolean }) {
  const s = useSession(),
    { locale } = useLocale(),
    t = cashContextMessages[locale],
    context = s.profile?.session.context;
  const origin = JSON.stringify([s.profile?.user.id, s.profile?.session.id, context]),
    frame = JSON.stringify([
      origin,
      s.profile?.session.version_no,
      s.profile?.permissions,
      s.profile?.roles,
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
  const pending = useRef(false);
  const [method, setMethod] = useState<CashMethod | null>(null),
    [counter, setCounter] = useState<CashCounter | null>(null),
    [window, setWindow] = useState({ ...emptyCashWindow }),
    [draftOrigin, setDraftOrigin] = useState(origin),
    [command, setCommand] = useState<Command | null>(null),
    [phase, setPhase] = useState<Phase>('idle'),
    [receipt, setReceipt] = useState<CashContextQueued | null>(null),
    [trace, setTrace] = useState(''),
    [deniedFrame, setDeniedFrame] = useState<string | null>(null);
  const authorized = Boolean(
      s.status === 'authenticated' &&
      s.accessToken &&
      context?.branch_id &&
      s.profile &&
      ['master.payment_method.update', 'master.payment_method.read', 'admin.counter.read'].every(
        (p) => s.profile!.permissions.includes(p),
      ) &&
      globalMasterScope(context, s.profile.effective_scopes) &&
      deniedFrame !== frame,
    ),
    can = enabled && authorized;
  const held = Boolean(
      command && command.origin !== origin && (command.uncertain || phase === 'pending'),
    ),
    visible = can && draftOrigin === origin && !held,
    locked = ['checking', 'pending', 'unknown', 'success'].includes(phase),
    values = visible ? window : emptyCashWindow;
  const boundary = { accessToken: s.accessToken!, companyId: context?.company_id ?? '' };
  async function metadataRead<T>(request: Promise<T>): Promise<T> {
    try {
      return await request;
    } catch (error) {
      if (
        live.current === frame &&
        error instanceof ApiError &&
        [401, 403].includes(error.status ?? 0)
      ) {
        setDeniedFrame(frame);
        setTrace(withErrorTrace('', error));
      }
      throw error;
    }
  }
  const counterAllowed = (v: CashCounter) =>
    Boolean(
      context &&
      v.branch_id === context.branch_id &&
      globalMasterScope(
        {
          ...context,
          branch_id: v.branch_id,
          counter_id: v.id,
          warehouse_id: v.default_warehouse_id,
        },
        s.profile!.effective_scopes,
      ),
    );
  function edit<K extends keyof typeof emptyCashWindow>(
    key: K,
    value: (typeof emptyCashWindow)[K],
  ) {
    if (!visible || locked || pending.current) return;
    setWindow((w) => ({ ...w, [key]: value }));
    setPhase('idle');
    setTrace('');
  }
  async function submit() {
    if (!visible || !can || held || pending.current || phase === 'success') return;
    let current = command?.uncertain ? command : null,
      posted = Boolean(current);
    const authority = frame;
    if (
      !current &&
      (!method ||
        !counter ||
        !eligibleMethod(method) ||
        !counterAllowed(counter) ||
        !cashWindowBody(window, method, counter))
    ) {
      setPhase('invalid');
      return;
    }
    pending.current = true;
    setTrace('');
    setPhase(current ? 'pending' : 'checking');
    try {
      if (!current) {
        const [m, c] = await Promise.all([
          readCashMethod(boundary, method!.id),
          readCashCounter(boundary, context!.branch_id!, counter!.id),
        ]);
        if (!mounted.current) return;
        if (live.current !== authority)
          throw new ApiError('AUTH_SESSION_CHANGED', 'Context changed before proposal');
        if (m.version_no !== method!.version_no || !eligibleMethod(m) || !counterAllowed(c))
          throw new ApiError(
            'VERSION_CONFLICT',
            'Reselect current canonical metadata',
            undefined,
            409,
          );
        const body = cashWindowBody(window, m, c);
        if (!body)
          throw new ApiError('VALIDATION_FAILED', 'Invalid CASH configuration', undefined, 422);
        current = { key: crypto.randomUUID(), methodId: m.id, body, origin, uncertain: false };
        setCommand(current);
      }
      if (current.origin !== origin) return;
      posted = true;
      setPhase('pending');
      const result = await proposeCashContext(boundary, current),
        parsed = cashQueuedSchema.safeParse(result.data);
      if (!mounted.current) return;
      if (live.current !== authority || !parsed.success) {
        setCommand({ ...current, uncertain: true });
        setPhase('unknown');
        return;
      }
      setReceipt(parsed.data);
      setPhase('success');
    } catch (error) {
      if (!mounted.current) return;
      if (
        error instanceof ApiError &&
        [401, 403].includes(error.status ?? 0) &&
        live.current === authority
      )
        setDeniedFrame(authority);
      if (
        posted &&
        current &&
        (current.uncertain || live.current !== authority || uncertainCashProposal(error))
      ) {
        setCommand({ ...current, uncertain: true });
        setPhase('unknown');
      } else {
        setCommand(null);
        const denied = error instanceof ApiError && [401, 403].includes(error.status ?? 0);
        if (denied && live.current === authority) setDeniedFrame(authority);
        setPhase(
          denied
            ? 'forbidden'
            : error instanceof ApiError && error.status === 409
              ? 'stale'
              : posted
                ? 'error'
                : 'readError',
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
        : phase === 'stale'
          ? t.stale
          : phase === 'readError'
            ? t.readError
            : phase === 'error'
              ? t.error
              : null;
  return (
    <section className="card stack">
      {!enabled ? <Notice>{t.inactive}</Notice> : null}
      <PageHelp>{t.help}</PageHelp>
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
              setMethod(null);
              setCounter(null);
              setWindow({ ...emptyCashWindow });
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
        aria-busy={phase === 'checking' || phase === 'pending'}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <MetadataPicker
          key={frame + 'method'}
          kind="method"
          frame={frame}
          enabled={visible}
          locked={locked}
          selected={method}
          onChange={(v) => {
            if (!visible || locked) return;
            setMethod(v);
            setPhase('idle');
          }}
          read={(q, c) => metadataRead(listCashMethods(boundary, q, c))}
          allowed={eligibleMethod}
        />
        <MetadataPicker
          key={frame + 'counter'}
          kind="counter"
          frame={frame}
          enabled={visible}
          locked={locked}
          selected={counter}
          onChange={(v) => {
            if (!visible || locked) return;
            setCounter(v);
            setPhase('idle');
          }}
          read={(q, c) => metadataRead(listCashCounters(boundary, context!.branch_id!, q, c))}
          allowed={counterAllowed}
        />
        <label>
          {t.from}
          <input
            required
            type="datetime-local"
            value={values.from}
            disabled={!visible || locked}
            aria-invalid={phase === 'invalid'}
            onChange={(e) => edit('from', e.target.value)}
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
            onChange={(e) => edit('until', e.target.value)}
          />
        </label>
        <label className="inline-check">
          <input
            type="checkbox"
            checked={values.noEnd}
            disabled={!visible || locked}
            onChange={(e) => edit('noEnd', e.target.checked)}
          />
          {t.noEnd}
        </label>
        <button disabled={!visible || locked} type="submit">
          {t.submit}
        </button>
      </form>
      {visible && (phase === 'checking' || phase === 'pending') ? (
        <p role="status">{t.pending}</p>
      ) : null}
      {visible && feedback ? (
        <Notice kind="error">
          <span>{feedback}</span>
          {trace ? <p>{trace}</p> : null}
        </Notice>
      ) : null}
      {visible && phase === 'unknown' ? (
        <button type="button" disabled={pending.current} onClick={() => void submit()}>
          {t.retry}
        </button>
      ) : null}
      {visible && phase === 'success' && receipt ? (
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
