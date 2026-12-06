'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice } from '@tbpsr/ui';
import { useMemo, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type { Locale } from '../../lib/i18n';
import { useSession } from '../../providers';

// AP-02 (Owner decision 2026-12-04 no.2): what the store still owes each supplier, and paying it.
// A payment is allocated to posted invoices of one supplier and branch, then posted once: cash
// from the payer's own open drawer, or a bank transfer with the store account and reference.
export type PayableInvoice = {
  id: string;
  branch_id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_invoice_no: string;
  invoice_date: string;
  due_date: string;
  original_amount: string;
  remaining_amount: string;
  version_no: number;
  days_overdue: number;
};
type Method = { id: string; name: string; method_type: string; active: boolean };
type Bank = { id: string; name: string; active: boolean };

const text = {
  'id-ID': {
    total: 'Total sisa hutang',
    empty: 'Tidak ada hutang ke pemasok yang belum dibayar.',
    loading: 'Memuat hutang…',
    supplier: 'Pemasok',
    invoice: 'No. tagihan',
    due: 'Jatuh tempo',
    remaining: 'Sisa hutang',
    overdue: (days: number) => (days > 0 ? `Lewat ${days} hari` : 'Belum jatuh tempo'),
    pay: 'Bayar',
    payTitle: (name: string) => `Bayar pemasok ${name}`,
    amountFor: (no: string) => `Jumlah dibayar untuk ${no}`,
    method: 'Cara bayar',
    chooseMethod: 'Pilih cara bayar',
    bank: 'Dari rekening toko',
    chooseBank: 'Pilih rekening',
    reference: 'Nomor referensi transfer',
    cashNote: 'Uang tunai diambil dari laci kas Anda yang sedang dibuka di cabang ini.',
    totalPay: 'Total dibayar',
    submit: 'Simpan pembayaran',
    saving: 'Menyimpan…',
    cancel: 'Batal',
    done: (amount: string, name: string) => `Pembayaran Rp ${amount} ke ${name} sudah dibukukan.`,
    unknown: 'Belum bisa diproses. Coba lagi; data yang sama tidak tersimpan dua kali.',
  },
  'en-US': {
    total: 'Total payables',
    empty: 'No unpaid supplier payables.',
    loading: 'Loading payables…',
    supplier: 'Supplier',
    invoice: 'Invoice no.',
    due: 'Due date',
    remaining: 'Remaining',
    overdue: (days: number) => (days > 0 ? `${days} days overdue` : 'Not yet due'),
    pay: 'Pay',
    payTitle: (name: string) => `Pay supplier ${name}`,
    amountFor: (no: string) => `Amount paid for ${no}`,
    method: 'Payment method',
    chooseMethod: 'Choose method',
    bank: 'From store account',
    chooseBank: 'Choose account',
    reference: 'Transfer reference number',
    cashNote: 'Cash comes from your own open cash drawer in this branch.',
    totalPay: 'Total paid',
    submit: 'Save payment',
    saving: 'Saving…',
    cancel: 'Cancel',
    done: (amount: string, name: string) => `Payment of Rp ${amount} to ${name} posted.`,
    unknown: 'Could not be processed. Try again; the same data is not saved twice.',
  },
} as const;
const rupiah = (locale: Locale, v: string) =>
  'Rp ' + new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(v));
