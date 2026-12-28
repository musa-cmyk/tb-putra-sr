'use client';

import Link from 'next/link';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppHeader } from '../../../../components/app-header';
import { Protected } from '../../../../components/protected';
import { ApiError, apiRequest } from '../../../../lib/api';
import { useLocale, type Locale } from '../../../../lib/i18n';
import { useSession } from '../../../../providers';
import { formatSalesDecimal } from '../../sales-decimal';
import { HeaderActions, IconLink } from '../../../../components/tidy';

// VOID-01 (Owner decisions 2026-11-22; Lock API SAL-09). The cashier asks to void a sale posted
// today; nothing changes until the Pemeriksa approves it under Persetujuan. Then stock comes
// back, the invoice is reversed and any cash paid leaves the cashier's open drawer.

type Blocker =
  | 'NOT_POSTED'
  | 'NOT_PICKUP'
  | 'NOT_TODAY'
  | 'NON_CASH_PAYMENT'
  | 'DRAWER_REQUIRED'
  | 'DRAWER_SHORT'
  | 'PENDING_REQUEST'
  | 'HAS_RETURN';
export type VoidContext = {
  order: { id: string; document_no: string; status: string; version_no: number };
  invoice: { document_no: string; original_amount: string; invoice_date: string } | null;
  refund_amount: string;
  drawer: { id: string; document_no: string; expected_amount: string } | null;
  eligible: boolean;
  blockers: Blocker[];
  reasons: { id: string; name: string; requires_note: boolean }[];
  current: {
    id: string;
    status: 'REQUESTED' | 'POSTED';
    approval_request_id: string | null;
    approval_status: string | null;
    refund_amount: string;
    requested_at: string;
    posted_at: string | null;
  } | null;
};

const text = {
  'id-ID': {
    title: 'Batalkan penjualan',
    intro:
      'Pembatalan hanya untuk penjualan hari ini dan baru berlaku setelah Pemeriksa menyetujuinya di menu Persetujuan. Setelah disetujui, barang kembali ke stok, faktur dibalik, dan uang yang sudah dibayar dikembalikan dari laci kas Anda.',
    back: 'Kembali ke penjualan',
    loading: 'Memuat keadaan penjualan…',
    sale: 'Penjualan',
    invoice: 'Faktur',
    total: 'Total faktur',
    refund: 'Uang dikembalikan ke pembeli',
    noRefund: 'Belum ada pembayaran; tidak ada uang yang dikembalikan.',
    drawer: 'Dari laci kas',
    drawerCash: 'uang di laci',
    reason: 'Alasan pembatalan',
    choose: 'Pilih alasan',
    note: 'Catatan',
    noteRequired: 'Catatan (wajib untuk alasan ini)',
    submit: 'Ajukan pembatalan',
    sending: 'Mengirim pengajuan…',
    sent: 'Pengajuan terkirim. Minta Pemeriksa menyetujuinya di menu Persetujuan.',
    pending: 'Pengajuan pembatalan sedang menunggu persetujuan Pemeriksa.',
    open: 'Buka persetujuan',
    done: 'Penjualan ini sudah dibatalkan.',
    noReasons:
      'Belum ada alasan pembatalan (modul sales.void). Minta Pemilik menambahkannya di menu Kode alasan.',
    blockers: {
      NOT_POSTED: 'Hanya penjualan yang sudah dibukukan yang bisa dibatalkan.',
      NOT_PICKUP: 'Pembatalan penjualan antar belum tersedia.',
      NOT_TODAY: 'Penjualan hanya bisa dibatalkan pada hari yang sama.',
      NON_CASH_PAYMENT: 'Penjualan dengan pembayaran non-tunai belum bisa dibatalkan di sini.',
      DRAWER_REQUIRED: 'Buka laci kas Anda di loket ini dulu untuk mengembalikan uang pembeli.',
      DRAWER_SHORT: 'Uang di laci kas tidak cukup untuk dikembalikan.',
      PENDING_REQUEST: 'Sudah ada pengajuan yang menunggu Pemeriksa.',
      HAS_RETURN: 'Penjualan ini sudah punya retur; selesaikan lewat menu Retur, bukan pembatalan.',
    } satisfies Record<Blocker, string>,
    context: 'Pilih cabang, gudang, dan loket dulu.',
    selectContext: 'Pilih tempat kerja',
    unknown: 'Pengajuan belum bisa dikirim. Muat ulang halaman lalu coba lagi.',
  },
  'en-US': {
    title: 'Void this sale',
    intro:
      'Only a sale posted today can be voided, and only after the checker approves it under Approvals. Then the stock comes back, the invoice is reversed and any cash paid is returned from your drawer.',
    back: 'Back to the sale',
    loading: 'Loading the sale…',
    sale: 'Sale',
    invoice: 'Invoice',
    total: 'Invoice total',
    refund: 'Cash returned to the buyer',
    noRefund: 'Nothing was paid yet; no cash is returned.',
    drawer: 'From cash drawer',
    drawerCash: 'cash in drawer',
    reason: 'Void reason',
    choose: 'Choose a reason',
    note: 'Note',
    noteRequired: 'Note (required for this reason)',
    submit: 'Request void',
    sending: 'Sending request…',
    sent: 'Request sent. Ask the checker to approve it under Approvals.',
    pending: 'A void request is waiting for the checker.',
    open: 'Open approval',
    done: 'This sale has been voided.',
    noReasons:
      'No void reasons exist yet (module sales.void). Ask the owner to add one under Reason codes.',
    blockers: {
      NOT_POSTED: 'Only a posted sale can be voided.',
      NOT_PICKUP: 'Voiding a delivery sale is not available yet.',
      NOT_TODAY: 'A sale can only be voided on the same day.',
      NON_CASH_PAYMENT: 'A sale paid by non-cash methods cannot be voided here yet.',
      DRAWER_REQUIRED: 'Open your cash drawer at this counter first to return the cash.',
      DRAWER_SHORT: 'There is not enough cash in the drawer to return.',
      PENDING_REQUEST: 'A request is already waiting for the checker.',
      HAS_RETURN: 'This sale already has a return; settle it in Returns instead of voiding.',
    } satisfies Record<Blocker, string>,
    context: 'Choose a branch, warehouse and counter first.',
    selectContext: 'Choose workplace',
    unknown: 'The request could not be sent. Reload the page and try again.',
  },
} as const;

