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

// CRD-01b (Owner decisions 2026-11-22 CR-01..CR-03). Before a credit sale is posted the cashier
// sees the customer's limit, current debt and late invoices. A sale over the limit, or for a
// customer with an invoice more than 7 days late, needs the Pemeriksa's approval under
// Persetujuan; the exception covers this one sale until the end of the day.

export type CreditReason = 'OVER_LIMIT' | 'OVERDUE';
export type CreditCheck = {
  order: {
    id: string;
    document_no: string;
    status: string;
    version_no: number;
    grand_total: string;
    settlement_intent: 'CASH' | 'CREDIT' | null;
  };
  credit_allowed: boolean;
  profile: { credit_limit: string; payment_term_days: number } | null;
  exposure: {
    outstanding: string;
    overdue_invoices: number;
    overdue_amount: string;
    grace_days: number;
    after_sale: string;
  } | null;
  due_date_if_posted_today: string | null;
  reasons: CreditReason[];
  needs_override: boolean;
  override_ready: boolean;
  reason_codes: { id: string; name: string; requires_note: boolean }[];
  current: {
    id: string;
    status: 'REQUESTED' | 'APPROVED' | 'USED';
    approval_request_id: string | null;
    approval_status: string | null;
    expires_at: string | null;
    expired: boolean;
    order_version: number;
  } | null;
};

const text = {
  'id-ID': {
    title: 'Kredit / tempo penjualan',
    intro:
      'Penjualan kredit dicatat sebagai utang pelanggan dan dibayar nanti lewat menu Pembayaran. Batas kredit dan faktur yang telat dibayar diperiksa lagi saat pembukuan.',
    back: 'Kembali ke penjualan',
    loading: 'Memuat keadaan kredit…',
    sale: 'Penjualan',
    total: 'Total penjualan',
    limit: 'Batas kredit',
    debt: 'Utang pelanggan sekarang',
    after: 'Utang jika penjualan ini dibukukan',
    late: 'Faktur telat lebih dari {days} hari',
    none: 'Tidak ada',
    term: 'Tempo',
    days: 'hari',
    due: 'Jatuh tempo bila dibukukan hari ini',
    notAllowed:
      'Pelanggan ini belum boleh kredit/tempo. Minta Pemilik mengatur batas kredit dan lama tempo di halaman pelanggan, atau gunakan pembayaran tunai.',
    notCredit: 'Penjualan ini memakai pembayaran tunai.',
    ok: 'Penjualan ini masih dalam batas kredit. Lanjutkan pembukuan dari halaman penjualan.',
    ready:
      'Pengecualian kredit sudah disetujui Pemeriksa. Lanjutkan pembukuan dari halaman penjualan hari ini.',
    used: 'Pengecualian kredit sudah dipakai untuk penjualan ini.',
    reasons: {
      OVER_LIMIT: 'Utang pelanggan akan melewati batas kredit.',
      OVERDUE: 'Pelanggan punya faktur yang telat dibayar.',
    } satisfies Record<CreditReason, string>,
    needs: 'Penjualan ini perlu persetujuan Pemeriksa sebelum bisa dibukukan sebagai kredit.',
    reason: 'Alasan pengecualian',
    choose: 'Pilih alasan',
    note: 'Catatan',
    noteRequired: 'Catatan (wajib untuk alasan ini)',
    submit: 'Minta persetujuan Pemeriksa',
    sending: 'Mengirim pengajuan…',
    sent: 'Pengajuan terkirim. Minta Pemeriksa menyetujuinya di menu Persetujuan.',
    pending: 'Pengajuan pengecualian sedang menunggu persetujuan Pemeriksa.',
    open: 'Buka persetujuan',
    noReasons:
      'Belum ada alasan pengecualian kredit (modul sales.credit_override). Minta Pemilik menambahkannya di menu Kode alasan.',
    noPermission: 'Akun Anda tidak boleh mengajukan pengecualian kredit.',
    context: 'Pilih cabang, gudang, dan loket dulu.',
    selectContext: 'Pilih tempat kerja',
    unknown: 'Data belum bisa dimuat atau dikirim. Muat ulang halaman lalu coba lagi.',
  },
  'en-US': {
    title: 'Sale on credit',
    intro:
      'A credit sale becomes customer debt that is paid later under Payments. The credit limit and late invoices are checked again when posting.',
    back: 'Back to the sale',
    loading: 'Loading credit status…',
    sale: 'Sale',
    total: 'Sale total',
    limit: 'Credit limit',
    debt: 'Customer debt now',
    after: 'Debt if this sale is posted',
    late: 'Invoices more than {days} days late',
    none: 'None',
    term: 'Term',
    days: 'days',
    due: 'Due date if posted today',
    notAllowed:
      'This customer is not allowed credit yet. Ask the owner to set a credit limit and term on the customer page, or use cash payment.',
    notCredit: 'This sale is paid in cash.',
    ok: 'This sale is within the credit limit. Continue posting from the sale page.',
    ready: 'The checker approved a credit exception. Post the sale from the sale page today.',
    used: 'The credit exception was already used for this sale.',
    reasons: {
      OVER_LIMIT: 'Customer debt would exceed the credit limit.',
      OVERDUE: 'The customer has an invoice paid late.',
    } satisfies Record<CreditReason, string>,
    needs: 'This sale needs the checker’s approval before it can be posted on credit.',
    reason: 'Exception reason',
    choose: 'Choose a reason',
    note: 'Note',
    noteRequired: 'Note (required for this reason)',
    submit: 'Ask the checker to approve',
    sending: 'Sending request…',
    sent: 'Request sent. Ask the checker to approve it under Approvals.',
    pending: 'A credit exception is waiting for the checker.',
    open: 'Open approval',
    noReasons:
      'No credit exception reasons exist yet (module sales.credit_override). Ask the owner to add one under Reason codes.',
    noPermission: 'Your account cannot request a credit exception.',
    context: 'Choose a branch, warehouse and counter first.',
    selectContext: 'Choose workplace',
    unknown: 'The data could not be loaded or sent. Reload the page and try again.',
  },
} as const;

