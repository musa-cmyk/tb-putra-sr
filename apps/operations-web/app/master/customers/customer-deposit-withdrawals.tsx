'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useCustomerContext } from './customer-context';

// DEP-03 (Owner 2026-12-06): take deposit money back. The cashier requests; the Pemeriksa approves
// in Persetujuan; then it is paid once, cash from the cashier's own open drawer or by transfer from
// a store account with its reference. A rejected request, or an approved one not paid, can be
// cancelled. Nothing leaves the deposit until it is paid.
type Withdrawal = {
  id: string;
  status: 'REQUESTED' | 'APPROVED' | 'PAID' | 'CANCELLED';
  method_type: 'CASH' | 'BANK_TRANSFER';
  amount: string;
  reason: string;
  approval_status: string | null;
  approval_no: string | null;
  reference_no: string | null;
  version_no: number;
};
type Bank = { id: string; name: string; active: boolean };
const ENDED = ['REJECTED', 'RETURNED', 'CANCELLED', 'EXPIRED'];

const text = {
  'id-ID': {
    title: 'Tarik deposit',
    intro: 'Penarikan harus disetujui Pemeriksa dulu. Saldo baru berkurang saat uang dibayarkan.',
    amount: 'Jumlah ditarik (Rp)',
    method: 'Cara mengembalikan uang',
    cash: 'Tunai dari laci kas',
    transfer: 'Transfer ke rekening pelanggan',
    reason: 'Alasan penarikan',
    submit: 'Ajukan penarikan',
    requested: (amount: string) =>
      `Penarikan Rp ${amount} diajukan. Tunggu persetujuan Pemeriksa di menu Persetujuan.`,
    list: 'Penarikan terakhir',
    status: {
      REQUESTED: 'Menunggu Pemeriksa',
      APPROVED: 'Disetujui, belum dibayar',
      PAID: 'Sudah dibayar',
      CANCELLED: 'Dibatalkan',
    } as Record<string, string>,
    rejected: 'Ditolak Pemeriksa',
    payCash: 'Bayarkan tunai',
    bank: 'Rekening toko',
    chooseBank: 'Pilih rekening',
    reference: 'Nomor referensi transfer',
    payTransfer: 'Catat transfer',
    cancel: 'Batalkan',
    paid: (balance: string) => `Penarikan dibayarkan. Saldo deposit sekarang Rp ${balance}.`,
    cancelled: 'Penarikan dibatalkan.',
    working: 'Memproses…',
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    title: 'Withdraw deposit',
    intro: 'A withdrawal needs the Checker first. The balance only drops when the money is paid.',
    amount: 'Amount to withdraw (Rp)',
    method: 'How the money goes back',
    cash: 'Cash from the drawer',
    transfer: "Transfer to the customer's account",
    reason: 'Reason',
    submit: 'Request withdrawal',
    requested: (amount: string) =>
      `Withdrawal of Rp ${amount} requested. Wait for the Checker in Approvals.`,
    list: 'Latest withdrawals',
    status: {
      REQUESTED: 'Waiting for the Checker',
      APPROVED: 'Approved, not paid yet',
      PAID: 'Paid',
      CANCELLED: 'Cancelled',
    } as Record<string, string>,
    rejected: 'Rejected by the Checker',
    payCash: 'Pay cash',
    bank: 'Store account',
    chooseBank: 'Choose account',
    reference: 'Transfer reference number',
    payTransfer: 'Record transfer',
    cancel: 'Cancel',
    paid: (balance: string) => `Withdrawal paid. Deposit balance is now Rp ${balance}.`,
    cancelled: 'Withdrawal cancelled.',
    working: 'Working…',
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const amountPattern = /^\d{1,15}(?:\.\d{1,2})?$/u;

export function CustomerDepositWithdrawals({ customerId }: { customerId: string }) {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const rupiah = (v: string) =>
    'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));
  const context = useCustomerContext();
  const client = useQueryClient();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<'CASH' | 'BANK_TRANSFER'>('CASH');
  const [reason, setReason] = useState('');
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const keys = useRef(new Map<string, string>());
  const canWithdraw = context.can('finance.deposit.withdraw');
  const base = `/api/v1/customers/${encodeURIComponent(customerId)}/deposits/withdrawals`;
  const list = useQuery({
    queryKey: ['customer-deposit-withdrawals', context.scope, customerId],
    enabled: canWithdraw,
    queryFn: async () => (await apiRequest<{ items?: Withdrawal[] }>(base, context)).data,
  });
  const banks = useQuery({
    queryKey: ['customer-deposit-banks', context.scope],
    enabled: canWithdraw,
    queryFn: async () =>
      (await apiRequest<Bank[]>('/api/v1/banks?page_size=100&active=true', context)).data,
  });
  if (!canWithdraw) return null;
  const items = list.data?.items ?? [];
  const ready =
    amountPattern.test(amount.trim()) && Number(amount) > 0 && reason.trim().length >= 3;

  async function send<T>(slot: string, path: string, body: object, done: (data: T) => string) {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    const key = keys.current.get(slot) ?? crypto.randomUUID();
    keys.current.set(slot, key);
    try {
      const result = await apiRequest<T>(path, {
        ...context,
        method: 'POST',
        idempotencyKey: key,
        body,
      });
      keys.current.delete(slot);
      setMessage({ kind: 'success', text: done(result.data) });
      void client.invalidateQueries({ queryKey: ['customer-deposit'] });
      void client.invalidateQueries({ queryKey: ['customer-deposit-withdrawals'] });
      return true;
    } catch (e) {
      if (e instanceof ApiError && (e.status ?? 500) < 500) keys.current.delete(slot);
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : t.unknown });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function request(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    const ok = await send<{ amount: string }>(
      'request',
      base,
      { method_type: method, amount: amount.trim(), reason: reason.trim() },
      (d) => t.requested(d.amount),
    );
    if (ok) {
      setAmount('');
      setReason('');
    }
  }
  const action = `/api/v1/customers/deposits/withdrawals/`;
  const pay = (w: Withdrawal) =>
    send<{ balance: string }>(
      `pay:${w.id}`,
      `${action}${encodeURIComponent(w.id)}/pay`,
      w.method_type === 'CASH'
        ? { expected_version: w.version_no }
        : { expected_version: w.version_no, bank_id: bank, reference_no: reference.trim() },
      (d) => t.paid(d.balance),
    );
  const cancel = (w: Withdrawal) =>
    send(
      `cancel:${w.id}`,
      `${action}${encodeURIComponent(w.id)}/cancel`,
      { expected_version: w.version_no },
      () => t.cancelled,
    );

  return (
    <div className="stack" aria-label={t.title}>
      <h4>{t.title}</h4>
      <p className="tip-text">{t.intro}</p>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      <form className="stack" onSubmit={(e) => void request(e)}>
        <div className="field">
          <label htmlFor="withdraw-amount">{t.amount}</label>
          <input
            id="withdraw-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="withdraw-method">{t.method}</label>
          <select
            id="withdraw-method"
            value={method}
            onChange={(e) => setMethod(e.target.value as 'CASH' | 'BANK_TRANSFER')}
          >
            <option value="CASH">{t.cash}</option>
            <option value="BANK_TRANSFER">{t.transfer}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="withdraw-reason">{t.reason}</label>
          <input
            id="withdraw-reason"
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <div className="compact-actions">
          <Button type="submit" disabled={busy || !ready}>
            {busy ? t.working : t.submit}
          </Button>
        </div>
      </form>
      {items.length ? (
        <ul aria-label={t.list} className="stack">
          {items.map((w) => {
            const rejected = w.status === 'REQUESTED' && ENDED.includes(w.approval_status ?? '');
            return (
              <li key={w.id} className="stack">
                <span>
                  {rupiah(w.amount)} · {w.method_type === 'CASH' ? t.cash : t.transfer} ·{' '}
                  {rejected ? t.rejected : (t.status[w.status] ?? w.status)}
                  {w.reference_no ? ` (${w.reference_no})` : ''}
                </span>
                {w.status === 'APPROVED' && w.method_type === 'BANK_TRANSFER' ? (
                  <>
                    <div className="field">
                      <label htmlFor={`withdraw-bank-${w.id}`}>{t.bank}</label>
                      <select
                        id={`withdraw-bank-${w.id}`}
                        value={bank}
                        onChange={(e) => setBank(e.target.value)}
                      >
                        <option value="">{t.chooseBank}</option>
                        {(banks.data ?? [])
                          .filter((b) => b.active)
                          .map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor={`withdraw-reference-${w.id}`}>{t.reference}</label>
                      <input
                        id={`withdraw-reference-${w.id}`}
                        maxLength={160}
                        value={reference}
                        onChange={(e) => setReference(e.target.value)}
                      />
                    </div>
                  </>
                ) : null}
                <div className="compact-actions">
                  {w.status === 'APPROVED' ? (
                    <Button
                      type="button"
                      disabled={
                        busy || (w.method_type === 'BANK_TRANSFER' && (!bank || !reference.trim()))
                      }
                      onClick={() => void pay(w)}
                    >
                      {w.method_type === 'CASH' ? t.payCash : t.payTransfer}
                    </Button>
                  ) : null}
                  {w.status === 'APPROVED' || rejected ? (
                    <Button
                      type="button"
                      className="secondary"
                      disabled={busy}
                      onClick={() => void cancel(w)}
                    >
                      {t.cancel}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
