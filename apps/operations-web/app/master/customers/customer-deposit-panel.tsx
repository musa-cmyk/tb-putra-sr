'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useCustomerContext } from './customer-context';
import { CustomerDepositWithdrawals } from './customer-deposit-withdrawals';

// DEP-01 (Owner 2026-12-06): the customer's deposit (uang titipan) balance and a top-up at the
// counter. Cash goes into the cashier's open drawer; transfer/QRIS needs its reference.
type Deposit = {
  customer_id: string;
  balance: string;
  entries: {
    id: string;
    occurred_at: string;
    entry_type: string;
    amount_delta: string;
    method_type: string | null;
    reference_no: string | null;
  }[];
};
type Method = { id: string; name: string; method_type: string; active: boolean };

const text = {
  'id-ID': {
    title: 'Deposit (uang titipan)',
    balance: 'Saldo deposit',
    history: 'Riwayat terakhir',
    empty: 'Belum ada deposit.',
    types: {
      TOPUP: 'Setoran',
      APPLY: 'Dipakai bayar',
      WITHDRAW: 'Ditarik',
      RETURN_CREDIT: 'Dari retur',
      RETURN_REFUND: 'Dari retur',
      OPENING_BALANCE: 'Saldo awal (impor)',
    } as Record<string, string>,
    amount: 'Jumlah setoran (Rp)',
    method: 'Cara bayar',
    chooseMethod: 'Pilih cara bayar',
    reference: 'Nomor referensi transfer/QRIS',
    cashNote: 'Uang tunai masuk ke laci kas Anda yang sedang dibuka di loket ini.',
    submit: 'Simpan setoran',
    saving: 'Menyimpan…',
    done: (amount: string, balance: string) =>
      `Setoran Rp ${amount} tersimpan. Saldo deposit sekarang Rp ${balance}.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: 'Deposit (stored money)',
    balance: 'Deposit balance',
    history: 'Latest entries',
    empty: 'No deposit yet.',
    types: {
      TOPUP: 'Top-up',
      APPLY: 'Used to pay',
      WITHDRAW: 'Withdrawn',
      RETURN_CREDIT: 'From return',
      RETURN_REFUND: 'From return',
      OPENING_BALANCE: 'Opening balance (import)',
    } as Record<string, string>,
    amount: 'Top-up amount (Rp)',
    method: 'Payment method',
    chooseMethod: 'Choose method',
    reference: 'Transfer/QRIS reference number',
    cashNote: 'Cash goes into your own open cash drawer at this counter.',
    submit: 'Save top-up',
    saving: 'Saving…',
    done: (amount: string, balance: string) =>
      `Top-up of Rp ${amount} saved. Deposit balance is now Rp ${balance}.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const amountPattern = /^\d{1,15}(?:\.\d{1,2})?$/u;

export function CustomerDepositPanel({ customerId }: { customerId: string }) {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const rupiah = (v: string) =>
    'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));
  const context = useCustomerContext();
  const client = useQueryClient();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const key = useRef<string | null>(null);
  const canRead = context.can('finance.deposit.read');
  const canTopup = context.can('finance.deposit.topup');
  const deposit = useQuery({
    queryKey: ['customer-deposit', context.scope, customerId],
    enabled: canRead,
    queryFn: async () =>
      (
        await apiRequest<Deposit>(
          `/api/v1/customers/${encodeURIComponent(customerId)}/deposits`,
          context,
        )
      ).data,
  });
  const methods = useQuery({
    queryKey: ['customer-deposit-methods', context.scope],
    enabled: canTopup,
    queryFn: async () =>
      (await apiRequest<Method[]>('/api/v1/payment-methods?page_size=100&active=true', context))
        .data,
  });
  if (!canRead || !deposit.data) return null;
  const usable = (methods.data ?? []).filter(
    (m) => m.active && ['CASH', 'BANK_TRANSFER', 'QRIS'].includes(m.method_type),
  );
  const chosen = usable.find((m) => m.id === method);
  const cash = chosen?.method_type === 'CASH';
  const ready =
    amountPattern.test(amount.trim()) &&
    Number(amount) > 0 &&
    Boolean(chosen) &&
    (cash || Boolean(reference.trim()));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setMessage(null);
    key.current ??= crypto.randomUUID();
    try {
      const done = await apiRequest<{ amount: string; balance: string }>(
        `/api/v1/customers/${encodeURIComponent(customerId)}/deposits/topups`,
        {
          ...context,
          method: 'POST',
          idempotencyKey: key.current,
          body: {
            payment_method_id: method,
            amount: amount.trim(),
            ...(cash ? {} : { reference_no: reference.trim() }),
          },
        },
      );
      key.current = null;
      setAmount('');
      setReference('');
      setMessage({ kind: 'success', text: t.done(done.data.amount, done.data.balance) });
      void client.invalidateQueries({ queryKey: ['customer-deposit'] });
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) key.current = null;
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-label={t.title}>
      <h3>{t.title}</h3>
      <p>
        {t.balance}: <strong>{rupiah(deposit.data.balance)}</strong>
      </p>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {deposit.data.entries.length ? (
        <ul aria-label={t.history}>
          {deposit.data.entries.slice(0, 5).map((e) => (
            <li key={e.id}>
              {t.types[e.entry_type] ?? e.entry_type} {rupiah(e.amount_delta)}
              {e.reference_no ? ` (${e.reference_no})` : ''}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t.empty}</p>
      )}
      {canTopup ? (
        <form className="filter-form" onSubmit={(e) => void submit(e)}>
          <div className="field">
            <label htmlFor="deposit-amount">{t.amount}</label>
            <input
              id="deposit-amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="deposit-method">{t.method}</label>
            <select id="deposit-method" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">{t.chooseMethod}</option>
              {usable.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
          {chosen && !cash ? (
            <div className="field">
              <label htmlFor="deposit-reference">{t.reference}</label>
              <input
                id="deposit-reference"
                maxLength={160}
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
            </div>
          ) : chosen ? (
            <p>{t.cashNote}</p>
          ) : null}
          <div className="filter-actions">
            <Button type="submit" disabled={busy || !ready}>
              {busy ? t.saving : t.submit}
            </Button>
          </div>
        </form>
      ) : null}
      <CustomerDepositWithdrawals customerId={customerId} />
    </section>
  );
}
