'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';

// PAY-NC-01a (Owner decision 2026-11-22, NC-02): the Owner adds the store's destination bank
// accounts. Only the last four digits are kept (•••• 1234); the full number is never stored.

type Draft = { code: string; name: string; account_name: string; account_no: string };
const empty: Draft = { code: '', name: '', account_name: '', account_no: '' };

const text = {
  'id-ID': {
    title: 'Tambah rekening bank',
    intro:
      'Rekening tujuan transfer dari pembeli. Yang disimpan hanya 4 angka terakhir nomor rekening.',
    code: 'Kode',
    codeHint: 'Huruf besar, angka, tanda - atau _. Contoh: BCA-TOKO.',
    name: 'Nama bank',
    namePlaceholder: 'Contoh: BCA',
    accountName: 'Atas nama',
    accountNo: 'Nomor rekening',
    accountNoHint: 'Hanya 4 angka terakhir yang disimpan.',
    create: 'Tambah',
    saving: 'Menyimpan…',
    done: (masked: string) =>
      `Rekening ${masked} ditambahkan. Kasir bisa memilihnya saat mencatat pembayaran transfer.`,
    duplicate: 'Kode ini sudah dipakai. Pilih kode lain.',
    forbidden: 'Anda belum punya izin menambah rekening bank.',
    approval: 'Penambahan rekening di toko ini harus lewat persetujuan; jalur langsung ditutup.',
    invalid: 'Periksa kode, nama bank, atas nama, dan nomor rekening (5–34 angka).',
    unknown: 'Hasilnya belum pasti. Tekan Tambah sekali lagi; data tidak akan dobel.',
  },
  'en-US': {
    title: 'Add bank account',
    intro: 'Destination account for customer transfers. Only the last 4 digits are stored.',
    code: 'Code',
    codeHint: 'Capital letters, digits, - or _. Example: BCA-STORE.',
    name: 'Bank name',
    namePlaceholder: 'Example: BCA',
    accountName: 'Account holder',
    accountNo: 'Account number',
    accountNoHint: 'Only the last 4 digits are stored.',
    create: 'Add',
    saving: 'Saving…',
    done: (masked: string) =>
      `Account ${masked} added. Cashiers can choose it when recording a transfer payment.`,
    duplicate: 'This code is already used. Choose another one.',
    forbidden: 'You do not have permission to add bank accounts.',
    approval: 'Adding bank accounts in this store requires approval; the direct path is closed.',
    invalid: 'Check the code, bank name, holder and account number (5–34 digits).',
    unknown: 'The result is not certain yet. Press Add again; nothing will be duplicated.',
  },
} as const;
type Problem = 'duplicate' | 'forbidden' | 'approval' | 'invalid' | 'unknown';

export function BankCreate() {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft>(empty);
  const [state, setState] = useState<'idle' | 'pending' | Problem>('idle');
  const [masked, setMasked] = useState<string | null>(null);
  const intent = useRef<{ key: string; body: string } | null>(null);
  if (!profile?.permissions.includes('master.bank.create')) return null;

  async function submit() {
    if (state === 'pending') return;
    const body = {
      code: draft.code.trim(),
      name: draft.name.trim(),
      account_name: draft.account_name.trim(),
      account_no: draft.account_no.replace(/[\s.-]/gu, ''),
    };
    if (!body.code || !body.name || !body.account_name || !/^\d{5,34}$/u.test(body.account_no))
      return setState('invalid');
    const serialized = JSON.stringify(body);
    if (intent.current?.body !== serialized)
      intent.current = { key: crypto.randomUUID(), body: serialized };
    setState('pending');
    setMasked(null);
    try {
      const response = await apiRequest<{ account_no_masked: string }>('/api/v1/banks', {
        accessToken: accessToken!,
        companyId: profile!.session.context.company_id,
        method: 'POST',
        idempotencyKey: intent.current.key,
        body,
      });
      intent.current = null;
      setDraft(empty);
      setMasked(response.data.account_no_masked);
      setState('idle');
      void client.invalidateQueries({ queryKey: ['bank-reference-list'] });
    } catch (error) {
      if (!(error instanceof ApiError) || (error.status ?? 500) >= 500) return setState('unknown');
      intent.current = null;
      setState(
        error.code === 'CONFLICT'
          ? 'duplicate'
          : error.status === 403
            ? 'forbidden'
            : error.code === 'STATE_CONFLICT'
              ? 'approval'
              : 'invalid',
      );
    }
  }

  return (
    <section className="card stack">
      <h2>{t.title}</h2>
      <p className="muted">{t.intro}</p>
      {masked ? <Notice kind="success">{t.done(masked)}</Notice> : null}
      {state !== 'idle' && state !== 'pending' ? <Notice kind="error">{t[state]}</Notice> : null}
      <form
        aria-label={t.title}
        className="filter-form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field">
          <label htmlFor="bank-code">{t.code}</label>
          <input
            id="bank-code"
            required
            maxLength={32}
            pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
            aria-describedby="bank-code-hint"
            value={draft.code}
            onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })}
          />
          <small id="bank-code-hint" className="muted">
            {t.codeHint}
          </small>
        </div>
        <div className="field">
          <label htmlFor="bank-name">{t.name}</label>
          <input
            id="bank-name"
            required
            maxLength={120}
            placeholder={t.namePlaceholder}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="bank-holder">{t.accountName}</label>
          <input
            id="bank-holder"
            required
            maxLength={160}
            value={draft.account_name}
            onChange={(e) => setDraft({ ...draft, account_name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="bank-account">{t.accountNo}</label>
          <input
            id="bank-account"
            required
            inputMode="numeric"
            maxLength={40}
            aria-describedby="bank-account-hint"
            value={draft.account_no}
            onChange={(e) => setDraft({ ...draft, account_no: e.target.value })}
          />
          <small id="bank-account-hint" className="muted">
            {t.accountNoHint}
          </small>
        </div>
        <div className="filter-actions">
          <button type="submit" disabled={state === 'pending'}>
            {state === 'pending' ? t.saving : t.create}
          </button>
        </div>
      </form>
    </section>
  );
}
