'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Notice, StatusBadge } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale, type Locale } from '../../lib/i18n';
import { formatSalesDecimal } from '../../sales/orders/sales-decimal';
import { useCustomerContext } from './customer-context';

// CRD-01a (Owner decisions 2026-11-22: CR-01 term per customer, CR-03 overdue grace, CR-04 the
// Owner sets credit directly). Shows the customer's credit limit, term and current exposure.

export type CreditProfile = {
  id: string;
  customer_id: string;
  credit_limit: string;
  payment_term_days: number;
  credit_status: 'ACTIVE' | 'INACTIVE';
  version_no: number;
  exposure: {
    outstanding: string;
    available: string;
    overdue_invoices: number;
    overdue_amount: string;
    grace_days: number;
  };
  credit_allowed: boolean;
};

const text = {
  'id-ID': {
    title: 'Kredit / tempo',
    none: 'Pelanggan ini belum punya pengaturan kredit, jadi belum boleh membeli secara kredit.',
    limit: 'Batas kredit (Rp)',
    term: 'Lama tempo (hari)',
    outstanding: 'Utang saat ini',
    available: 'Sisa batas',
    overdue: (n: number, days: number) =>
      `${n} faktur telat lebih dari ${days} hari — kredit baru diblokir sampai dibayar (atau disetujui Pemeriksa).`,
    allowed: 'Boleh kredit',
    notAllowed: 'Belum boleh kredit',
    stopped: 'Kredit dihentikan',
    save: 'Simpan',
    create: 'Atur kredit',
    saving: 'Menyimpan…',
    stop: 'Hentikan kredit',
    stopReason: 'Alasan menghentikan',
    reactivate: 'Aktifkan lagi dengan isian di atas',
    saved: 'Pengaturan kredit tersimpan.',
    invalid: 'Isi batas kredit (angka) dan lama tempo 0–365 hari.',
    reasonRequired: 'Tulis alasan (minimal 3 huruf).',
    conflict: 'Pengaturan berubah di tempat lain. Muat ulang halaman.',
    unknown: 'Hasilnya belum pasti. Tekan tombol yang sama sekali lagi; tidak akan dobel.',
    zeroTerm: 'Tempo 0 hari berarti pelanggan belum boleh kredit.',
  },
  'en-US': {
    title: 'Credit / terms',
    none: 'This customer has no credit settings yet, so credit sales are not allowed.',
    limit: 'Credit limit (Rp)',
    term: 'Payment term (days)',
    outstanding: 'Current debt',
    available: 'Remaining limit',
    overdue: (n: number, days: number) =>
      `${n} invoice(s) more than ${days} days late — new credit is blocked until paid (or approved by the checker).`,
    allowed: 'Credit allowed',
    notAllowed: 'Credit not allowed',
    stopped: 'Credit stopped',
    save: 'Save',
    create: 'Set up credit',
    saving: 'Saving…',
    stop: 'Stop credit',
    stopReason: 'Reason for stopping',
    reactivate: 'Reactivate with the values above',
    saved: 'Credit settings saved.',
    invalid: 'Enter a numeric credit limit and a term of 0–365 days.',
    reasonRequired: 'Write a reason (at least 3 letters).',
    conflict: 'The settings changed elsewhere. Reload the page.',
    unknown:
      'The result is not certain yet. Press the same button again; nothing will be duplicated.',
    zeroTerm: 'A 0-day term means credit is not allowed yet.',
  },
} as const;

const rp = (v: string, locale: Locale) =>
  'Rp ' + formatSalesDecimal(v.replace(/\.00$/u, ''), locale);
/** "5.000.000" or "5000000" → "5000000"; null when not a non-negative number. */
export function limitInput(raw: string): string | null {
  const v = raw.trim().replace(/[.\s]/gu, '').replace(',', '.');
  return /^(0|[1-9]\d{0,16})(\.\d{1,2})?$/u.test(v) ? v : null;
}

