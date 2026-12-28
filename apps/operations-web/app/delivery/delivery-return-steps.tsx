'use client';

import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../lib/api';
import type { Locale } from '../lib/i18n';
import { useSession } from '../providers';

// DLV-08/10/11: a trip that delivered nothing is recorded as failed (with a reason); whatever did
// not reach the customer is received back at the warehouse, where it becomes ordinary stock again
// (Owner decision 2026-11-30); then the surat jalan is closed. Each action appears only for those
// allowed and only in the status where the server accepts it.
export type ReturnLine = {
  line_no: number;
  name: string;
  unit: string;
  dispatched_qty_base: string;
  delivered_qty_base: string;
  returned_qty_base: string;
};
export type ReturnState = {
  id: string;
  status: string;
  version_no: number;
  items: ReturnLine[];
  failure: { reason: string; note: string | null; failed_at: string } | null;
  returned_at: string | null;
  closed_at: string | null;
  fail_reasons: { id: string; name: string; requires_note: boolean }[];
};

const text = {
  'id-ID': {
    title: 'Kirim gagal, barang kembali, tutup',
    failOpen: 'Catat kirim gagal',
    failIntro:
      'Pakai bila tidak ada satu pun barang yang diterima pelanggan. Barang tetap tercatat dalam perjalanan sampai diterima kembali di gudang.',
    reason: 'Alasan',
    pickReason: 'Pilih alasan',
    note: 'Catatan',
    noteOptional: 'Catatan (boleh kosong)',
    noReasons: 'Belum ada alasan kirim gagal. Minta Pemilik menambahkannya di daftar alasan.',
    failSave: 'Simpan kirim gagal',
    back: 'Batal',
    failed: 'Kirim gagal',
    remaining: 'Belum diterima pelanggan',
    returnSave: 'Terima kembali di gudang',
    returnHint:
      'Barang di atas masuk lagi ke stok gudang dan bisa dijual lagi. Sisa hak pelanggan (uang atau barang) diselesaikan lewat retur penjualan.',
    returned: (at: string) => `Barang sudah kembali ke gudang ${at}.`,
    close: 'Tutup surat jalan',
    closeHint: 'Setelah ditutup, surat jalan ini tidak bisa diubah lagi.',
    closed: (at: string) => `Surat jalan ditutup ${at}.`,
    unknown: 'Belum bisa diproses. Muat ulang lalu coba lagi.',
  },
  'en-US': {
    title: 'Failed delivery, return, close',
    failOpen: 'Record failed delivery',
    failIntro:
      'Use when the customer received none of the goods. They stay in transit until received back at the warehouse.',
    reason: 'Reason',
    pickReason: 'Choose a reason',
    note: 'Notes',
    noteOptional: 'Notes (optional)',
    noReasons: 'No failure reasons yet. Ask the Owner to add them to the reason list.',
    failSave: 'Save failed delivery',
    back: 'Cancel',
    failed: 'Failed delivery',
    remaining: 'Not received by the customer',
    returnSave: 'Receive back at the warehouse',
    returnHint:
      'The goods above go back into warehouse stock and can be sold again. What the customer is still owed (money or goods) is settled through a sales return.',
    returned: (at: string) => `Goods returned to the warehouse ${at}.`,
    close: 'Close delivery note',
    closeHint: 'Once closed, this delivery note cannot change.',
    closed: (at: string) => `Delivery note closed ${at}.`,
    unknown: 'Could not be processed. Reload and try again.',
  },
} as const;
const trim = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/u, '') : v);
const left = (l: ReturnLine) => {
  const toUnits = (v: string) => {
    const [a, b = ''] = v.split('.');
    return BigInt(a!) * 10000n + BigInt((b + '0000').slice(0, 4));
  };
  const n = toUnits(l.dispatched_qty_base) - toUnits(l.delivered_qty_base);
  return `${n / 10000n}.${String(n % 10000n).padStart(4, '0')}`;
};