const money = (value: string, locale: Locale) =>
  'Rp ' + formatSalesDecimal(value.replace(/\.00$/u, ''), locale);
const isZero = (value: string) => /^0+(?:\.0+)?$/u.test(value);

export function SalesVoidView({
  data,
  locale,
  busy,
  sent,
  problem,
  onSubmit,
}: {
  data: VoidContext;
  locale: Locale;
  busy: boolean;
  sent: boolean;
  problem: string | null;
  onSubmit: (input: { reason_code_id: string; note: string }) => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const reason = data.reasons.find((row) => row.id === reasonId);
  const noteMissing = Boolean(reason?.requires_note) && !note.trim();
  const pending =
    data.current?.status === 'REQUESTED' &&
    ['PENDING', 'IN_REVIEW'].includes(data.current.approval_status ?? '');
  const done = data.current?.status === 'POSTED' || data.order.status === 'VOID';
  return (
    <section className="card stack" aria-labelledby="void-heading">
      <h2 id="void-heading">
        {t.sale} {data.order.document_no}
      </h2>
      {data.invoice ? (
        <dl className="master-definition-grid">
          <div>
            <dt>{t.invoice}</dt>
            <dd>{data.invoice.document_no}</dd>
          </div>
          <div>
            <dt>{t.total}</dt>
            <dd>{money(data.invoice.original_amount, locale)}</dd>
          </div>
          <div>
            <dt>{t.refund}</dt>
            <dd>{isZero(data.refund_amount) ? t.noRefund : money(data.refund_amount, locale)}</dd>
          </div>
          {data.drawer && !isZero(data.refund_amount) ? (
            <div>
              <dt>{t.drawer}</dt>
              <dd>
                {data.drawer.document_no} ({t.drawerCash}{' '}
                {money(data.drawer.expected_amount, locale)})
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {done ? <Notice kind="success">{t.done}</Notice> : null}
      {sent && !done ? <Notice kind="success">{t.sent}</Notice> : null}
      {pending && !sent ? (
        <Notice>
          {t.pending}{' '}
          {data.current?.approval_request_id ? (
            <Link
              className="button-link secondary-link"
              href={{ pathname: `/approvals/${data.current.approval_request_id}` }}
            >
              {t.open}
            </Link>
          ) : null}
        </Notice>
      ) : null}
      {!done && !pending
        ? data.blockers
            .filter((code) => code !== 'PENDING_REQUEST')
            .map((code) => (
              <Notice key={code} kind="error">
                {t.blockers[code]}
              </Notice>
            ))
        : null}
      {!done && !pending && data.blockers.length === 0 && data.reasons.length === 0 ? (
        <Notice kind="error">{t.noReasons}</Notice>
      ) : null}
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {data.eligible && !pending && !done ? (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!reasonId || noteMissing || busy) return;
            onSubmit({ reason_code_id: reasonId, note: note.trim() });
          }}
        >
          <div className="field">
            <label htmlFor="void-reason">{t.reason}</label>
            <select
              id="void-reason"
              required
              value={reasonId}
              onChange={(event) => setReasonId(event.target.value)}
            >
              <option value="">{t.choose}</option>
              {data.reasons.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="void-note">{reason?.requires_note ? t.noteRequired : t.note}</label>
            <textarea
              id="void-note"
              maxLength={500}
              rows={3}
              required={Boolean(reason?.requires_note)}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          <div className="page-actions">
            <Button type="submit" disabled={busy || !reasonId || noteMissing}>
              {busy ? t.sending : t.submit}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

export function SalesVoid({ orderId }: { orderId: string }) {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const context = profile?.session.context;
  const [data, setData] = useState<VoidContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // One key per request; a retry after an uncertain result reuses it (no second request).
  const intent = useRef<{ value: string; key: string } | null>(null);
  const ready = Boolean(
    accessToken && context?.branch_id && context.warehouse_id && context.counter_id,
  );
  const options = useCallback(
    () => ({
      accessToken: accessToken!,
      companyId: context!.company_id,
      posContext: {
        branch_id: context!.branch_id!,
        warehouse_id: context!.warehouse_id!,
        counter_id: context!.counter_id!,
      },
    }),
    [accessToken, context],
  );
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiRequest<VoidContext>(
        `/api/v1/sales-orders/${encodeURIComponent(orderId)}/void-context`,
        options(),
      );
      setData(response.data);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : t.unknown);
    } finally {
      setLoading(false);
    }
  }, [orderId, options, t.unknown]);
  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);

  async function submit(input: { reason_code_id: string; note: string }) {
    if (!data || busy) return;
    setBusy(true);
    setProblem(null);
    const value = JSON.stringify([data.order.version_no, input]);
    if (intent.current?.value !== value) intent.current = { value, key: crypto.randomUUID() };
    try {
      await apiRequest(`/api/v1/sales-orders/${encodeURIComponent(orderId)}/void`, {
        ...options(),
        method: 'POST',
        idempotencyKey: intent.current.key,
        body: {
          expected_version: data.order.version_no,
          reason_code_id: input.reason_code_id,
          ...(input.note ? { note: input.note } : {}),
        },
      });
      intent.current = null;
      setSent(true);
      await load();
    } catch (error) {
      if (error instanceof ApiError && (error.status ?? 500) < 500) intent.current = null;
      setProblem(error instanceof ApiError ? error.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Protected permission="sales.order.void">
      <AppHeader />
      <PageShell eyebrow="VOID-01" title={t.title} help={t.intro}>
        <HeaderActions>
          <IconLink icon="back" label={t.back} href={{ pathname: `/sales/orders/${orderId}` }} />
        </HeaderActions>
        {!ready ? (
          <Notice kind="error">
            {t.context}{' '}
            <Link className="button-link secondary-link" href="/select-context">
              {t.selectContext}
            </Link>
          </Notice>
        ) : null}
        {loading && !data ? (
          <p role="status" className="loading-text">
            {t.loading}
          </p>
        ) : null}
        {data ? (
          <SalesVoidView
            data={data}
            locale={locale}
            busy={busy}
            sent={sent}
            problem={problem}
            onSubmit={(input) => void submit(input)}
          />
        ) : problem ? (
          <Notice kind="error">{problem}</Notice>
        ) : null}
      </PageShell>
    </Protected>
  );
}
