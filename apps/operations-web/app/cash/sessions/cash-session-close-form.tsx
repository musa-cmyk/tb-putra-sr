'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { Quantity } from '../../components/quantity';
import { ApiError, apiRequest } from '../../lib/api';
import { withErrorTrace } from '../../lib/error-feedback';
import { useSession } from '../../providers';
import { openingAmount } from './cash-session-api';

export interface CashCloseSession {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  cashier_id: string;
  counter_id: string;
  expected_amount_cache: string;
}
export interface CashCloseReceipt {
  id: string;
  status: 'CLOSED' | 'PENDING_APPROVAL';
  version_no: number;
  expected_amount: string;
  actual_amount: string;
  variance_amount: string;
  approval_request_id: string | null;
}
type Reason = { id: string; name: string; requires_note: boolean };

/** Signed difference in exact cents, as text (no floating point). */
export function cashDifference(actual: string, expected: string): string {
  const cents = (v: string) => {
    const negative = v.startsWith('-');
    const [whole, fraction] = (negative ? v.slice(1) : v).split('.');
    const n = BigInt(whole!) * 100n + BigInt(fraction!);
    return negative ? -n : n;
  };
  const d = cents(actual) - cents(expected);
  const abs = d < 0n ? -d : d;
  return `${d < 0n ? '-' : ''}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

// CMD-13: the session cashier counts the drawer. Rp0 difference closes at once; any other
// difference needs a reason and goes to an independent checker (CSH-CLOSE-02).
export function CashSessionCloseForm({
  session,
  onDone,
}: {
  session: CashCloseSession;
  onDone: (receipt: CashCloseReceipt) => void;
}) {
  const { profile, accessToken } = useSession();
  const context = profile?.session.context;
  const [amount, setAmount] = useState(''),
    [reason, setReason] = useState(''),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [details, setDetails] = useState<string[]>([]);
  const intent = useRef<{ fingerprint: string; key: string } | null>(null);
  const allowed = Boolean(
    accessToken &&
    context?.company_id &&
    profile?.permissions.includes('cash.session.close') &&
    profile.user.id === session.cashier_id &&
    context.counter_id === session.counter_id &&
    ['OPEN', 'CLOSING', 'PENDING_APPROVAL'].includes(session.status),
  );
  const reasons = useQuery({
    queryKey: ['cash-closing-reasons', profile?.user.id, context?.company_id],
    enabled: allowed,
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<Reason[]>('/api/v1/cash-sessions/closing-reasons', {
          accessToken: accessToken!,
          companyId: context!.company_id,
        })
      ).data,
  });
  if (!allowed) return null;
  const counted = openingAmount(amount);
  const difference = counted ? cashDifference(counted, session.expected_amount_cache) : null;
  const balanced = difference === '0.00';
  const chosen = reasons.data?.find((r) => r.id === reason);
  const ready =
    counted !== null &&
    (balanced || (chosen !== undefined && (!chosen.requires_note || note.trim().length > 0)));

  async function submit() {
    if (busy || !ready || !counted) return;
    const body = {
      expected_version: session.version_no,
      counted_amount: counted,
      ...(balanced
        ? {}
        : { reason_code_id: reason, ...(note.trim() ? { note: note.trim() } : {}) }),
    };
    const fingerprint = JSON.stringify([session.id, body]);
    if (!intent.current || intent.current.fingerprint !== fingerprint)
      intent.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true);
    setError('');
    setDetails([]);
    try {
      const result = await apiRequest<CashCloseReceipt>(
        '/api/v1/cash-sessions/' + session.id + '/close',
        {
          accessToken: accessToken!,
          companyId: context!.company_id,
          method: 'POST',
          idempotent: true,
          idempotencyKey: intent.current.key,
          body,
        },
      );
      onDone(result.data);
    } catch (e) {
      if (e instanceof ApiError) {
        setError(withErrorTrace(e.message, e));
        setDetails(
          (e.fieldErrors ?? []).filter((d) => d.code === 'UNPOSTED_RECEIPT').map((d) => d.message),
        );
      } else
        setError(
          'Hasil tutup kas belum diketahui. Muat ulang sesi sebelum mencoba lagi; permintaan yang sama tidak akan tercatat dua kali.',
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="card stack"
      aria-label="Tutup kas"
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2>Tutup kas</h2>
      <p className="tip-text">
        Hitung uang fisik di laci, lalu masukkan jumlahnya. Jika ada selisih, pilih alasan;
        penutupan akan menunggu persetujuan orang lain.
      </p>
      <p>
        Saldo yang diharapkan:{' '}
        <strong>
          Rp <Quantity value={session.expected_amount_cache} />
        </strong>
      </p>
      {session.status === 'PENDING_APPROVAL' ? (
        <Notice>
          Selisih sebelumnya menunggu keputusan pemeriksa. Kirim hitungan baru hanya jika pemeriksa
          sudah menolak.
        </Notice>
      ) : null}
      <label>
        Uang fisik dihitung (Rp)
        <input
          inputMode="decimal"
          value={amount}
          disabled={busy}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      {amount && !counted ? <Notice kind="error">Jumlah tidak valid.</Notice> : null}
      {difference && !balanced ? (
        <>
          <p role="status">
            Selisih: Rp <Quantity value={difference} />
          </p>
          <label>
            Alasan selisih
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
              Belum ada alasan selisih kas. Admin perlu membuat alasan dengan modul
              &quot;cash.variance&quot;.
            </Notice>
          ) : null}
          <label>
            Catatan{chosen?.requires_note ? ' (wajib)' : ''}
            <textarea value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} />
          </label>
        </>
      ) : null}
      {difference && balanced ? <p role="status">Tidak ada selisih.</p> : null}
      {error ? (
        <Notice kind="error">
          <p>{error}</p>
          {details.length ? (
            <ul>
              {details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}
      <button type="submit" disabled={busy || !ready}>
        {difference && !balanced ? 'Ajukan tutup kas dengan selisih' : 'Tutup kas'}
      </button>
    </form>
  );
}
