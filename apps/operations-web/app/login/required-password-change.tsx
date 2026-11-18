'use client';

import { Button, Notice } from '@tbpsr/ui';
import { useRef, useState } from 'react';
import { PasswordField } from '../components/password-field';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';

// DEMO-B1 (Owner decision 2026-11-18): the first sign-in with a temporary password asks the
// person to choose their own password. The temporary password stays only in memory.

const text = {
  'id-ID': {
    title: 'Buat kata sandi baru',
    intro:
      'Kata sandi Anda adalah kata sandi sementara dari admin. Buat kata sandi baru milik Anda sendiri untuk melanjutkan.',
    newPassword: 'Kata sandi baru',
    confirm: 'Ulangi kata sandi baru',
    hint: 'Minimal 12 karakter, tidak memuat username, dan berbeda dari kata sandi sementara.',
    save: 'Simpan dan masuk',
    saving: 'Menyimpan…',
    back: 'Kembali',
    mismatch: 'Kedua kata sandi baru belum sama.',
    tooShort: 'Kata sandi baru minimal 12 karakter.',
    rejected: 'Kata sandi baru belum memenuhi syarat. Pilih yang lain.',
    same: 'Kata sandi baru harus berbeda dari kata sandi sementara.',
    expired: 'Kata sandi sementara sudah tidak berlaku. Minta admin membuat yang baru.',
    tooMany: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.',
    unknown: 'Hasilnya belum pasti. Tekan tombol yang sama sekali lagi.',
  },
  'en-US': {
    title: 'Create a new password',
    intro:
      'You signed in with a temporary password from an administrator. Choose your own password to continue.',
    newPassword: 'New password',
    confirm: 'Repeat new password',
    hint: 'At least 12 characters, without the username, and different from the temporary password.',
    save: 'Save and sign in',
    saving: 'Saving…',
    back: 'Back',
    mismatch: 'The two new passwords do not match.',
    tooShort: 'The new password needs at least 12 characters.',
    rejected: 'The new password does not meet the rules. Choose another one.',
    same: 'The new password must differ from the temporary one.',
    expired: 'The temporary password is no longer valid. Ask an administrator for a new one.',
    tooMany: 'Too many attempts. Wait a moment and try again.',
    unknown: 'The result is not certain yet. Press the same button again.',
  },
} as const;
type Key = keyof (typeof text)['id-ID'];

export function RequiredPasswordChange({
  username,
  temporaryPassword,
  onChanged,
  onCancel,
}: {
  username: string;
  temporaryPassword: string;
  onChanged: (newPassword: string) => Promise<void>;
  onCancel: () => void;
}) {
  const { locale } = useLocale();
  const t = (key: Key) => (locale === 'en-US' ? text['en-US'] : text['id-ID'])[key];
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Key | null>(null);
  // One key per intent so a retry after an uncertain result cannot change twice.
  const intent = useRef<{ key: string; password: string } | null>(null);

  async function submit() {
    setProblem(null);
    if (next.length < 12) return setProblem('tooShort');
    if (next !== repeat) return setProblem('mismatch');
    if (next === temporaryPassword) return setProblem('same');
    if (intent.current?.password !== next)
      intent.current = { key: crypto.randomUUID(), password: next };
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/password/change-required', {
        method: 'POST',
        idempotencyKey: intent.current.key,
        body: { username, current_password: temporaryPassword, new_password: next },
      });
      intent.current = null;
      await onChanged(next);
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'AUTH_INVALID_CREDENTIALS') setProblem('expired');
        else if (error.code === 'VALIDATION_FAILED') {
          const field = error.fieldErrors?.[0]?.code;
          setProblem(field === 'SAME_AS_TEMPORARY' ? 'same' : 'rejected');
        } else if (error.status === 429) setProblem('tooMany');
        else setProblem('unknown');
        if (error.code !== 'DEPENDENCY_UNAVAILABLE' && (error.status ?? 500) < 500)
          intent.current = null;
      } else setProblem('unknown');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="form-stack"
      aria-label={t('title')}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Notice>{t('intro')}</Notice>
      {problem ? <Notice kind="error">{t(problem)}</Notice> : null}
      <PasswordField
        id="new-password"
        label={t('newPassword')}
        autoComplete="new-password"
        value={next}
        onChange={(event) => setNext(event.target.value)}
      />
      <PasswordField
        id="repeat-password"
        label={t('confirm')}
        autoComplete="new-password"
        value={repeat}
        onChange={(event) => setRepeat(event.target.value)}
      />
      <p className="field-hint">{t('hint')}</p>
      <Button type="submit" disabled={busy || !next || !repeat}>
        {busy ? t('saving') : t('save')}
      </Button>
      <Button className="secondary" type="button" onClick={onCancel}>
        {t('back')}
      </Button>
    </form>
  );
}

export const requiredPasswordChangeTitle = (locale: string) =>
  (locale === 'en-US' ? text['en-US'] : text['id-ID']).title;
