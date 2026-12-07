'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { ApiError, apiRequest } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useSession } from '../../providers';

type Reason = { id: string; name: string; requires_note: boolean };

// SIP-06c: a draft receipt that will not be posted is cancelled with a reason, so the drawer can
// close. Only the drawer's cashier, while the drawer is open (enforced by the server/database).
export function CancelDraftPanel({
  receipt,
  onCancelled,
}: {
  receipt: { id: string; status: string; version_no: number; counter_id: string };
  onCancelled: () => void;
}) {
  const { profile, accessToken } = useSession();
  const context = profile?.session.context;
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState(''),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  const allowed = Boolean(
    accessToken &&
    context?.company_id &&
    receipt.status === 'DRAFT' &&
    context.counter_id === receipt.counter_id &&
    profile?.permissions.includes('payment.receipt.cancel'),
  );
  const reasons = useQuery({
    queryKey: ['payment-cancel-reasons', profile?.user.id, context?.company_id],
    enabled: allowed && open,
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<Reason[]>('/api/v1/payment-receipts/cancel-reasons', {
          accessToken: accessToken!,
          companyId: context!.company_id,
        })
      ).data,
  });
  if (!allowed) return null;
  const chosen = reasons.data?.find((r) => r.id === reason);
  const ready = chosen !== undefined && (!chosen.requires_note || note.trim().length > 0);
  async function submit() {
    if (busy || !ready) return;
    const body = {
      expected_version: receipt.version_no,
      reason_code_id: reason,
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    const fingerprint = JSON.stringify([receipt.id, body]);
    if (!intent.current || intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      await apiRequest('/api/v1/payment-receipts/' + receipt.id + '/cancel', {
        accessToken: accessToken!,
        companyId: context!.company_id,
        method: 'POST',
        idempotent: true,
        idempotencyKey: intent.current.key,
        body,
      });
      onCancelled();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? withErrorTrace(e.message, e)
          : 'Hasil pembatalan belum diketahui. Muat ulang struk sebelum mencoba lagi.',
      );
    } finally {
      setBusy(false);
    }
  }
  if (!open)
    return (
      <button type="button" className="secondary" onClick={() => setOpen(true)}>
        Batalkan konsep struk
      </button>
    );
  return (
    <form
      aria-label="Batalkan konsep struk"
      aria-busy={busy}
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p>Konsep yang dibatalkan tidak dapat dibukukan lagi. Riwayatnya tetap tersimpan.</p>
      <label>
        Alasan pembatalan
        <select value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)}>
          <option value="">Pilih alasan</option>
          {(reasons.data ?? []).map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      {reasons.isSuccess && !reasons.data.length ? (
        <Notice kind="error">
          Belum ada alasan pembatalan. Admin perlu membuat alasan dengan modul
          &quot;payment.cancel&quot;.
        </Notice>
      ) : null}
      <label>
        Catatan{chosen?.requires_note ? ' (wajib)' : ''}
        <textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <button type="submit" disabled={busy || !ready}>
        Ya, batalkan konsep
      </button>{' '}
      <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>
        Kembali
      </button>
    </form>
  );
}
