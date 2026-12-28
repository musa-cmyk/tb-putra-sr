'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, StatusBadge } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { ReceiveReturn } from './receive-return';
import { SettleReturn } from './settle-return';
import { CancelReturn } from './cancel-return';

// RET-01/02/03 (Owner decisions 2026-11-26): the counter finds the invoice by its number, enters
// how much of each line comes back and why, and submits; every return then waits for the
// Pemeriksa. Lines that cannot be returned (not returnable, past 7 days, already returned) say
// why. Nothing moves stock or money here. RET-04/05: an approved return's goods are received
// and sorted (sellable / damaged) from the list by the warehouse or the cashier.
export type EligibilityLine = {
  sales_invoice_item_id: string;
  line_no: number;
  description: string;
  unit: string;
  invoice_qty: string;
  received_qty: string;
  returned_qty: string;
  returnable_qty: string;
  line_total: string;
  last_day: string | null;
  blocked_reason: string | null;
};
export type Eligibility = {
  invoice: {
    id: string;
    document_no: string;
    invoice_date: string;
    customer_name: string | null;
    fulfillment_type: string;
  };
  problem: string | null;
  today: string;
  lines: EligibilityLine[];
  reasons: { id: string; name: string; requires_note: boolean }[];
};
export type ReturnSummary = {
  id: string;
  document_no: string;
  status: string;
  invoice_no: string;
  customer_name: string | null;
  return_value: string;
  requested_at: string;
};

const text = {
  'id-ID': {
    findTitle: 'Ajukan retur',
    invoiceNo: 'Nomor faktur',
    find: 'Cari faktur',
    finding: 'Mencari…',
    rules:
      'Retur paling lama 7 hari sejak barang diterima pelanggan. Setiap retur wajib disetujui Pemeriksa sebelum barang diterima kembali atau uang dikembalikan.',
    invoiceOf: (no: string, date: string, customer: string | null) =>
      `Faktur ${no} tanggal ${date}${customer ? ` — ${customer}` : ''}`,
    item: 'Barang',
    reached: 'Sampai ke pelanggan',
    returned: 'Sudah diretur',
    canReturn: 'Bisa diretur',
    qty: (name: string) => `Jumlah retur ${name}`,
    reason: (name: string) => `Alasan retur ${name}`,
    pickReason: 'Pilih alasan',
    lastDay: (day: string) => `sampai ${day}`,
    notes: 'Catatan',
    notesOptional: 'Catatan (boleh kosong)',
    handover: 'Penyerahan barang',
    brought: 'Pelanggan membawa ke toko',
    pickup: (zone: string, fee: string) => `Dijemput toko - ${zone} (ongkir jemput Rp ${fee})`,
    pickupNote:
      'Retur dijemput diputuskan Pemeriksa. Ongkir jemput dipotong dari uang yang dikembalikan saat retur diselesaikan.',
    noReasons:
      'Belum ada alasan retur. Minta Pemilik menambahkannya di daftar alasan (modul return.sales).',
    nothing: 'Isi jumlah retur pada minimal satu barang.',
    submit: 'Ajukan retur',
    saving: 'Mengajukan…',
    done: (no: string) => `Retur ${no} diajukan dan menunggu persetujuan Pemeriksa.`,
    listTitle: 'Retur terbaru',
    empty: 'Belum ada retur.',
    colNo: 'No. retur',
    colInvoice: 'Faktur',
    colCustomer: 'Pelanggan',
    colValue: 'Nilai',
    colStatus: 'Status',
    colAction: 'Tindakan',
    receive: (no: string) => `Terima barang ${no}`,
    settle: (no: string) => `Selesaikan ${no}`,
    cancel: (no: string) => `Batalkan ${no}`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
    status: {
      REQUESTED: 'Menunggu Pemeriksa',
      APPROVED: 'Disetujui',
      RECEIVING: 'Sedang diterima',
      RECEIVED: 'Barang diterima',
      POSTED: 'Tercatat',
      SETTLED: 'Selesai',
      REJECTED: 'Ditolak',
      CANCELLED: 'Batal',
    } as Record<string, string>,
  },
  'en-US': {
    findTitle: 'Request a return',
    invoiceNo: 'Invoice number',
    find: 'Find invoice',
    finding: 'Searching…',
    rules:
      'Returns are accepted up to 7 days after the customer received the goods. Every return must be approved by the checker before goods come back or money is refunded.',
    invoiceOf: (no: string, date: string, customer: string | null) =>
      `Invoice ${no} dated ${date}${customer ? ` — ${customer}` : ''}`,
    item: 'Item',
    reached: 'Received by customer',
    returned: 'Already returned',
    canReturn: 'Can return',
    qty: (name: string) => `Return quantity ${name}`,
    reason: (name: string) => `Return reason ${name}`,
    pickReason: 'Choose a reason',
    lastDay: (day: string) => `until ${day}`,
    notes: 'Notes',
    notesOptional: 'Notes (optional)',
    handover: 'How the goods come back',
    brought: 'Customer brings them to the store',
    pickup: (zone: string, fee: string) =>
      `Picked up by the store - ${zone} (pickup fee Rp ${fee})`,
    pickupNote:
      'The Checker decides on a pickup return. The pickup fee is taken off the money returned at settlement.',
    noReasons: 'No return reasons yet. Ask the Owner to add them (module return.sales).',
    nothing: 'Enter a return quantity on at least one item.',
    submit: 'Request return',
    saving: 'Submitting…',
    done: (no: string) => `Return ${no} requested and waiting for the checker.`,
    listTitle: 'Recent returns',
    empty: 'No returns yet.',
    colNo: 'Return no.',
    colInvoice: 'Invoice',
    colCustomer: 'Customer',
    colValue: 'Value',
    colStatus: 'Status',
    colAction: 'Action',
    receive: (no: string) => `Receive goods ${no}`,
    settle: (no: string) => `Settle ${no}`,
    cancel: (no: string) => `Cancel ${no}`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
    status: {
      REQUESTED: 'Waiting for checker',
      APPROVED: 'Approved',
      RECEIVING: 'Receiving',
      RECEIVED: 'Goods received',
      POSTED: 'Recorded',
      SETTLED: 'Settled',
      REJECTED: 'Rejected',
      CANCELLED: 'Cancelled',
    } as Record<string, string>,
  },
} as const;
const trim = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/u, '') : v);
const rupiah = (locale: Locale, v: string) =>
  'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));

