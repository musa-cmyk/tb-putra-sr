'use client';

import { useQuery } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../../lib/api';
import type { Locale } from '../../../lib/i18n';
import { useSession } from '../../../providers';

// DEP-02 (Owner 2026-12-06): pay an open invoice of this customer with deposit money. The rest can
// still be paid in cash or by transfer as usual.
type OpenInvoice = { id: string; document_no: string; balance: string };

const text = {
  'id-ID': {
    title: 'Bayar pakai deposit',
    balance: 'Saldo deposit',
    invoice: 'Faktur',
    choose: 'Pilih faktur',
    amount: 'Jumlah dipakai (Rp)',
    submit: 'Bayar pakai deposit',
    empty: 'Saldo deposit kosong.',
    done: (amount: string, no: string, left: string) =>
      `Rp ${amount} dari deposit dipakai untuk ${no}. Sisa utang faktur Rp ${left}.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: 'Pay from deposit',
    balance: 'Deposit balance',
    invoice: 'Invoice',
    choose: 'Choose invoice',
    amount: 'Amount used (Rp)',
    submit: 'Pay from deposit',
    empty: 'The deposit is empty.',
    done: (amount: string, no: string, left: string) =>
      `Rp ${amount} from the deposit used for ${no}. Invoice still owes Rp ${left}.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const pattern = /^\d{1,15}(?:\.\d{1,2})?$/u;

export function DepositPay({
  locale,
  customerId,
  invoices,
  onDone,
}: {
  locale: Locale;
  customerId: string;
  invoices: OpenInvoice[];
  onDone: () => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const allowed =
    Boolean(profile?.permissions.includes('finance.deposit.apply')) &&
    Boolean(profile?.permissions.includes('finance.deposit.read'));
  const [invoice, setInvoice] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const key = useRef<string | null>(null);
  const deposit = useQuery({
    queryKey: ['customer-deposit-pay', companyId, customerId],
    enabled: allowed && Boolean(accessToken && companyId),
    queryFn: async () =>
      (
        await apiRequest<{ balance: string }>(
          `/api/v1/customers/${encodeURIComponent(customerId)}/deposits`,
          { accessToken: accessToken!, companyId: companyId! },
        )
      ).data,
  });
  if (!allowed || !deposit.data || !invoices.length) return null;
  const balance = Number(deposit.data.balance);
  const chosen = invoices.find((i) => i.id === invoice);
  const value = Number(amount);
  const ready =
    Boolean(chosen) &&
    pattern.test(amount.trim()) &&
    value > 0 &&
    value <= balance &&
    value <= Number(chosen?.balance ?? 0);
  const rupiah = (v: string | number) =>
    'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !ready || !accessToken || !companyId) return;
    setBusy(true);
    setMessage(null);
    key.current ??= crypto.randomUUID();
    try {
      const done = await apiRequest<{
        amount: string;
        invoice_no: string;
        invoice_remaining: string;
      }>(`/api/v1/customers/${encodeURIComponent(customerId)}/deposits/applications`, {
        method: 'POST',
        accessToken,
        companyId,
        idempotencyKey: key.current,
        body: { sales_invoice_id: invoice, amount: amount.trim() },
      });
      key.current = null;
      setAmount('');
      setMessage({
        kind: 'success',
        text: t.done(done.data.amount, done.data.invoice_no, done.data.invoice_remaining),
      });
      void deposit.refetch();
      onDone();
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" aria-label={t.title} onSubmit={(e) => void submit(e)}>
      <h2 className="section-title">{t.title}</h2>
      <p>
        {t.balance}: <strong>{rupiah(deposit.data.balance)}</strong>
      </p>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {balance > 0 ? (
        <>
          <div className="field">
            <label htmlFor="deposit-invoice">{t.invoice}</label>
            <select
              id="deposit-invoice"
              value={invoice}
              onChange={(e) => setInvoice(e.target.value)}
            >
              <option value="">{t.choose}</option>
              {invoices.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.document_no} — {rupiah(i.balance)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="deposit-use">{t.amount}</label>
            <input
              id="deposit-use"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className="compact-actions">
            <Button type="submit" disabled={busy || !ready}>
              {t.submit}
            </Button>
          </div>
        </>
      ) : (
        <p>{t.empty}</p>
      )}
    </form>
  );
}