const money = (value: string, locale: Locale) =>
  'Rp ' + formatSalesDecimal(value.replace(/\.00$/u, ''), locale);

/** Limit, debt and due date of one credit sale; used on this page and in the posting panel. */
export function CreditFacts({ data, locale }: { data: CreditCheck; locale: Locale }) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  if (!data.profile || !data.exposure) return null;
  // Projections only make sense before posting; a posted sale is already in the debt.
  const open = ['DRAFT', 'RETURNED', 'CONFIRMED', 'APPROVED'].includes(data.order.status);
  return (
    <dl className="master-definition-grid">
      <div>
        <dt>{t.total}</dt>
        <dd>{money(data.order.grand_total, locale)}</dd>
      </div>
      <div>
        <dt>{t.limit}</dt>
        <dd>{money(data.profile.credit_limit, locale)}</dd>
      </div>
      <div>
        <dt>{t.debt}</dt>
        <dd>{money(data.exposure.outstanding, locale)}</dd>
      </div>
      {open ? (
        <div>
          <dt>{t.after}</dt>
          <dd>{money(data.exposure.after_sale, locale)}</dd>
        </div>
      ) : null}
      <div>
        <dt>{t.late.replace('{days}', String(data.exposure.grace_days))}</dt>
        <dd>
          {data.exposure.overdue_invoices
            ? `${data.exposure.overdue_invoices} (${money(data.exposure.overdue_amount, locale)})`
            : t.none}
        </dd>
      </div>
      <div>
        <dt>{t.term}</dt>
        <dd>
          {data.profile.payment_term_days} {t.days}
        </dd>
      </div>
      {open && data.due_date_if_posted_today ? (
        <div>
          <dt>{t.due}</dt>
          <dd>{data.due_date_if_posted_today}</dd>
        </div>
      ) : null}
    </dl>
  );
}

