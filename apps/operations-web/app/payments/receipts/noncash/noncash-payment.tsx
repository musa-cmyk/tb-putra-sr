'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Button, Notice, PageShell } from '@tbpsr/ui';
import { useEffect, useRef, useState } from 'react';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { ApiError, apiRequest } from '../../../lib/api';
import { useLocale, type Locale } from '../../../lib/i18n';
import { useSession } from '../../../providers';
import { invoiceFromLink, type LinkedInvoice } from '../invoice-from-link';
import { formatSalesDecimal } from '../../../sales/orders/sales-decimal';
import { HeaderActions, IconLink } from '../../../components/tidy';

// PAY-NC-01b (Owner decision 2026-11-22, NC-01 "kasir langsung lunas"): the cashier records a
// bank transfer or static QRIS payment for a posted invoice with its reference; it is posted at
// once (PAY-02 then PAY-05). No drawer is used, so no cash session is needed.

type Method = { id: string; code: string; name: string; method_type: string; active: boolean };
type Bank = { id: string; code: string; name: string; active: boolean };
export type NonCashReceipt = {
  id: string;
  document_no: string;
  status: string;
  version_no: number;
  total_amount: string;
  method: { code: string; name: string; type: 'BANK_TRANSFER' | 'QRIS' };
  bank: { code: string; name: string } | null;
  reference_no: string;
  invoice: { document_no: string; original_amount: string; remaining_amount: string };
};
type Draft = { invoice: string; method: string; bank: string; amount: string; reference: string };
const empty: Draft = { invoice: '', method: '', bank: '', amount: '', reference: '' };

const text = {
  'id-ID': {
    title: 'Bayar transfer / QRIS',
    intro:
      'Catat pembayaran transfer bank atau QRIS untuk faktur yang sudah dibukukan. Pastikan uangnya sudah masuk (cek mutasi atau notifikasi), lalu isi nomor referensinya. Pembayaran langsung tercatat lunas dan tidak memakai laci kas.',
    back: 'Daftar pembayaran',
    invoice: 'Nomor faktur',
    method: 'Metode',
    choose: 'Pilih metode',
    bank: 'Rekening tujuan',
    chooseBank: 'Pilih rekening',
    amount: 'Jumlah (Rp)',
    reference: 'Nomor referensi transfer / QRIS',
    referenceHint:
      'Dari bukti transfer atau notifikasi QRIS. Satu nomor hanya bisa dipakai sekali.',
    submit: 'Catat lunas',
    sending: 'Mencatat…',
    done: (r: NonCashReceipt, locale: Locale) =>
      `Pembayaran ${r.document_no} tercatat: Rp ${formatSalesDecimal(r.total_amount.replace(/\.00$/u, ''), locale)} untuk faktur ${r.invoice.document_no}. Sisa tagihan Rp ${formatSalesDecimal(r.invoice.remaining_amount.replace(/\.00$/u, ''), locale)}.`,
    another: 'Catat pembayaran lain',
    noMethods:
      'Belum ada metode transfer atau QRIS. Pemilik perlu menambahkannya di Metode bayar lalu mengaktifkannya di Metode bayar per loket.',
    invalid: 'Isi nomor faktur, metode, jumlah, dan nomor referensi (minimal 3 karakter).',
    bankRequired: 'Pilih rekening tujuan transfer.',
    unknown:
      'Hasilnya belum pasti. Tekan Catat lunas sekali lagi dengan isian yang sama; pembayaran tidak akan dobel.',
    context: 'Pilih cabang dan loket dulu.',
    selectContext: 'Pilih tempat kerja',
  },
  'en-US': {
    title: 'Pay by transfer / QRIS',
    intro:
      'Record a bank transfer or QRIS payment for a posted invoice. Make sure the money has arrived (check the statement or notification), then enter its reference. The payment is posted at once and uses no cash drawer.',
    back: 'Payments list',
    invoice: 'Invoice number',
    method: 'Method',
    choose: 'Choose a method',
    bank: 'Destination account',
    chooseBank: 'Choose an account',
    amount: 'Amount (Rp)',
    reference: 'Transfer / QRIS reference',
    referenceHint:
      'From the transfer slip or QRIS notification. A reference can be used only once.',
    submit: 'Record as paid',
    sending: 'Recording…',
    done: (r: NonCashReceipt, locale: Locale) =>
      `Payment ${r.document_no} recorded: Rp ${formatSalesDecimal(r.total_amount.replace(/\.00$/u, ''), locale)} for invoice ${r.invoice.document_no}. Balance due Rp ${formatSalesDecimal(r.invoice.remaining_amount.replace(/\.00$/u, ''), locale)}.`,
    another: 'Record another payment',
    noMethods:
      'No transfer or QRIS method exists yet. The owner adds one under Payment methods and enables it under Methods per counter.',
    invalid: 'Fill in the invoice number, method, amount and reference (at least 3 characters).',
    bankRequired: 'Choose the destination account.',
    unknown:
      'The result is not certain yet. Press Record as paid again with the same entries; nothing will be duplicated.',
    context: 'Choose a branch and counter first.',
    selectContext: 'Choose workplace',
  },
} as const;