export function CustomerCreditView({
  profile,
  locale,
  canCreate,
  canUpdate,
  canStop,
  busy,
  message,
  onSave,
  onStop,
}: {
  profile: CreditProfile | null;
  locale: Locale;
  canCreate: boolean;
  canUpdate: boolean;
  canStop: boolean;
  busy: boolean;
  message: { kind: 'success' | 'error'; text: string } | null;
  onSave: (input: { credit_limit: string; payment_term_days: number; reactivate: boolean }) => void;
  onStop: (reason: string) => void;
}) {
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const [limit, setLimit] = useState(profile ? profile.credit_limit.replace(/\.00$/u, '') : '');
  const [term, setTerm] = useState(profile ? String(profile.payment_term_days) : '14');
  const [reason, setReason] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const editable = profile ? canUpdate : canCreate;
  const stopped = profile?.credit_status === 'INACTIVE';
  const submit = (reactivate: boolean) => {
    const value = limitInput(limit),
      days = Number(term);
    if (!value || !Number.isInteger(days) || days < 0 || days > 365) return setLocal(t.invalid);
    setLocal(null);
    onSave({ credit_limit: value, payment_term_days: days, reactivate });
  };
  return (
    <section className="card stack" aria-labelledby="credit-heading">
      <h2 id="credit-heading">{t.title}</h2>
      {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
      {local ? <Notice kind="error">{local}</Notice> : null}
      {profile ? (
        <>
          <p>
            <StatusBadge tone={stopped ? 'bad' : profile.credit_allowed ? 'good' : 'off'}>
              {stopped ? t.stopped : profile.credit_allowed ? t.allowed : t.notAllowed}
            </StatusBadge>
          </p>
          <dl className="master-definition-grid">
            <div>
              <dt>{t.limit}</dt>
              <dd>{rp(profile.credit_limit, locale)}</dd>
            </div>
            <div>
              <dt>{t.term}</dt>
              <dd>{profile.payment_term_days}</dd>
            </div>
            <div>
              <dt>{t.outstanding}</dt>
              <dd>{rp(profile.exposure.outstanding, locale)}</dd>
            </div>
            <div>
              <dt>{t.available}</dt>
              <dd>{rp(profile.exposure.available, locale)}</dd>
            </div>
          </dl>
          {profile.exposure.overdue_invoices > 0 ? (
            <Notice kind="error">
              {t.overdue(profile.exposure.overdue_invoices, profile.exposure.grace_days)}
            </Notice>
          ) : null}
        </>
      ) : (
        <p>{t.none}</p>
      )}
      {editable ? (
        <form
          className="filter-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit(false);
          }}
        >
          <div className="field">
            <label htmlFor="credit-limit">{t.limit}</label>
            <input
              id="credit-limit"
              inputMode="decimal"
              required
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="credit-term">{t.term}</label>
            <input
              id="credit-term"
              type="number"
              min={0}
              max={365}
              required
              aria-describedby="credit-term-hint"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
            />
            <small id="credit-term-hint" className="tip-text">
              {t.zeroTerm}
            </small>
          </div>
          <div className="filter-actions">
            {stopped ? (
              <Button type="button" disabled={busy} onClick={() => submit(true)}>
                {busy ? t.saving : t.reactivate}
              </Button>
            ) : (
              <Button type="submit" disabled={busy}>
                {busy ? t.saving : profile ? t.save : t.create}
              </Button>
            )}
          </div>
        </form>
      ) : null}
      {profile && !stopped && canStop ? (
        <form
          className="filter-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length < 3) return setLocal(t.reasonRequired);
            setLocal(null);
            onStop(reason.trim());
          }}
        >
          <div className="field">
            <label htmlFor="credit-stop-reason">{t.stopReason}</label>
            <input
              id="credit-stop-reason"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <div className="filter-actions">
            <Button type="submit" className="secondary" disabled={busy}>
              {t.stop}
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

export function CustomerCreditPanel({ customerId }: { customerId: string }) {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const context = useCustomerContext();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const intent = useRef<{ body: string; key: string } | null>(null);
  const queryKey = ['customer-credit', context.scope, customerId];
  const query = useQuery({
    queryKey,
    enabled: context.can('finance.customer_credit.read'),
    queryFn: async () =>
      (
        await apiRequest<CreditProfile[]>(
          `/api/v1/customer-credit-profiles?customer_id=${encodeURIComponent(customerId)}`,
          context,
        )
      ).data[0] ?? null,
  });
  if (!context.can('finance.customer_credit.read') || query.data === undefined) return null;
  const profile = query.data;

  async function send(
    path: string,
    method: 'POST' | 'PATCH',
    body: Record<string, unknown>,
    version?: number,
  ) {
    if (busy) return;
    const serialized = JSON.stringify([path, body]);
    if (intent.current?.body !== serialized)
      intent.current = { body: serialized, key: crypto.randomUUID() };
    setBusy(true);
    setMessage(null);
    try {
      await apiRequest(path, {
        ...context,
        method,
        idempotencyKey: intent.current.key,
        ...(version ? { expectedVersion: version } : {}),
        body,
      });
      intent.current = null;
      setMessage({ kind: 'success', text: t.saved });
      await client.invalidateQueries({ queryKey: ['customer-credit', context.scope, customerId] });
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status ?? 500) >= 500)
        return setMessage({ kind: 'error', text: t.unknown });
      intent.current = null;
      setMessage({
        kind: 'error',
        text: error.code === 'VERSION_CONFLICT' ? t.conflict : error.message,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <CustomerCreditView
      key={`${profile?.id ?? 'new'}-${profile?.version_no ?? 0}`}
      profile={profile}
      locale={locale}
      canCreate={context.can('finance.customer_credit.create')}
      canUpdate={context.can('finance.customer_credit.update')}
      canStop={context.can('finance.customer_credit.deactivate')}
      busy={busy}
      message={message}
      onSave={(input) =>
        void (profile
          ? send(
              `/api/v1/customer-credit-profiles/${profile.id}`,
              'PATCH',
              {
                expected_version: profile.version_no,
                credit_limit: input.credit_limit,
                payment_term_days: input.payment_term_days,
                ...(input.reactivate ? { credit_status: 'ACTIVE' } : {}),
              },
              profile.version_no,
            )
          : send('/api/v1/customer-credit-profiles', 'POST', {
              customer_id: customerId,
              credit_limit: input.credit_limit,
              payment_term_days: input.payment_term_days,
            }))
      }
      onStop={(reason) =>
        void (
          profile &&
          send(
            `/api/v1/customer-credit-profiles/${profile.id}/deactivate`,
            'POST',
            { expected_version: profile.version_no, reason },
            profile.version_no,
          )
        )
      }
    />
  );
}
