'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, StatusBadge } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';
import { useSession } from '../../providers';

// AP-03 (Owner decision 2026-12-04 no.2): goods back to the supplier from a posted goods receipt.
// Asking moves nothing; sending takes the stock out and settles: not-yet-billed goods simply cannot
// be billed any more, goods on a posted supplier invoice reduce what the store owes on it.
// Owner 2026-12-05: the Pemeriksa approves every return before the goods are sent.
type ReceiptLine = {
  id: string;
  sku_id: string;
  accepted_qty_base?: string | undefined;
  line_no?: number | undefined;
  name?: string | undefined;
};
type Reason = { id: string; name: string; requires_note?: boolean };
export type PurchaseReturnSummary = {
  id: string;
  supplier_name: string;
  goods_receipt_no: string;
  return_date: string;
  status: 'REQUESTED' | 'APPROVED' | 'DISPATCHED' | 'CANCELLED';
  settlement_type: string | null;
  return_value: string;
  offset_amount: string;
  version_no: number;
  approval_status?: string | null;
};
const ENDED = ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'];

const text = {
  'id-ID': {
    title: 'Retur ke pemasok',
    intro:
      'Isi jumlah yang dikembalikan per baris. Stok baru berkurang saat barang dikirim ke pemasok.',
    qty: (line: number | string) => `Jumlah retur baris ${line}`,
    qtyOf: (name: string) => `Jumlah retur: ${name}`,
    reason: 'Alasan',
    chooseReason: 'Pilih alasan',
    notes: 'Catatan',
    submit: 'Ajukan retur',
    asked: 'Retur ke pemasok diajukan dan menunggu persetujuan Pemeriksa.',
    empty: 'Belum ada retur pembelian.',
    loading: 'Memuat retur…',
    supplier: 'Pemasok',
    receipt: 'Penerimaan',
    date: 'Tanggal',
    status: 'Status',
    value: 'Nilai',
    statuses: {
      REQUESTED: 'Menunggu Pemeriksa',
      APPROVED: 'Disetujui, siap dikirim',
      DISPATCHED: 'Dikirim',
      CANCELLED: 'Dibatalkan',
    },
    rejected: 'Tidak disetujui Pemeriksa',
    cancel: 'Batalkan',
    cancelled: 'Retur pembelian dibatalkan.',
    settled: {
      NOT_INVOICED: 'Belum ditagih: sisa tagihan berkurang',
      PAYABLE_OFFSET: 'Memotong hutang',
    } as Record<string, string>,
    dispatch: 'Kirim ke pemasok',
    sent: (value: string) => `Barang dikirim ke pemasok. Hutang berkurang Rp ${value}.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: 'Return to supplier',
    intro: 'Enter the quantity returned per line. Stock only goes down when goods are sent.',
    qty: (line: number | string) => `Return quantity line ${line}`,
    qtyOf: (name: string) => `Return quantity: ${name}`,
    reason: 'Reason',
    chooseReason: 'Choose reason',
    notes: 'Notes',
    submit: 'Request return',
    asked: 'Return to supplier requested; waiting for the checker.',
    empty: 'No purchase returns yet.',
    loading: 'Loading returns…',
    supplier: 'Supplier',
    receipt: 'Receipt',
    date: 'Date',
    status: 'Status',
    value: 'Value',
    statuses: {
      REQUESTED: 'Waiting for checker',
      APPROVED: 'Approved, ready to send',
      DISPATCHED: 'Sent',
      CANCELLED: 'Cancelled',
    },
    rejected: 'Not approved by the checker',
    cancel: 'Cancel',
    cancelled: 'Purchase return cancelled.',
    settled: {
      NOT_INVOICED: 'Not billed: billable quantity reduced',
      PAYABLE_OFFSET: 'Reduces payable',
    } as Record<string, string>,
    dispatch: 'Send to supplier',
    sent: (value: string) => `Goods sent to the supplier. Payable reduced by Rp ${value}.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const rupiah = (locale: Locale, v: string) =>
  'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));
const quantity = /^\d{1,15}(?:\.\d{1,4})?$/u;

/** On a posted goods receipt: ask to return goods to the supplier. */
export function PurchaseReturnRequest({
  locale,
  receiptId,
  lines,
  reasons,
}: {
  locale: Locale;
  receiptId: string;
  lines: ReceiptLine[];
  reasons: Reason[];
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const key = useRef<string | null>(null);
  const chosen = Object.entries(qty).filter(([, v]) => v.trim() !== '');
  const valid =
    chosen.length > 0 &&
    chosen.every(([, v]) => quantity.test(v.trim()) && Number(v) > 0) &&
    Boolean(reason);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !valid || !accessToken || !companyId) return;
    setBusy(true);
    setMessage(null);
    key.current ??= crypto.randomUUID();
    try {
      await apiRequest('/api/v1/purchase-returns', {
        method: 'POST',
        accessToken,
        companyId,
        idempotencyKey: key.current,
        body: {
          goods_receipt_id: receiptId,
          reason_code_id: reason,
          notes: notes.trim() || null,
          lines: chosen.map(([goods_receipt_item_id, v]) => ({
            goods_receipt_item_id,
            qty_base: v.trim(),
          })),
        },
      });
      key.current = null;
      setQty({});
      setNotes('');
      setMessage({ kind: 'success', text: t.asked });
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" aria-label={t.title} onSubmit={(e) => void submit(e)}>
      <h2>{t.title}</h2>
      <p>{t.intro}</p>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {lines.map((line, index) => (
        <div className="field" key={line.id}>
          <label htmlFor={`ret-${line.id}`}>
            {line.name ? t.qtyOf(line.name) : t.qty(line.line_no ?? index + 1)}
          </label>
          <input
            id={`ret-${line.id}`}
            inputMode="decimal"
            placeholder={line.accepted_qty_base ?? ''}
            value={qty[line.id] ?? ''}
            onChange={(e) => setQty({ ...qty, [line.id]: e.target.value })}
          />
        </div>
      ))}
      <div className="field">
        <label htmlFor="ret-reason">{t.reason}</label>
        <select id="ret-reason" required value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">{t.chooseReason}</option>
          {reasons.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="ret-notes">{t.notes}</label>
        <input
          id="ret-notes"
          maxLength={500}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </div>
      <div className="compact-actions">
        <Button type="submit" disabled={busy || !valid}>
          {t.submit}
        </Button>
      </div>
    </form>
  );
}

/** The purchase return list; requested returns can be sent to the supplier. */
export function PurchaseReturns({ locale }: { locale: Locale }) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const canDispatch = Boolean(profile?.permissions.includes('purchase.return.dispatch'));
  const canCancel = Boolean(profile?.permissions.includes('purchase.return.create'));
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const keys = useRef(new Map<string, string>());
  const list = useQuery({
    queryKey: ['purchase-returns', companyId],
    enabled: Boolean(accessToken && companyId),
    queryFn: () =>
      apiRequest<{ items: PurchaseReturnSummary[] }>('/api/v1/purchase-returns', {
        accessToken: accessToken!,
        companyId: companyId!,
      }),
  });

  async function run(r: PurchaseReturnSummary, action: 'dispatch' | 'cancel') {
    if (busy || !accessToken || !companyId) return;
    setBusy(r.id);
    setMessage(null);
    const slot = `${action}:${r.id}`;
    const key = keys.current.get(slot) ?? crypto.randomUUID();
    keys.current.set(slot, key);
    try {
      const done = await apiRequest<{ offset_amount: string }>(
        `/api/v1/purchase-returns/${encodeURIComponent(r.id)}/${action}`,
        {
          method: 'POST',
          accessToken,
          companyId,
          idempotencyKey: key,
          body: { expected_version: r.version_no },
        },
      );
      keys.current.delete(slot);
      setMessage({
        kind: 'success',
        text: action === 'dispatch' ? t.sent(done.data.offset_amount) : t.cancelled,
      });
      void client.invalidateQueries({ queryKey: ['purchase-returns'] });
      void client.invalidateQueries({ queryKey: ['payables'] });
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) keys.current.delete(slot);
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
    } finally {
      setBusy(null);
    }
  }

  if (list.isError)
    return (
      <Notice kind="error">
        {list.error instanceof ApiError ? list.error.message : t.unknown}
      </Notice>
    );
  if (!list.data) return <p>{t.loading}</p>;
  const items = list.data.data.items;
  return (
    <div className="stack">
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {items.length ? (
        <div className="table-wrap" tabIndex={0}>
          <table aria-label={t.title}>
            <thead>
              <tr>
                <th scope="col">{t.supplier}</th>
                <th scope="col">{t.receipt}</th>
                <th scope="col">{t.date}</th>
                <th scope="col" className="num">
                  {t.value}
                </th>
                <th scope="col">{t.status}</th>
                {canDispatch || canCancel ? <th scope="col">{t.dispatch}</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id}>
                  <td>{r.supplier_name}</td>
                  <td>{r.goods_receipt_no}</td>
                  <td className="nowrap">{r.return_date}</td>
                  <td className="num">{rupiah(locale, r.return_value)}</td>
                  <td>
                    <StatusBadge
                      status={
                        r.status === 'REQUESTED' && ENDED.includes(r.approval_status ?? '')
                          ? 'REJECTED'
                          : r.status
                      }
                    >
                      {r.status === 'REQUESTED' && ENDED.includes(r.approval_status ?? '')
                        ? t.rejected
                        : t.statuses[r.status]}
                    </StatusBadge>
                    {r.settlement_type && t.settled[r.settlement_type] ? (
                      <>
                        <br />
                        <small>{t.settled[r.settlement_type]}</small>
                      </>
                    ) : null}
                  </td>
                  {canDispatch || canCancel ? (
                    <td>
                      <div className="compact-actions">
                        {canDispatch && r.status === 'APPROVED' ? (
                          <Button
                            type="button"
                            disabled={busy !== null}
                            aria-label={`${t.dispatch} ${r.goods_receipt_no}`}
                            onClick={() => void run(r, 'dispatch')}
                          >
                            {t.dispatch}
                          </Button>
                        ) : null}
                        {canCancel &&
                        (r.status === 'APPROVED' ||
                          (r.status === 'REQUESTED' && ENDED.includes(r.approval_status ?? ''))) ? (
                          <Button
                            type="button"
                            className="secondary"
                            disabled={busy !== null}
                            aria-label={`${t.cancel} ${r.goods_receipt_no}`}
                            onClick={() => void run(r, 'cancel')}
                          >
                            {t.cancel}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t.empty}</p>
      )}
    </div>
  );
}
