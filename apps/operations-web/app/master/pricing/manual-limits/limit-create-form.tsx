'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useLocale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import { formatSalesDecimal } from '../../../sales/orders/sales-decimal';
import { LimitErrorSummary, limitError, type LimitFeedback } from './limit-feedback';
import { useLimitMessages } from './limit-i18n';
import type {
  LimitScope,
  LimitTargets,
  LimitRecord,
  LimitRequest,
  LimitCreateInput,
} from './limit-types';
import styles from './limit-workspace.module.css';
import { IconButton } from '../../../components/tidy';

export function LimitCreateForm({
  allowed,
  request,
  onSaved,
}: {
  allowed: LimitScope[];
  request: LimitRequest;
  onSaved: (row: LimitRecord) => void;
}) {
  const m = useLimitMessages(),
    [scope, setScope] = useState<LimitScope | ''>('');
  return (
    <section className="card">
      <h2>{m.create}</h2>
      <div className="field">
        <label htmlFor="limit-scope">{m.scope}</label>
        <select
          id="limit-scope"
          value={scope}
          onChange={(event) => setScope(event.target.value as LimitScope | '')}
        >
          <option value="">{m.chooseScope}</option>
          {allowed.map((type) => (
            <option value={type} key={type}>
              {m.scopeNames[type]}
            </option>
          ))}
        </select>
      </div>
      {scope ? <TargetForm key={scope} scope={scope} request={request} onSaved={onSaved} /> : null}
    </section>
  );
}
function TargetForm({
  scope,
  request,
  onSaved,
}: {
  scope: LimitScope;
  request: LimitRequest;
  onSaved: (row: LimitRecord) => void;
}) {
  const { profile } = useSession();
  const m = useLimitMessages(),
    { locale, formatDateTime } = useLocale();
  const [search, setSearch] = useState(''),
    [appliedSearch, setAppliedSearch] = useState(''),
    [cursor, setCursor] = useState<string | null>(null),
    [picked, setPicked] = useState<LimitTargets['items'][number] | null>(null);
  const [amount, setAmount] = useState(''),
    [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [reason, setReason] = useState(''),
    [preview, setPreview] = useState<LimitCreateInput | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<LimitFeedback | null>(null);
  const targets = useQuery({
    queryKey: [
      'limit-targets',
      profile?.user.id,
      profile?.session.id,
      profile?.session.context,
      profile?.permissions,
      profile?.effective_scopes,
      scope,
      appliedSearch,
      cursor,
    ],
    retry: false,
    queryFn: async () => {
      const query = new URLSearchParams({ scope_type: scope, search: appliedSearch });
      if (cursor) query.set('cursor', cursor);
      return (await request<LimitTargets>('/api/v1/sales-manual-limit-targets?' + query.toString()))
        .data;
    },
  });
  function review() {
    const errors: { id: string; label: string }[] = [];
    const money = amount.trim().replace(',', '.');
    if (!picked) errors.push({ id: 'limit-target', label: m.invalidTarget });
    if (!/^(0|[1-9]\d{0,16})(?:\.\d{1,2})?$/.test(money))
      errors.push({ id: 'limit-amount', label: m.invalidAmount });
    const start = new Date(from),
      end = to ? new Date(to) : null;
    if (!from || !Number.isFinite(start.getTime()))
      errors.push({ id: 'limit-from', label: m.invalidFrom });
    if (end && (!Number.isFinite(end.getTime()) || end <= start))
      errors.push({ id: 'limit-to', label: m.invalidTo });
    if (!reason.trim() || reason.trim().length > 1000)
      errors.push({ id: 'limit-reason', label: m.invalidReason });
    if (errors.length) {
      setError({ text: errors.map((field) => field.label).join(' '), fields: errors });
      return;
    }
    const [whole, fraction = ''] = money.split('.');
    setPreview({
      scope_type: scope,
      scope_id: picked!.id,
      allowance_amount: whole + '.' + fraction.padEnd(2, '0'),
      effective_from: start.toISOString(),
      effective_to: end?.toISOString() ?? null,
      reason: reason.trim(),
    });
    setError(null);
  }
  async function save() {
    if (!preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      const data = (
        await request<LimitRecord>('/api/v1/sales-manual-limits', { method: 'POST', body: preview })
      ).data;
      setPreview(null);
      setAmount('');
      setFrom('');
      setTo('');
      setReason('');
      onSaved(data);
    } catch (error) {
      setError(limitError(error, m));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={styles.stack}>
      <form
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (appliedSearch === search.trim() && cursor === null) void targets.refetch();
          setAppliedSearch(search.trim());
          setCursor(null);
          setPicked(null);
        }}
      >
        <div className="field">
          <label htmlFor="limit-target-search">{m.search}</label>
          <input
            id="limit-target-search"
            maxLength={160}
            value={search}
            disabled={Boolean(preview) || busy}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={targets.isFetching || Boolean(preview) || busy}>
          {m.find}
        </Button>
      </form>
      {targets.fetchStatus === 'paused' ? (
        <Notice kind="error">{m.offline}</Notice>
      ) : targets.isError ? (
        <Notice kind="error">{limitError(targets.error, m).text}</Notice>
      ) : null}
      <form
        className={styles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          review();
        }}
      >
        <fieldset disabled={busy || Boolean(preview)}>
          <legend>{m.scopeNames[scope]}</legend>
          <div className="field">
            <label htmlFor="limit-target">{m.target}</label>
            <select
              id="limit-target"
              aria-invalid={
                error?.fields?.some((field) => field.id === 'limit-target') || undefined
              }
              value={picked?.id ?? ''}
              disabled={targets.isFetching}
              onChange={(event) =>
                setPicked(
                  targets.data?.items.find((item) => item.id === event.target.value) ?? null,
                )
              }
            >
              <option value="">{m.chooseTarget}</option>
              {picked && !targets.data?.items.some((row) => row.id === picked.id) ? (
                <option value={picked.id}>
                  {picked.name} ({picked.code})
                </option>
              ) : null}
              {targets.data?.items.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name} ({item.code})
                </option>
              ))}
            </select>
          </div>
          {targets.isSuccess && !targets.data.items.length ? (
            <p role="status">{m.targetEmpty}</p>
          ) : null}
          {targets.data?.next_cursor ? (
            <Button type="button" onClick={() => setCursor(targets.data.next_cursor)}>
              {m.more}
            </Button>
          ) : null}
          {cursor ? (
            <IconButton icon="back" label={m.previous} onClick={() => setCursor(null)} />
          ) : null}
          <div className="field">
            <label htmlFor="limit-amount">{m.amount}</label>
            <input
              id="limit-amount"
              inputMode="decimal"
              value={amount}
              aria-invalid={
                error?.fields?.some((field) => field.id === 'limit-amount') || undefined
              }
              onChange={(event) => setAmount(event.target.value)}
              aria-describedby="limit-amount-hint"
            />
            <p className="tip-text" id="limit-amount-hint">
              {m.amountHint}
            </p>
          </div>
          <div className="field">
            <label htmlFor="limit-from">{m.from}</label>
            <input
              id="limit-from"
              type="datetime-local"
              step={1}
              value={from}
              aria-invalid={error?.fields?.some((field) => field.id === 'limit-from') || undefined}
              onChange={(event) => setFrom(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="limit-to">{m.to}</label>
            <input
              id="limit-to"
              type="datetime-local"
              step={1}
              value={to}
              aria-invalid={error?.fields?.some((field) => field.id === 'limit-to') || undefined}
              onChange={(event) => setTo(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="limit-reason">{m.reason}</label>
            <textarea
              id="limit-reason"
              maxLength={1000}
              value={reason}
              aria-invalid={
                error?.fields?.some((field) => field.id === 'limit-reason') || undefined
              }
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={!targets.isSuccess}>
            {m.review}
          </Button>
        </fieldset>
      </form>
      <LimitErrorSummary error={error} />
      {preview ? (
        <section className={styles.preview} aria-label={m.summary}>
          <h3>{m.summary}</h3>
          <dl className={styles.facts}>
            <div>
              <dt>{m.target}</dt>
              <dd>
                {m.scopeNames[scope]} · {picked?.name}
              </dd>
            </div>
            <div>
              <dt>{m.amount}</dt>
              <dd>{formatSalesDecimal(preview.allowance_amount, locale)}</dd>
            </div>
            <div>
              <dt>{m.from}</dt>
              <dd>{formatDateTime(preview.effective_from, 'medium')}</dd>
            </div>
            <div>
              <dt>{m.to}</dt>
              <dd>
                {preview.effective_to ? formatDateTime(preview.effective_to, 'medium') : m.noEnd}
              </dd>
            </div>
            <div>
              <dt>{m.reason}</dt>
              <dd>{preview.reason}</dd>
            </div>
          </dl>
          <Notice>{m.draftNotice}</Notice>
          <div className={styles.actions}>
            <Button type="button" disabled={busy} onClick={() => void save()}>
              {m.save}
            </Button>
            <Button type="button" disabled={busy} onClick={() => setPreview(null)}>
              {m.back}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
