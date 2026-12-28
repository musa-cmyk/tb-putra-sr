'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { Fold } from '../../components/tidy';

// SETUP-02 (Owner decision 2026-11-19, DEMO-B3a): the store creates its own payment methods.

export const CREATABLE_TYPES = ['CASH', 'BANK_TRANSFER', 'QRIS', 'RECEIVABLE'] as const;
type MethodType = (typeof CREATABLE_TYPES)[number];
type Draft = { code: string; name: string; method_type: MethodType | '' };

const text = {
  'id-ID': {
    title: 'Tambah metode bayar',
    code: 'Kode',
    codeHint: 'Huruf besar, angka, tanda - atau _. Contoh: TRF-BCA.',
    name: 'Nama yang tampil di kasir',
    type: 'Jenis',
    choose: 'Pilih jenis',
    types: {
      CASH: 'Tunai',
      BANK_TRANSFER: 'Transfer bank (wajib isi nomor referensi)',
      QRIS: 'QRIS statis (wajib isi nomor referensi)',
      RECEIVABLE: 'Kredit / tempo (menjadi piutang)',
    },
    create: 'Tambah',
    saving: 'Menyimpan…',
    done: 'Metode bayar ditambahkan. Supaya bisa dipakai di loket, ajukan lewat menu Metode bayar per loket.',
    duplicate: 'Kode ini sudah dipakai. Pilih kode lain.',
    forbidden: 'Anda belum punya izin menambah metode bayar.',
    approval:
      'Penambahan metode bayar di toko ini harus lewat persetujuan; jalur langsung ditutup.',
    invalid: 'Periksa kode, nama, dan jenisnya.',
    unknown: 'Hasilnya belum pasti. Tekan Tambah sekali lagi; data tidak akan dobel.',
  },
  'en-US': {
    title: 'Add payment method',
    code: 'Code',
    codeHint: 'Capital letters, digits, - or _. Example: TRF-BCA.',
    name: 'Name shown at the cashier',
    type: 'Type',
    choose: 'Choose a type',
    types: {
      CASH: 'Cash',
      BANK_TRANSFER: 'Bank transfer (reference number required)',
      QRIS: 'Static QRIS (reference number required)',
      RECEIVABLE: 'Credit / terms (becomes a receivable)',
    },
    create: 'Add',
    saving: 'Saving…',
    done: 'Payment method added. To use it at a counter, propose it in Methods per counter.',
    duplicate: 'This code is already used. Choose another one.',
    forbidden: 'You do not have permission to add payment methods.',
    approval: 'Adding payment methods in this store requires approval; the direct path is closed.',
    invalid: 'Check the code, name and type.',
    unknown: 'The result is not certain yet. Press Add again; nothing will be duplicated.',
  },
} as const;
type Problem = 'duplicate' | 'forbidden' | 'approval' | 'invalid' | 'unknown';

export function PaymentMethodCreate() {
  const { locale } = useLocale();
  const t = locale === 'en-US' ? text['en-US'] : text['id-ID'];
  const { accessToken, profile } = useSession();
  const client = useQueryClient();
  const [draft, setDraft] = useState<Draft>({ code: '', name: '', method_type: '' });
  const [state, setState] = useState<'idle' | 'pending' | 'done' | Problem>('idle');
  // Same intent → same key, so a retry after an uncertain result cannot create twice.
  const intent = useRef<{ key: string; body: string } | null>(null);
  if (!profile?.permissions.includes('master.payment_method.create')) return null;

  async function submit() {
    if (state === 'pending') return;
    const body = {
      code: draft.code.trim(),
      name: draft.name.trim(),
      method_type: draft.method_type,
    };
    if (!body.code || !body.name || !body.method_type) return setState('invalid');
    const serialized = JSON.stringify(body);
    if (intent.current?.body !== serialized)
      intent.current = { key: crypto.randomUUID(), body: serialized };
    setState('pending');
    try {
      await apiRequest('/api/v1/payment-methods', {
        accessToken: accessToken!,
        companyId: profile!.session.context.company_id,
        method: 'POST',
        idempotencyKey: intent.current.key,
        body,
      });
      intent.current = null;
      setDraft({ code: '', name: '', method_type: '' });
      setState('done');
      void client.invalidateQueries({ queryKey: ['payment-method-master-list'] });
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
    <Fold title={t.title}>
      {state === 'done' ? <Notice kind="success">{t.done}</Notice> : null}
      {state !== 'idle' && state !== 'pending' && state !== 'done' ? (
        <Notice kind="error">{t[state]}</Notice>
      ) : null}
      <form
        aria-label={t.title}
        className="form-grid"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="field">
          <label htmlFor="method-code">{t.code}</label>
          <input
            id="method-code"
            required
            maxLength={32}
            pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
            aria-describedby="method-code-hint"
            value={draft.code}
            onChange={(e) => setDraft({ ...draft, code: e.target.value.toUpperCase() })}
          />
          <small id="method-code-hint" className="tip-text">
            {t.codeHint}
          </small>
        </div>
        <div className="field">
          <label htmlFor="method-name">{t.name}</label>
          <input
            id="method-name"
            required
            maxLength={96}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="method-type">{t.type}</label>
          <select
            id="method-type"
            required
            value={draft.method_type}
            onChange={(e) => setDraft({ ...draft, method_type: e.target.value as MethodType })}
          >
            <option value="">{t.choose}</option>
            {CREATABLE_TYPES.map((type) => (
              <option key={type} value={type}>
                {t.types[type]}
              </option>
            ))}
          </select>
        </div>
        <div className="page-actions">
          <button type="submit" disabled={state === 'pending'}>
            {state === 'pending' ? t.saving : t.create}
          </button>
        </div>
      </form>
    </Fold>
  );
}
