'use client';

import type { components } from '@tbpsr/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, apiRequest, onCommandSaved } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { useApprovalWords } from './approval-words';

type Item = components['schemas']['ApprovalListItem'];

/**
 * OWNER-DIRECT-01 (Owner decision 2026-12-26): when a change by the store Owner became an approval
 * request, ask for the reason at once and put it into effect. One listener serves every screen, so
 * no form needs its own step. The server decides who may do this; this only asks.
 */
export function OwnerDirect() {
  const { accessToken, profile } = useSession();
  const { t } = useLocale();
  const words = useApprovalWords();
  const queryClient = useQueryClient();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const token = useRef(accessToken);
  const seen = useRef(new Set<string>());
  const [items, setItems] = useState<Item[]>([]);
  const [company, setCompany] = useState('');
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const userId = profile?.user?.id;

  useEffect(() => {
    token.current = accessToken;
  }, [accessToken]);

  useEffect(
    () =>
      onCommandSaved(({ companyId, since }) => {
        if (!token.current) return;
        const query = new URLSearchParams({
          visibility: 'REQUESTED_BY_ME',
          status: 'PENDING',
          requested_at_gte: since,
          page_size: '10',
        });
        void apiRequest<Item[]>(`/api/v1/approval-requests?${query}`, {
          accessToken: token.current,
          companyId,
        })
          .then(({ data }) => {
            const fresh = data.filter(
              (item) =>
                item.maker.id === userId &&
                item.permitted_actions.includes('APPROVE') &&
                !seen.current.has(item.id),
            );
            if (!fresh.length) return;
            for (const item of fresh) seen.current.add(item.id);
            setCompany(companyId);
            setReason('');
            setMissing(false);
            setDone(false);
            setFailure(null);
            setItems(fresh);
          })
          // The request itself is safe in the Approvals menu; there is nothing to repair here.
          .catch(() => undefined);
      }),
    [userId],
  );

  const open = items.length > 0;
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      reasonField.current?.focus();
    }
    if (!open && element.open) element.close();
  }, [open]);

  async function apply() {
    if (busy || !token.current) return;
    if (!reason.trim()) {
      setMissing(true);
      reasonField.current?.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    let left = items;
    try {
      for (const item of items) {
        await apiRequest(`/api/v1/approval-requests/${item.id}/actions`, {
          method: 'POST',
          accessToken: token.current,
          companyId: company,
          idempotent: true,
          body: {
            action: 'APPROVE',
            comment: reason.trim(),
            expected_version: item.version_no,
          },
        });
        left = left.filter((other) => other.id !== item.id);
      }
      setDone(true);
    } catch (error) {
      setItems(left);
      setFailure(error instanceof ApiError ? error.message : '');
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries();
    }
  }

  const close = () => setItems([]);
  return (
    <dialog
      ref={dialog}
      className="owner-direct"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) close();
      }}
    >
      <h2 id={`${id}-title`}>{t('approvalOwnerDialogTitle')}</h2>
      <ul>
        {items.map((item) => (
          <li key={item.id}>{words.action(item.action_code) ?? item.document_no}</li>
        ))}
      </ul>
      {done ? (
        <p role="status">{t('approvalOwnerApplied')}</p>
      ) : (
        <>
          <p>{t('approvalOwnerDialogText')}</p>
          <div className="field">
            <label htmlFor={`${id}-reason`}>{t('approvalOwnerReason')}</label>
            <textarea
              ref={reasonField}
              id={`${id}-reason`}
              rows={3}
              maxLength={500}
              value={reason}
              disabled={busy}
              aria-invalid={missing}
              aria-describedby={missing ? `${id}-missing` : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                setMissing(false);
              }}
            />
            {missing ? (
              <p id={`${id}-missing`} className="field-error" role="alert">
                {t('approvalOwnerReasonRequired')}
              </p>
            ) : null}
          </div>
        </>
      )}
      {failure !== null ? (
        <p className="field-error" role="alert">
          {t('approvalOwnerFailed')} {failure}
        </p>
      ) : null}
      <div className="page-actions">
        {done ? (
          <button type="button" onClick={close}>
            {t('approvalOwnerClose')}
          </button>
        ) : (
          <>
            <button type="button" disabled={busy} onClick={() => void apply()}>
              {busy ? t('approvalSubmitting') : t('approvalOwnerApply')}
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={close}>
              {t('approvalOwnerLater')}
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
