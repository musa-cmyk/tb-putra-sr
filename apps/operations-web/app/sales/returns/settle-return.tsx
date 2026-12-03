'use client';

import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';

// RET-06 (Owner decisions 2026-11-26 RET-04 and 2026-12-03): once all goods are back, the cashier
// settles the return. The value first reduces what the customer still owes on the invoice; the
// rest is paid back in cash from the cashier's own open drawer. No second approval.
export type SettlementPreview = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  invoice_no: string;
  return_value: string;
  invoice_owed: string;
  offset_amount: string;
  refund_amount: string;
  drawer: { id: string; document_no: string } | null;
  problem: string | null;
};

const text = {
  'id-ID': {
    title: (no: string) => `Selesaikan retur ${no}`,
    loading: 'Memuat retur…',
    value: 'Nilai retur',
    owed: (no: string) => `Sisa utang pelanggan di faktur ${no}`,
    offset: 'Memotong utang pelanggan',
    refund: 'Uang tunai dikembalikan',
    drawer: 'Dari laci kas',
    noRefund: 'Tidak ada uang yang keluar; seluruh nilai retur memotong utang pelanggan.',
    giveCash: (amount: string) => `Serahkan ${amount} tunai kepada pelanggan setelah menyimpan.`,
    submit: 'Selesaikan retur',
    saving: 'Menyimpan…',
    close: 'Tutup',
    done: (no: string) => `Retur ${no} selesai.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: (no: string) => `Settle return ${no}`,
    loading: 'Loading return…',
    value: 'Return value',
    owed: (no: string) => `Customer still owes on invoice ${no}`,
    offset: 'Reduces what the customer owes',
    refund: 'Cash paid back',
    drawer: 'From cash drawer',
    noRefund: 'No cash goes out; the whole return value reduces what the customer owes.',
    giveCash: (amount: string) => `Hand ${amount} in cash to the customer after saving.`,
    submit: 'Settle return',
    saving: 'Saving…',
    close: 'Close',
    done: (no: string) => `Return ${no} settled.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const rupiah = (locale: Locale, v: string) =>
  'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));

export function SettleReturn({
  locale,
  returnId,
  accessToken,
  companyId,
  onDone,
  onClose,
}: {
  locale: Locale;
  returnId: string;
  accessToken: string;
  companyId: string;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const key = useRef<string | null>(null);
  const preview = useQuery({
    queryKey: ['sales-return-settlement', companyId, returnId],
    retry: false,
    queryFn: () =>
      apiRequest<SettlementPreview>(
        `/api/v1/sales-returns/${encodeURIComponent(returnId)}/settlement`,
        { accessToken, companyId },
      ),
  });
  const p = preview.data?.data;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !p || p.problem) return;
    setBusy(true);
    setProblem('');
    key.current ??= crypto.randomUUID();
    try {
      const r = await apiRequest<{ document_no: string }>(
        `/api/v1/sales-returns/${encodeURIComponent(p.id)}/settle`,
        {
          method: 'POST',
          accessToken,
          companyId,
          idempotencyKey: key.current,
          body: { expected_version: p.version_no },
        },
      );
      key.current = null;
      onDone(t.done(r.data.document_no));
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  if (preview.isError)
    return (
      <Notice kind="error">
        {preview.error instanceof ApiError ? preview.error.message : t.unknown}
      </Notice>
    );
  if (!p) return <p>{t.loading}</p>;
  const refunding = Number(p.refund_amount) > 0;
  return (
    <form
      className="card stack"
      aria-label={t.title(p.document_no)}
      onSubmit={(e) => void submit(e)}
    >
      <h3>{t.title(p.document_no)}</h3>
      {p.problem ? <Notice kind="error">{p.problem}</Notice> : null}
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      <dl className="master-definition-grid">
        <div>
          <dt>{t.value}</dt>
          <dd>{rupiah(locale, p.return_value)}</dd>
        </div>
        <div>
          <dt>{t.owed(p.invoice_no)}</dt>
          <dd>{rupiah(locale, p.invoice_owed)}</dd>
        </div>
        <div>
          <dt>{t.offset}</dt>
          <dd>{rupiah(locale, p.offset_amount)}</dd>
        </div>
        <div>
          <dt>{t.refund}</dt>
          <dd>
            <strong>{rupiah(locale, p.refund_amount)}</strong>
          </dd>
        </div>
        {refunding && p.drawer ? (
          <div>
            <dt>{t.drawer}</dt>
            <dd>{p.drawer.document_no}</dd>
          </div>
        ) : null}
      </dl>
      <p>{refunding ? t.giveCash(rupiah(locale, p.refund_amount)) : t.noRefund}</p>
      <div className="compact-actions">
        <Button type="submit" disabled={busy || Boolean(p.problem)}>
          {busy ? t.saving : t.submit}
        </Button>
        <Button type="button" className="secondary" onClick={onClose}>
          {t.close}
        </Button>
      </div>
    </form>
  );
}