export function SalesCreditView({
  data,
  locale,
  canRequest,
  busy,
  sent,
  problem,
  onSubmit,
}: {
  data: CreditCheck;
  locale: Locale;
  canRequest: boolean;
  busy: boolean;
  sent: boolean;
  problem: string | null;
  onSubmit: (input: { reason_code_id: string; note: string }) => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const reason = data.reason_codes.find((row) => row.id === reasonId);
  const noteMissing = Boolean(reason?.requires_note) && !note.trim();
  const pending =
    data.current?.status === 'REQUESTED' &&
    ['PENDING', 'IN_REVIEW'].includes(data.current.approval_status ?? '');
  const used = data.current?.status === 'USED' || data.order.status === 'POSTED';
  const showForm =
    data.credit_allowed &&
    data.needs_override &&
    !pending &&
    !used &&
    ['CONFIRMED', 'APPROVED'].includes(data.order.status);
  return (
    <section className="card stack" aria-labelledby="credit-heading">
      <h2 id="credit-heading">
        {t.sale} {data.order.document_no}
      </h2>
      {data.order.settlement_intent !== 'CREDIT' ? <Notice>{t.notCredit}</Notice> : null}
      {data.order.settlement_intent === 'CREDIT' && !data.credit_allowed ? (
        <Notice kind="error">{t.notAllowed}</Notice>
      ) : null}
      <CreditFacts data={data} locale={locale} />
      {used && data.current?.status === 'USED' ? <Notice kind="success">{t.used}</Notice> : null}
      {!used && data.override_ready ? <Notice kind="success">{t.ready}</Notice> : null}
      {!used && data.credit_allowed && !data.reasons.length ? (
        <Notice kind="success">{t.ok}</Notice>
      ) : null}
      {data.needs_override && !used
        ? data.reasons.map((code) => (
            <Notice key={code} kind="error">
              {t.reasons[code]}
            </Notice>
          ))
        : null}
      {sent ? <Notice kind="success">{t.sent}</Notice> : null}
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
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {showForm && !canRequest ? <Notice kind="error">{t.noPermission}</Notice> : null}
      {showForm && canRequest && data.reason_codes.length === 0 ? (
        <Notice kind="error">{t.noReasons}</Notice>
      ) : null}
      {showForm && canRequest && data.reason_codes.length > 0 ? (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!reasonId || noteMissing || busy) return;
            onSubmit({ reason_code_id: reasonId, note: note.trim() });
          }}
        >
          <p>{t.needs}</p>
          <div className="field">
            <label htmlFor="credit-reason">{t.reason}</label>
            <select
              id="credit-reason"
              required
              value={reasonId}
              onChange={(event) => setReasonId(event.target.value)}
            >
              <option value="">{t.choose}</option>
              {data.reason_codes.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="credit-note">{reason?.requires_note ? t.noteRequired : t.note}</label>
            <textarea
              id="credit-note"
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

export function SalesCredit({ orderId }: { orderId: string }) {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const context = profile?.session.context;
  const [data, setData] = useState<CreditCheck | null>(null);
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
      const response = await apiRequest<CreditCheck>(
        `/api/v1/sales-orders/${encodeURIComponent(orderId)}/credit-check`,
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
      await apiRequest(`/api/v1/sales-orders/${encodeURIComponent(orderId)}/credit-override`, {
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
    <Protected permission="sales.order.post">
      <AppHeader />
      <PageShell eyebrow="CRD-01b" title={t.title} help={t.intro}>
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
          <SalesCreditView
            data={data}
            locale={locale}
            canRequest={Boolean(profile?.permissions.includes('sales.order.credit_override'))}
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