export function DeliveryReturnSteps({
  doc,
  locale,
  formatDateTime,
  onDone,
}: {
  doc: ReturnState;
  locale: Locale;
  formatDateTime: (iso: string, style: 'medium') => string;
  onDone: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const can = (p: string) => Boolean(profile?.permissions.includes(p));
  const [failing, setFailing] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // One key per action and version; a retry after an uncertain result reuses it.
  const intent = useRef<{ action: string; version: number; key: string } | null>(null);

  const canFail = doc.status === 'OUT_FOR_DELIVERY' && can('delivery.attempt.create');
  const canReturn =
    (doc.status === 'FAILED' || doc.status === 'PARTIAL_DELIVERED') && can('delivery.return');
  const canClose =
    (doc.status === 'DELIVERED' || doc.status === 'RETURNED') && can('delivery.close');
  if (!doc.failure && !doc.returned_at && !doc.closed_at && !canFail && !canReturn && !canClose)
    return null;
  const chosen = doc.fail_reasons.find((r) => r.id === reason);
  const outstanding = doc.items.filter((l) => /[1-9]/u.test(left(l)));

  async function run(
    action: 'attempts' | 'return-to-warehouse' | 'close',
    body: Record<string, unknown>,
  ) {
    if (busy || !accessToken || !companyId) return;
    if (
      !intent.current ||
      intent.current.action !== action ||
      intent.current.version !== doc.version_no
    )
      intent.current = { action, version: doc.version_no, key: crypto.randomUUID() };
    setBusy(true);
    setProblem('');
    try {
      await apiRequest(`/api/v1/delivery-orders/${encodeURIComponent(doc.id)}/${action}`, {
        method: 'POST',
        accessToken,
        companyId,
        idempotencyKey: intent.current.key,
        body: { expected_version: doc.version_no, ...body },
      });
      intent.current = null;
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) intent.current = null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack" aria-label={t.title}>
      <h2>{t.title}</h2>
      {doc.failure ? (
        <dl className="master-definition-grid">
          <div>
            <dt>{t.failed}</dt>
            <dd>
              {formatDateTime(doc.failure.failed_at, 'medium')}: {doc.failure.reason}
              {doc.failure.note ? ` (${doc.failure.note})` : ''}
            </dd>
          </div>
        </dl>
      ) : null}
      {doc.returned_at ? <p>{t.returned(formatDateTime(doc.returned_at, 'medium'))}</p> : null}
      {doc.closed_at ? <p>{t.closed(formatDateTime(doc.closed_at, 'medium'))}</p> : null}
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {canFail ? (
        failing ? (
          <form
            className="stack"
            aria-label={t.failOpen}
            onSubmit={(e) => {
              e.preventDefault();
              void run('attempts', {
                outcome: 'FAILED',
                reason_code_id: reason,
                ...(note.trim() ? { note: note.trim() } : {}),
              });
            }}
          >
            <fieldset disabled={busy} aria-busy={busy} className="stack">
              <legend>{t.failOpen}</legend>
              <p className="tip-text">{t.failIntro}</p>
              {!doc.fail_reasons.length ? <Notice kind="error">{t.noReasons}</Notice> : null}
              <label className="field">
                <span>{t.reason}</span>
                <select required value={reason} onChange={(e) => setReason(e.target.value)}>
                  <option value="">{t.pickReason}</option>
                  {doc.fail_reasons.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{chosen?.requires_note ? t.note : t.noteOptional}</span>
                <textarea
                  required={Boolean(chosen?.requires_note)}
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              <div className="compact-actions">
                <Button type="submit">{t.failSave}</Button>
                <Button type="button" className="secondary" onClick={() => setFailing(false)}>
                  {t.back}
                </Button>
              </div>
            </fieldset>
          </form>
        ) : (
          <div>
            <Button type="button" className="secondary" onClick={() => setFailing(true)}>
              {t.failOpen}
            </Button>
          </div>
        )
      ) : null}
      {canReturn ? (
        <fieldset disabled={busy} aria-busy={busy} className="stack">
          <legend>{t.remaining}</legend>
          <ul>
            {outstanding.map((l) => (
              <li key={l.line_no}>
                {l.name}: {trim(left(l))} {l.unit}
              </li>
            ))}
          </ul>
          <p className="muted">{t.returnHint}</p>
          <div>
            <Button type="button" onClick={() => void run('return-to-warehouse', {})}>
              {t.returnSave}
            </Button>
          </div>
        </fieldset>
      ) : null}
      {canClose ? (
        <fieldset disabled={busy} aria-busy={busy} className="stack">
          <legend>{t.close}</legend>
          <p className="muted">{t.closeHint}</p>
          <div>
            <Button type="button" onClick={() => void run('close', {})}>
              {t.close}
            </Button>
          </div>
        </fieldset>
      ) : null}
    </section>
  );
}
