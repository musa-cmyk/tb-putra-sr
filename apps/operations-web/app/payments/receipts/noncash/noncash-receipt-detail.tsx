'use client';

import { Notice, StatusBadge } from '@tbpsr/ui';
import { useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../../lib/api';
import { useLocale, type Locale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import { formatSalesDecimal } from '../../../sales/orders/sales-decimal';
import { HeaderActions, IconLink } from '../../../components/tidy';

// PAY-LIST-02: read one transfer/QRIS receipt (PAY-NC-01b) opened from the payment list.
// GET /api/v1/payment-receipts/{id} returns kind NONCASH for these receipts.

export type NonCashReceiptDetailData = {
  id: string;
  kind: 'NONCASH';
  document_no: string;
  status: string;
  total_amount: string;
  method: { code: string; name: string; type: 'BANK_TRANSFER' | 'QRIS' };
  bank: { code: string; name: string } | null;
  reference_no: string;
  invoice: { document_no: string; original_amount: string; remaining_amount: string };
  posting: { posted_at: string } | null;
};

const text = {
  'id-ID': {
    back: 'Daftar pembayaran',
    document: 'Nomor bukti',
    status: 'Keadaan',
    method: 'Cara bayar',
    bank: 'Rekening tujuan',
    reference: 'Nomor referensi',
    amount: 'Jumlah',
    invoice: 'Faktur',
    invoiceTotal: 'Nilai faktur',
    remaining: 'Sisa tagihan sekarang',
    posted: 'Dicatat lunas',
    states: { DRAFT: 'Konsep', POSTED: 'Tercatat lunas' } as Record<string, string>,
    loading: 'Memuat bukti pembayaran…',
    unknown: 'Bukti pembayaran tidak dapat dimuat.',
    notNoncash: 'Ini bukan pembayaran transfer/QRIS.',
  },
  'en-US': {
    back: 'Payment list',
    document: 'Receipt number',
    status: 'Status',
    method: 'Payment method',
    bank: 'Destination account',
    reference: 'Reference number',
    amount: 'Amount',
    invoice: 'Invoice',
    invoiceTotal: 'Invoice total',
    remaining: 'Remaining now',
    posted: 'Recorded as paid',
    states: { DRAFT: 'Draft', POSTED: 'Recorded as paid' } as Record<string, string>,
    loading: 'Loading payment receipt…',
    unknown: 'The payment receipt could not be loaded.',
    notNoncash: 'This is not a transfer/QRIS payment.',
  },
} as const;

const money = (value: string, locale: Locale) =>
  'Rp ' + formatSalesDecimal(value.replace(/\.00$/u, ''), locale);

export function NonCashReceiptView({
  data,
  locale,
  formatDateTime,
}: {
  data: NonCashReceiptDetailData;
  locale: Locale;
  formatDateTime: (value: string) => string;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  return (
    <section className="card stack">
      <dl className="master-definition-grid">
        <div>
          <dt>{t.document}</dt>
          <dd className="mono">{data.document_no}</dd>
        </div>
        <div>
          <dt>{t.status}</dt>
          <dd>
            <StatusBadge status={data.status}>{t.states[data.status] ?? data.status}</StatusBadge>
          </dd>
        </div>
        <div>
          <dt>{t.amount}</dt>
          <dd>
            <strong>{money(data.total_amount, locale)}</strong>
          </dd>
        </div>
        <div>
          <dt>{t.method}</dt>
          <dd>{data.method.name}</dd>
        </div>
        {data.bank ? (
          <div>
            <dt>{t.bank}</dt>
            <dd>{data.bank.name}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t.reference}</dt>
          <dd className="mono">{data.reference_no}</dd>
        </div>
        <div>
          <dt>{t.invoice}</dt>
          <dd className="mono">{data.invoice.document_no}</dd>
        </div>
        <div>
          <dt>{t.invoiceTotal}</dt>
          <dd>{money(data.invoice.original_amount, locale)}</dd>
        </div>
        <div>
          <dt>{t.remaining}</dt>
          <dd>{money(data.invoice.remaining_amount, locale)}</dd>
        </div>
        {data.posting ? (
          <div>
            <dt>{t.posted}</dt>
            <dd>{formatDateTime(data.posting.posted_at)}</dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

export function NonCashReceiptDetail({ id }: { id: string }) {
  const { locale, formatDateTime } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const [data, setData] = useState<NonCashReceiptDetailData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!accessToken || !companyId || !id) return;
    let live = true;
    apiRequest<NonCashReceiptDetailData>(`/api/v1/payment-receipts/${encodeURIComponent(id)}`, {
      accessToken,
      companyId,
    })
      .then((r) => {
        if (!live) return;
        if (r.data.kind !== 'NONCASH') setProblem(t.notNoncash);
        else setData(r.data);
      })
      .catch((error: unknown) => {
        if (live) setProblem(error instanceof ApiError ? error.message : t.unknown);
      });
    return () => {
      live = false;
    };
  }, [accessToken, companyId, id, t.notNoncash, t.unknown]);
  return (
    <div className="stack">
      <HeaderActions>
        <IconLink icon="back" label={t.back} href="/payments/receipts" />
      </HeaderActions>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {!data && !problem ? (
        <p role="status" className="loading-text">
          {t.loading}
        </p>
      ) : null}
      {data ? (
        <NonCashReceiptView
          data={data}
          locale={locale}
          formatDateTime={(v) => formatDateTime(v, 'medium')}
        />
      ) : null}
    </div>
  );
}