/** Rupiah typed as "150.000" or "150000" → "150000.00"; null when not a positive amount. */
export function amountInput(raw: string): string | null {
  const v = raw.trim().replace(/[.\s]/gu, '').replace(',', '.');
  if (!/^\d{1,15}(\.\d{1,2})?$/u.test(v)) return null;
  const [whole, frac = ''] = v.split('.');
  const value = `${BigInt(whole!).toString()}.${frac.padEnd(2, '0')}`;
  return value === '0.00' ? null : value;
}

export function NonCashPaymentForm({
  methods,
  banks,
  busy,
  problem,
  locale,
  linked,
  onSubmit,
}: {
  methods: Method[];
  banks: Bank[];
  busy: boolean;
  problem: string | null;
  locale: Locale;
  /** Starting values from a posted sale. */
  linked?: LinkedInvoice;
  onSubmit: (body: Record<string, unknown>, draft: Draft) => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [draft, setDraft] = useState<Draft>({ ...empty, ...linked });
  const [invalid, setInvalid] = useState<string | null>(null);
  const method = methods.find((m) => m.code === draft.method);
  const transfer = method?.method_type === 'BANK_TRANSFER';
  if (!methods.length) return <Notice kind="error">{t.noMethods}</Notice>;
  return (
    <form
      aria-label={t.title}
      className="filter-form"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        const amount = amountInput(draft.amount);
        const reference = draft.reference.trim();
        if (!draft.invoice.trim() || !method || !amount || reference.length < 3)
          return setInvalid(t.invalid);
        if (transfer && !draft.bank) return setInvalid(t.bankRequired);
        setInvalid(null);
        onSubmit(
          {
            invoice_document_no: draft.invoice.trim(),
            payment_method_code: method.code,
            amount,
            reference_no: reference,
            ...(transfer ? { bank_id: draft.bank } : {}),
          },
          draft,
        );
      }}
    >
      {invalid || problem ? <Notice kind="error">{invalid ?? problem}</Notice> : null}
      <div className="field">
        <label htmlFor="nc-invoice">{t.invoice}</label>
        <input
          id="nc-invoice"
          required
          maxLength={64}
          value={draft.invoice}
          onChange={(e) => setDraft({ ...draft, invoice: e.target.value })}
        />
      </div>
      <div className="field">
        <label htmlFor="nc-method">{t.method}</label>
        <select
          id="nc-method"
          required
          value={draft.method}
          onChange={(e) => setDraft({ ...draft, method: e.target.value, bank: '' })}
        >
          <option value="">{t.choose}</option>
          {methods.map((m) => (
            <option key={m.id} value={m.code}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      {transfer ? (
        <div className="field">
          <label htmlFor="nc-bank">{t.bank}</label>
          <select
            id="nc-bank"
            required
            value={draft.bank}
            onChange={(e) => setDraft({ ...draft, bank: e.target.value })}
          >
            <option value="">{t.chooseBank}</option>
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="field">
        <label htmlFor="nc-amount">{t.amount}</label>
        <input
          id="nc-amount"
          required
          inputMode="decimal"
          maxLength={20}
          value={draft.amount}
          onChange={(e) => setDraft({ ...draft, amount: e.target.value })}
        />
      </div>
      <div className="field">
        <label htmlFor="nc-reference">{t.reference}</label>
        <input
          id="nc-reference"
          required
          minLength={3}
          maxLength={160}
          aria-describedby="nc-reference-hint"
          value={draft.reference}
          onChange={(e) => setDraft({ ...draft, reference: e.target.value })}
        />
        <small id="nc-reference-hint" className="tip-text">
          {t.referenceHint}
        </small>
      </div>
      <div className="filter-actions">
        <Button type="submit" disabled={busy}>
          {busy ? t.sending : t.submit}
        </Button>
      </div>
    </form>
  );
}

export function NonCashPayment() {
  const linked = invoiceFromLink(useSearchParams());
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const context = profile?.session.context;
  const [methods, setMethods] = useState<Method[] | null>(null);
  const [banks, setBanks] = useState<Bank[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<NonCashReceipt | null>(null);
  const [round, setRound] = useState(0);
  // Same entries → same keys: a retry after an uncertain result never records twice.
  const intent = useRef<{
    body: string;
    create: string;
    post: string;
    receipt?: NonCashReceipt;
  } | null>(null);
  const ready = Boolean(accessToken && context?.branch_id && context.counter_id);
  const boundary = { accessToken: accessToken!, companyId: context?.company_id ?? '' };

  useEffect(() => {
    if (!ready) return;
    let live = true;
    void (async () => {
      try {
        const [m, b] = await Promise.all([
          apiRequest<Method[]>('/api/v1/payment-methods?page_size=100&active=true', boundary),
          apiRequest<Bank[]>('/api/v1/banks?page_size=100&active=true', boundary).catch(() => ({
            data: [] as Bank[],
          })),
        ]);
        if (!live) return;
        setMethods(
          m.data.filter((x) => x.active && ['BANK_TRANSFER', 'QRIS'].includes(x.method_type)),
        );
        setBanks(b.data.filter((x) => x.active));
      } catch (error) {
        if (live) setProblem(error instanceof ApiError ? error.message : t.unknown);
      }
    })();
    return () => {
      live = false;
    };
  }, [ready, accessToken, context?.company_id]);

  async function submit(body: Record<string, unknown>) {
    if (busy) return;
    const serialized = JSON.stringify(body);
    if (intent.current?.body !== serialized)
      intent.current = { body: serialized, create: crypto.randomUUID(), post: crypto.randomUUID() };
    const current = intent.current;
    setBusy(true);
    setProblem(null);
    try {
      const receipt =
        current.receipt ??
        (
          await apiRequest<NonCashReceipt>('/api/v1/payment-receipts', {
            ...boundary,
            method: 'POST',
            idempotencyKey: current.create,
            body,
          })
        ).data;
      current.receipt = receipt;
      const posted =
        receipt.status === 'POSTED'
          ? receipt
          : (
              await apiRequest<NonCashReceipt>(`/api/v1/payment-receipts/${receipt.id}/post`, {
                ...boundary,
                method: 'POST',
                idempotencyKey: current.post,
                expectedVersion: receipt.version_no,
                body: { expected_version: receipt.version_no },
              })
            ).data;
      intent.current = null;
      setDone(posted);
    } catch (error) {
      if (error instanceof ApiError && (error.status ?? 500) < 500) {
        // A refused post keeps the recorded draft; a refused create starts over.
        if (!current.receipt) intent.current = null;
        setProblem(error.message);
      } else setProblem(t.unknown);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Protected permission="payment.receipt.create">
      <AppHeader />
      <PageShell eyebrow="PAY-NC-01" title={t.title} help={t.intro}>
        <HeaderActions>
          <IconLink icon="back" label={t.back} href={{ pathname: '/payments/receipts' }} />
        </HeaderActions>
        <section className="card stack">
          {!ready ? (
            <Notice kind="error">
              {t.context}{' '}
              <Link className="button-link secondary-link" href="/select-context">
                {t.selectContext}
              </Link>
            </Notice>
          ) : done ? (
            <>
              <Notice kind="success">{t.done(done, locale)}</Notice>
              <div className="page-actions">
                <Button
                  type="button"
                  onClick={() => {
                    setDone(null);
                    setRound(round + 1);
                  }}
                >
                  {t.another}
                </Button>
              </div>
            </>
          ) : methods ? (
            <NonCashPaymentForm
              linked={linked}
              key={round}
              methods={methods}
              banks={banks}
              busy={busy}
              problem={problem}
              locale={locale}
              onSubmit={(body) => void submit(body)}
            />
          ) : problem ? (
            <Notice kind="error">{problem}</Notice>
          ) : null}
        </section>
      </PageShell>
    </Protected>
  );
}