export function SalesReturns({
  locale,
  formatDateTime,
}: {
  locale: Locale;
  formatDateTime: (iso: string, style: 'medium') => string;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const can = (p: string) => Boolean(profile?.permissions.includes(p));
  const client = useQueryClient();
  const canReceive = can('return.sales.receive');
  const canSettle = can('return.sales.settle');
  // RFD-01: the Owner/Finance opens a received return to record its transfer back.
  const canPayTransfer = can('return.sales.refund_transfer');
  const canCancel = can('return.sales.create');
  const canAct = canReceive || canSettle || canCancel || canPayTransfer;
  const [invoiceNo, setInvoiceNo] = useState('');
  const [found, setFound] = useState<Eligibility | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  // PICKUP-01: empty = the customer brings the goods; otherwise the pickup zone.
  const [pickupZone, setPickupZone] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const key = useRef<string | null>(null);
  const [receiving, setReceiving] = useState<string | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [received, setReceived] = useState('');

  const list = useQuery({
    queryKey: ['sales-returns', companyId],
    enabled: Boolean(accessToken && companyId && can('return.sales.read')),
    retry: false,
    queryFn: () =>
      apiRequest<{ items: ReturnSummary[] }>('/api/v1/sales-returns', {
        accessToken: accessToken!,
        companyId: companyId!,
      }),
  });

  const zones = useQuery({
    queryKey: ['delivery-zones', 'active', companyId],
    enabled: Boolean(accessToken && companyId && can('master.delivery_zone.read')),
    retry: false,
    queryFn: async () =>
      (
        await apiRequest<{ id: string; name: string; fee: string }[]>('/api/v1/delivery-zones', {
          accessToken: accessToken!,
          companyId: companyId!,
        })
      ).data,
  });

  async function find(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !accessToken || !companyId || !invoiceNo.trim()) return;
    setBusy(true);
    setProblem('');
    setDone('');
    try {
      const r = await apiRequest<Eligibility>(
        `/api/v1/sales-returns/eligibility?${new URLSearchParams({ invoice_no: invoiceNo.trim() })}`,
        { accessToken, companyId },
      );
      setFound(r.data);
      setQty({});
      setReason({});
      setNotes('');
      setPickupZone('');
      key.current = null;
    } catch (e) {
      setFound(null);
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  const picked = found
    ? found.lines.filter((l) => Number(qty[l.sales_invoice_item_id] || 0) > 0)
    : [];
  const needsNote = picked.some(
    (l) => found?.reasons.find((r) => r.id === reason[l.sales_invoice_item_id])?.requires_note,
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !found || !accessToken || !companyId) return;
    if (!picked.length) {
      setProblem(t.nothing);
      return;
    }
    setBusy(true);
    setProblem('');
    key.current ??= crypto.randomUUID();
    try {
      const r = await apiRequest<{ document_no: string }>('/api/v1/sales-returns', {
        method: 'POST',
        accessToken,
        companyId,
        idempotencyKey: key.current,
        body: {
          sales_invoice_id: found.invoice.id,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(pickupZone ? { pickup_zone_id: pickupZone } : {}),
          items: picked.map((l) => ({
            sales_invoice_item_id: l.sales_invoice_item_id,
            qty: qty[l.sales_invoice_item_id],
            reason_code_id: reason[l.sales_invoice_item_id] ?? '',
          })),
        },
      });
      key.current = null;
      setDone(t.done(r.data.document_no));
      setFound(null);
      setInvoiceNo('');
      await client.invalidateQueries({ queryKey: ['sales-returns'] });
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {can('return.sales.create') ? (
        <section className="card stack" aria-label={t.findTitle}>
          <h2>{t.findTitle}</h2>
          <p className="tip-text">{t.rules}</p>
          {done ? <Notice kind="success">{done}</Notice> : null}
          {problem ? <Notice kind="error">{problem}</Notice> : null}
          <form className="filter-form" aria-label={t.find} onSubmit={(e) => void find(e)}>
            <label className="field">
              <span>{t.invoiceNo}</span>
              <input
                required
                maxLength={64}
                value={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
              />
            </label>
            <div className="filter-actions">
              <Button type="submit" disabled={busy}>
                {busy && !found ? t.finding : t.find}
              </Button>
            </div>
          </form>
          {found ? (
            <form className="stack" aria-label={t.submit} onSubmit={(e) => void submit(e)}>
              <p>
                <strong>
                  {t.invoiceOf(
                    found.invoice.document_no,
                    found.invoice.invoice_date,
                    found.invoice.customer_name,
                  )}
                </strong>
              </p>
              {found.problem ? <Notice kind="error">{found.problem}</Notice> : null}
              {!found.reasons.length ? <Notice kind="error">{t.noReasons}</Notice> : null}
              <fieldset disabled={busy} aria-busy={busy} className="stack">
                {found.lines.map((l) => (
                  <div className="card stack" key={l.sales_invoice_item_id}>
                    <strong>{l.description}</strong>
                    <dl className="master-definition-grid">
                      <div>
                        <dt>{t.reached}</dt>
                        <dd>
                          {trim(l.received_qty)} {l.unit}
                        </dd>
                      </div>
                      <div>
                        <dt>{t.returned}</dt>
                        <dd>
                          {trim(l.returned_qty)} {l.unit}
                        </dd>
                      </div>
                      <div>
                        <dt>{t.canReturn}</dt>
                        <dd>
                          {trim(l.returnable_qty)} {l.unit}
                          {l.last_day && !l.blocked_reason ? ` (${t.lastDay(l.last_day)})` : ''}
                        </dd>
                      </div>
                    </dl>
                    {l.blocked_reason ? (
                      <p>{l.blocked_reason}</p>
                    ) : (
                      <div className="form-grid">
                        <label className="field">
                          <span>{t.qty(l.description)}</span>
                          <input
                            inputMode="decimal"
                            value={qty[l.sales_invoice_item_id] ?? ''}
                            onChange={(e) =>
                              setQty((q) => ({
                                ...q,
                                [l.sales_invoice_item_id]: e.target.value.replace(/[^\d.]/gu, ''),
                              }))
                            }
                          />
                        </label>
                        <label className="field">
                          <span>{t.reason(l.description)}</span>
                          <select
                            required={Number(qty[l.sales_invoice_item_id] || 0) > 0}
                            value={reason[l.sales_invoice_item_id] ?? ''}
                            onChange={(e) =>
                              setReason((r) => ({
                                ...r,
                                [l.sales_invoice_item_id]: e.target.value,
                              }))
                            }
                          >
                            <option value="">{t.pickReason}</option>
                            {found.reasons.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                  </div>
                ))}
                <label className="field">
                  <span>{needsNote ? t.notes : t.notesOptional}</span>
                  <textarea
                    required={needsNote}
                    maxLength={500}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
                {zones.data?.length ? (
                  <label className="field">
                    <span>{t.handover}</span>
                    <select
                      value={pickupZone}
                      onChange={(e) => {
                        setPickupZone(e.target.value);
                        key.current = null;
                      }}
                    >
                      <option value="">{t.brought}</option>
                      {zones.data.map((z) => (
                        <option key={z.id} value={z.id}>
                          {t.pickup(z.name, String(Number(z.fee)))}
                        </option>
                      ))}
                    </select>
                    {pickupZone ? <small>{t.pickupNote}</small> : null}
                  </label>
                ) : null}
                <div>
                  <Button type="submit" disabled={Boolean(found.problem)}>
                    {busy ? t.saving : t.submit}
                  </Button>
                </div>
              </fieldset>
            </form>
          ) : null}
        </section>
      ) : null}
      {can('return.sales.read') ? (
        <section className="card stack" aria-label={t.listTitle}>
          <h2>{t.listTitle}</h2>
          {received ? <Notice kind="success">{received}</Notice> : null}
          {receiving && accessToken && companyId ? (
            <ReceiveReturn
              key={receiving}
              locale={locale}
              returnId={receiving}
              accessToken={accessToken}
              companyId={companyId}
              onClose={() => setReceiving(null)}
              onDone={(message) => {
                setReceiving(null);
                setReceived(message);
                void client.invalidateQueries({ queryKey: ['sales-returns'] });
                void client.invalidateQueries({ queryKey: ['sales-return'] });
              }}
            />
          ) : null}
          {cancelling && accessToken && companyId ? (
            <CancelReturn
              key={cancelling}
              locale={locale}
              returnId={cancelling}
              accessToken={accessToken}
              companyId={companyId}
              onClose={() => setCancelling(null)}
              onDone={(message) => {
                setCancelling(null);
                setReceived(message);
                void client.invalidateQueries({ queryKey: ['sales-returns'] });
                void client.invalidateQueries({ queryKey: ['sales-return'] });
              }}
            />
          ) : null}
          {settling && accessToken && companyId ? (
            <SettleReturn
              key={settling}
              locale={locale}
              returnId={settling}
              canSettle={canSettle}
              accessToken={accessToken}
              companyId={companyId}
              onClose={() => setSettling(null)}
              onDone={(message) => {
                setSettling(null);
                setReceived(message);
                void client.invalidateQueries({ queryKey: ['sales-returns'] });
                void client.invalidateQueries({ queryKey: ['sales-return-settlement'] });
              }}
            />
          ) : null}
          {list.data?.data.items.length ? (
            <div className="table-wrap" tabIndex={0}>
              <table aria-label={t.listTitle}>
                <thead>
                  <tr>
                    <th scope="col">{t.colNo}</th>
                    <th scope="col">{t.colInvoice}</th>
                    <th scope="col">{t.colCustomer}</th>
                    <th scope="col" className="num">
                      {t.colValue}
                    </th>
                    <th scope="col">{t.colStatus}</th>
                    {canAct ? <th scope="col">{t.colAction}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {list.data.data.items.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <span className="nowrap">{r.document_no}</span>
                        <span className="inventory-secondary">
                          {formatDateTime(r.requested_at, 'medium')}
                        </span>
                      </td>
                      <td className="nowrap">{r.invoice_no}</td>
                      <td>{r.customer_name ?? '—'}</td>
                      <td className="num">{rupiah(locale, r.return_value)}</td>
                      <td>
                        <StatusBadge status={r.status}>
                          {t.status[r.status] ?? r.status}
                        </StatusBadge>
                      </td>
                      {canAct ? (
                        <td>
                          <div className="compact-actions">
                            {canReceive && (r.status === 'APPROVED' || r.status === 'RECEIVING') ? (
                              <Button
                                type="button"
                                aria-label={t.receive(r.document_no)}
                                onClick={() => {
                                  setReceived('');
                                  setSettling(null);
                                  setCancelling(null);
                                  setReceiving(r.id);
                                }}
                              >
                                {t.receive('').trim()}
                              </Button>
                            ) : null}
                            {canCancel && r.status === 'APPROVED' ? (
                              <Button
                                type="button"
                                className="secondary"
                                aria-label={t.cancel(r.document_no)}
                                onClick={() => {
                                  setReceived('');
                                  setReceiving(null);
                                  setSettling(null);
                                  setCancelling(r.id);
                                }}
                              >
                                {t.cancel('').trim()}
                              </Button>
                            ) : null}
                            {(canSettle || canPayTransfer) && r.status === 'RECEIVED' ? (
                              <Button
                                type="button"
                                aria-label={t.settle(r.document_no)}
                                onClick={() => {
                                  setReceived('');
                                  setReceiving(null);
                                  setCancelling(null);
                                  setSettling(r.id);
                                }}
                              >
                                {t.settle('').trim()}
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
          ) : list.isSuccess ? (
            <p>{t.empty}</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
