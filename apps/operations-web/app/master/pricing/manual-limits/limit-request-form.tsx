'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useLocale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import { formatSalesDecimal } from '../../../sales/orders/sales-decimal';
import { useLimitMessages } from './limit-i18n';
import { LimitErrorSummary, limitError, type LimitFeedback } from './limit-feedback';
import type { LimitRecord, LimitRequest, LimitView } from './limit-types';
import styles from './limit-workspace.module.css';

export function LimitRequestForm({
  row,
  targetActive,
  request,
  onClose,
  onSaved,
  canReadApproval,
}: {
  row: LimitView;
  targetActive: boolean;
  request: LimitRequest;
  onClose: () => void;
  onSaved: () => void;
  canReadApproval: boolean;
}) {
  const { profile } = useSession();
  const m = useLimitMessages(),
    { locale, formatDateTime } = useLocale();
  const [reason, setReason] = useState(''),
    [error, setError] = useState<LimitFeedback | null>(null),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState<{ id: string; document_no: string } | null>(null);
  const detail = useQuery({
    queryKey: [
      'limit-transition-review',
      profile?.session.id,
      profile?.session.context,
      profile?.permissions,
      profile?.effective_scopes,
      row.id,
      targetActive,
    ],
    retry: false,
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () => (await request<LimitRecord>(`/api/v1/sales-manual-limits/${row.id}`)).data,
  });
  async function submit() {
    if (!detail.data || busy || saved) return;
    if (!reason.trim()) {
      setError({
        text: m.invalidReason,
        fields: [{ id: 'limit-request-reason', label: m.requestReason }],
      });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = (
        await request<{ id: string; document_no: string }>(
          `/api/v1/sales-manual-limits/${row.id}/approval-requests`,
          {
            method: 'POST',
            expectedVersion: detail.data.version_no,
            body: { target_active: targetActive, reason: reason.trim() },
          },
        )
      ).data;
      setSaved(response);
      onSaved();
    } catch (error) {
      setError(limitError(error, m, 'request'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={styles.card} aria-label={targetActive ? m.activate : m.deactivate}>
      <h2>{targetActive ? m.activate : m.deactivate}</h2>
      {detail.fetchStatus === 'paused' ? (
        <Notice kind="error">{m.offline}</Notice>
      ) : detail.isFetching ? (
        <p role="status" className="loading-text">
          {m.loading}
        </p>
      ) : detail.isError ? (
        <Notice kind="error">{limitError(detail.error, m).text}</Notice>
      ) : detail.data ? (
        <>
          <dl className={styles.facts}>
            <div>
              <dt>{m.target}</dt>
              <dd>
                {m.scopeNames[row.scope_type]} · {row.target_name}
              </dd>
            </div>
            <div>
              <dt>{m.amount}</dt>
              <dd>{formatSalesDecimal(detail.data.allowance_amount, locale)}</dd>
            </div>
            <div>
              <dt>{m.from}</dt>
              <dd>{formatDateTime(detail.data.effective_from, 'medium')}</dd>
            </div>
            <div>
              <dt>{m.version}</dt>
              <dd>{detail.data.version_no}</dd>
            </div>
          </dl>
          <Notice>{targetActive ? m.impactActivate : m.impactDeactivate}</Notice>
          {!saved ? (
            <form
              className={styles.form}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <div className="field">
                <label htmlFor="limit-request-reason">{m.requestReason}</label>
                <textarea
                  id="limit-request-reason"
                  maxLength={1000}
                  value={reason}
                  aria-invalid={
                    error?.fields?.some((field) => field.id === 'limit-request-reason') || undefined
                  }
                  disabled={busy}
                  onChange={(event) => setReason(event.target.value)}
                />
              </div>
              <Button type="submit" disabled={busy || detail.isFetching}>
                {m.confirm}
              </Button>
            </form>
          ) : null}
        </>
      ) : null}
      <LimitErrorSummary error={error} />
      {saved ? (
        <div role="status">
          <p>
            {m.requestSaved} {saved.document_no}
          </p>
          {canReadApproval ? (
            <Link
              className="button-link secondary-link"
              href={{ pathname: `/approvals/${saved.id}` }}
            >
              {m.openApproval}
            </Link>
          ) : null}
        </div>
      ) : null}
      <div className={styles.actions}>
        <Button type="button" disabled={busy} onClick={onClose}>
          {saved ? m.close : m.cancel}
        </Button>
      </div>
    </section>
  );
}