const cents = (v: string) => {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(v.trim());
  return m ? BigInt(m[1]!) * 100n + BigInt((m[2] ?? '').padEnd(2, '0')) : null;
};
const fromCents = (c: bigint) => `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;

export function SupplierPayables({ locale }: { locale: Locale }) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const companyId = profile?.session.context?.company_id;
  const canPay =
    Boolean(profile?.permissions.includes('payable.payment.create')) &&
    Boolean(profile?.permissions.includes('payable.payment.post'));
  const client = useQueryClient();
  const [paying, setPaying] = useState<{ supplierId: string; branchId: string } | null>(null);
  const [done, setDone] = useState('');
  const list = useQuery({
    queryKey: ['payables', companyId],
    enabled: Boolean(accessToken && companyId),
    queryFn: () =>
      apiRequest<{ items: PayableInvoice[]; total_remaining: string }>('/api/v1/payables', {
        accessToken: accessToken!,
        companyId: companyId!,
      }),
  });
  if (list.isError)
    return (
      <Notice kind="error">
        {list.error instanceof ApiError ? list.error.message : t.unknown}
      </Notice>
    );
  if (!list.data) return <p>{t.loading}</p>;
  const { items, total_remaining } = list.data.data;
  return (
    <div className="stack">
      {done ? <Notice kind="success">{done}</Notice> : null}
      <p>
        {t.total}: <strong>{rupiah(locale, total_remaining)}</strong>
      </p>
      {paying && accessToken && companyId ? (
        <PayForm
          key={`${paying.supplierId}:${paying.branchId}`}
          locale={locale}
          invoices={items.filter(
            (i) => i.supplier_id === paying.supplierId && i.branch_id === paying.branchId,
          )}
          accessToken={accessToken}
          companyId={companyId}
          onClose={() => setPaying(null)}
          onDone={(message) => {
            setPaying(null);
            setDone(message);
            void client.invalidateQueries({ queryKey: ['payables'] });
          }}
        />
      ) : null}
      {items.length ? (
        <div className="table-wrap" tabIndex={0}>
          <table aria-label={t.total}>
            <thead>
              <tr>
                <th scope="col">{t.supplier}</th>
                <th scope="col">{t.invoice}</th>
                <th scope="col">{t.due}</th>
                <th scope="col">{t.remaining}</th>
                {canPay ? <th scope="col">{t.pay}</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>{i.supplier_name}</td>
                  <td>{i.supplier_invoice_no}</td>
                  <td>
                    {i.due_date}
                    <br />
                    <small>{t.overdue(i.days_overdue)}</small>
                  </td>
                  <td>{rupiah(locale, i.remaining_amount)}</td>
                  {canPay ? (
                    <td>
                      <Button
                        type="button"
                        aria-label={`${t.pay} ${i.supplier_name} ${i.supplier_invoice_no}`}
                        onClick={() => {
                          setDone('');
                          setPaying({ supplierId: i.supplier_id, branchId: i.branch_id });
                        }}
                      >
                        {t.pay}
                      </Button>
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

function PayForm({
  locale,
  invoices,
  accessToken,
  companyId,
  onClose,
  onDone,
}: {
  locale: Locale;
  invoices: PayableInvoice[];
  accessToken: string;
  companyId: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const first = invoices[0]!;
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [method, setMethod] = useState('');
  const [bank, setBank] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const keys = useRef<{ create: string; post: string } | null>(null);
  const draft = useRef<{ id: string; version_no: number } | null>(null);
  const boundary = { accessToken, companyId };
  const methods = useQuery({
    queryKey: ['supplier-payment-methods', companyId],
    queryFn: () =>
      apiRequest<Method[]>('/api/v1/payment-methods?page_size=100&active=true', boundary),
  });
  const banks = useQuery({
    queryKey: ['supplier-payment-banks', companyId],
    queryFn: () => apiRequest<Bank[]>('/api/v1/banks?page_size=100&active=true', boundary),
  });
  const usable = (methods.data?.data ?? []).filter(
    (m) => m.active && ['CASH', 'BANK_TRANSFER'].includes(m.method_type),
  );
  const chosen = usable.find((m) => m.id === method);
  const transfer = chosen?.method_type === 'BANK_TRANSFER';
  const allocations = useMemo(
    () =>
      invoices
        .map((i) => ({ invoice: i, value: amounts[i.id]?.trim() ?? '' }))
        .filter((a) => a.value !== ''),
    [amounts, invoices],
  );
  const parsed = allocations.map((a) => ({ ...a, cents: cents(a.value) }));
  const invalid = parsed.some(
    (a) => a.cents === null || a.cents <= 0n || a.cents > (cents(a.invoice.remaining_amount) ?? 0n),
  );
  const total = parsed.reduce((sum, a) => sum + (a.cents ?? 0n), 0n);
  const ready =
    !invalid &&
    parsed.length > 0 &&
    Boolean(chosen) &&
    (!transfer || (Boolean(bank) && Boolean(reference.trim())));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setProblem('');
    keys.current ??= { create: crypto.randomUUID(), post: crypto.randomUUID() };
    try {
      draft.current ??= (
        await apiRequest<{ id: string; version_no: number }>('/api/v1/supplier-payments', {
          method: 'POST',
          ...boundary,
          idempotencyKey: keys.current.create,
          body: {
            branch_id: first.branch_id,
            supplier_id: first.supplier_id,
            payment_method_id: method,
            ...(transfer ? { bank_id: bank, reference_no: reference.trim() } : {}),
            allocations: parsed.map((a) => ({
              supplier_invoice_id: a.invoice.id,
              amount: fromCents(a.cents!),
            })),
          },
        })
      ).data;
      const posted = await apiRequest<{ total_amount: string }>(
        `/api/v1/supplier-payments/${encodeURIComponent(draft.current.id)}/post`,
        {
          method: 'POST',
          ...boundary,
          idempotencyKey: keys.current.post,
          body: { expected_version: draft.current.version_no },
        },
      );
      keys.current = null;
      draft.current = null;
      onDone(t.done(posted.data.total_amount, first.supplier_name));
    } catch (e) {
      // A refused post keeps the draft; the next try posts it again with a new key.
      if (e instanceof ApiError && (e.status ?? 500) < 500 && keys.current)
        keys.current = draft.current ? { ...keys.current, post: crypto.randomUUID() } : null;
      setProblem(e instanceof ApiError ? e.message : t.unknown);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="card stack"
      aria-label={t.payTitle(first.supplier_name)}
      onSubmit={(e) => void submit(e)}
    >
      <h3>{t.payTitle(first.supplier_name)}</h3>
      {problem ? <Notice kind="error">{problem}</Notice> : null}
      {invoices.map((i) => (
        <div className="field" key={i.id}>
          <label htmlFor={`pay-${i.id}`}>{t.amountFor(i.supplier_invoice_no)}</label>
          <input
            id={`pay-${i.id}`}
            inputMode="decimal"
            placeholder={i.remaining_amount}
            value={amounts[i.id] ?? ''}
            disabled={Boolean(draft.current)}
            onChange={(e) => setAmounts({ ...amounts, [i.id]: e.target.value })}
          />
          <small>
            {t.remaining}: {rupiah(locale, i.remaining_amount)}
          </small>
        </div>
      ))}
      <div className="field">
        <label htmlFor="pay-method">{t.method}</label>
        <select
          id="pay-method"
          required
          value={method}
          disabled={Boolean(draft.current)}
          onChange={(e) => setMethod(e.target.value)}
        >
          <option value="">{t.chooseMethod}</option>
          {usable.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      {transfer ? (
        <>
          <div className="field">
            <label htmlFor="pay-bank">{t.bank}</label>
            <select
              id="pay-bank"
              required
              value={bank}
              disabled={Boolean(draft.current)}
              onChange={(e) => setBank(e.target.value)}
            >
              <option value="">{t.chooseBank}</option>
              {(banks.data?.data ?? [])
                .filter((b) => b.active)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pay-reference">{t.reference}</label>
            <input
              id="pay-reference"
              required
              maxLength={160}
              value={reference}
              disabled={Boolean(draft.current)}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
        </>
      ) : chosen ? (
        <p>{t.cashNote}</p>
      ) : null}
      <p>
        {t.totalPay}: <strong>{rupiah(locale, fromCents(total))}</strong>
      </p>
      <div className="compact-actions">
        <Button type="submit" disabled={busy || !ready}>
          {busy ? t.saving : t.submit}
        </Button>
        <Button type="button" className="secondary" onClick={onClose}>
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}
