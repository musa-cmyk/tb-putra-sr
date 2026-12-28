'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../../../components/protected';
import { AppHeader } from '../../../components/app-header';
import { useSession } from '../../../providers';
import { apiRequest, ApiError } from '../../../lib/api';
import { useLocale } from '../../../lib/i18n';
import { formatSalesDecimal } from '../../../sales/orders/sales-decimal';
import { useLimitMessages } from './limit-i18n';
import { limitError, limitsNotEnabled } from './limit-feedback';
import { LimitCreateForm } from './limit-create-form';
import { LimitRequestForm } from './limit-request-form';
import type { LimitList, LimitRecord, LimitRequest, LimitScope, LimitView } from './limit-types';
import styles from './limit-workspace.module.css';
import { HeaderActions, IconButton, PageHelp } from '../../../components/tidy';

export function ManualLimitWorkspace() {
  const { profile } = useSession(),
    m = useLimitMessages();
  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow={m.section} title={m.title}>
        {profile?.permissions.includes('pricing.manual_limit.manage') ? (
          <>
            <PageHelp>{m.rule}</PageHelp>
            <LimitSession
              key={JSON.stringify([
                profile?.user.id,
                profile?.session.id,
                profile?.session.context,
                profile?.permissions,
                profile?.effective_scopes,
              ])}
            />
          </>
        ) : (
          <Notice kind="error">{m.forbidden}</Notice>
        )}
      </PageShell>
    </Protected>
  );
}
function LimitSession() {
  const { profile, accessToken } = useSession(),
    m = useLimitMessages(),
    { locale, formatDateTime } = useLocale();
  const [scope, setScope] = useState<LimitScope | ''>(''),
    [cursor, setCursor] = useState<string | null>(null),
    [saved, setSaved] = useState<LimitRecord | null>(null),
    [selected, setSelected] = useState<{ row: LimitView; active: boolean } | null>(null);
  const request: LimitRequest = (path, options = {}) =>
    apiRequest(path, {
      ...options,
      accessToken: accessToken!,
      companyId: profile!.session.context.company_id,
      ...(options.method === 'POST' ? { idempotent: true } : {}),
    });
  const query = useQuery({
    queryKey: [
      'manual-limit-list',
      profile!.session.id,
      profile!.session.context,
      profile!.permissions,
      profile!.effective_scopes,
      scope,
      cursor,
    ],
    enabled: Boolean(accessToken),
    retry: false,
    queryFn: async () => {
      const params = new URLSearchParams();
      if (scope) params.set('scope_type', scope);
      if (cursor) params.set('cursor', cursor);
      return (await request<LimitList>('/api/v1/sales-manual-limits?' + params.toString())).data;
    },
  });
  const denied =
    query.error instanceof ApiError && [401, 403, 404].includes(query.error.status ?? 0);
  const data = denied ? undefined : query.data;
  const canReadApproval = profile!.permissions.includes('approval.request.read');
  return (
    <div className={styles.stack}>
      {saved && !denied ? (
        <div role="status">
          <p>{m.saved}</p>
          <p>
            {m.scopeNames[saved.scope_type]} · {formatSalesDecimal(saved.allowance_amount, locale)}{' '}
            · {formatDateTime(saved.effective_from, 'medium')}
          </p>
          <details>
            <summary>{m.resource}</summary>
            <code>{saved.id}</code>
          </details>
        </div>
      ) : null}
      {selected && !denied ? (
        <LimitRequestForm
          key={`${selected.row.id}:${selected.active}`}
          row={selected.row}
          targetActive={selected.active}
          request={request}
          canReadApproval={canReadApproval}
          onClose={() => setSelected(null)}
          onSaved={() => void query.refetch()}
        />
      ) : null}
      <HeaderActions>
        <IconButton
          icon="refresh"
          label={m.reload}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        />
      </HeaderActions>
      <div className={styles.columns}>
        {data ? (
          <LimitCreateForm
            allowed={data.allowed_scope_types}
            request={request}
            onSaved={(row) => {
              setSaved(row);
              setCursor(null);
              setScope('');
              void query.refetch();
            }}
          />
        ) : null}
        <section className="card">
          <h2>{m.list}</h2>
          <div className="field">
            <label htmlFor="limit-filter">{m.filter}</label>
            <select
              id="limit-filter"
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as LimitScope | '');
                setCursor(null);
              }}
            >
              <option value="">{m.all}</option>
              {(data?.allowed_scope_types ?? []).map((type) => (
                <option key={type} value={type}>
                  {m.scopeNames[type]}
                </option>
              ))}
            </select>
          </div>
          <div className={styles.actions}>
            {cursor ? (
              <IconButton icon="back" label={m.previous} onClick={() => setCursor(null)} />
            ) : null}
          </div>
          {query.fetchStatus === 'paused' ? (
            <Notice kind="error">{m.offline}</Notice>
          ) : query.isFetching ? (
            <p role="status" className="loading-text">
              {m.loading}
            </p>
          ) : limitsNotEnabled(query.error) ? (
            <Notice>{m.notEnabled}</Notice>
          ) : query.isError ? (
            <Notice kind="error">{limitError(query.error, m).text}</Notice>
          ) : null}
          {data && !data.items.length ? <p role="status">{m.empty}</p> : null}
          <div className={styles.stack}>
            {data?.items.map((row) => (
              <article
                className={styles.card}
                key={row.id}
                aria-label={`${m.scopeNames[row.scope_type]} ${row.target_name}`}
              >
                <h3>
                  {m.scopeNames[row.scope_type]} · {row.target_name}
                </h3>
                <p className={styles.badge}>
                  {row.currently_effective
                    ? m.active
                    : row.active
                      ? row.effective_to && new Date(row.effective_to) <= new Date()
                        ? m.expired
                        : m.scheduled
                      : row.deactivation_request_id
                        ? m.retired
                        : m.inactive}
                </p>
                <dl className={styles.facts}>
                  <div>
                    <dt>{m.amount}</dt>
                    <dd>{formatSalesDecimal(row.allowance_amount, locale)}</dd>
                  </div>
                  <div>
                    <dt>{m.from}</dt>
                    <dd>{formatDateTime(row.effective_from, 'medium')}</dd>
                  </div>
                  <div>
                    <dt>{m.to}</dt>
                    <dd>
                      {row.effective_to ? formatDateTime(row.effective_to, 'medium') : m.noEnd}
                    </dd>
                  </div>
                  <div>
                    <dt>{m.reason}</dt>
                    <dd>{row.reason}</dd>
                  </div>
                  <div>
                    <dt>{m.version}</dt>
                    <dd>{row.version_no}</dd>
                  </div>
                </dl>
                {row.approval_request ? (
                  <p>
                    {m.pending}:{' '}
                    {canReadApproval ? (
                      <Link href={{ pathname: `/approvals/${row.approval_request.id}` }}>
                        {row.approval_request.document_no}
                      </Link>
                    ) : (
                      row.approval_request.document_no
                    )}{' '}
                    · {row.approval_request.status}
                  </p>
                ) : null}
                <div className={styles.actions}>
                  {row.can_activate ? (
                    <Button type="button" onClick={() => setSelected({ row, active: true })}>
                      {m.activate}
                    </Button>
                  ) : null}
                  {row.can_deactivate ? (
                    <Button type="button" onClick={() => setSelected({ row, active: false })}>
                      {m.deactivate}
                    </Button>
                  ) : null}
                </div>
                {!row.active && !row.can_activate && !row.approval_request ? <p>{m.past}</p> : null}
              </article>
            ))}
          </div>
          {data?.next_cursor ? (
            <IconButton icon="next" label={m.next} onClick={() => setCursor(data.next_cursor)} />
          ) : null}
        </section>
      </div>
    </div>
  );
}
