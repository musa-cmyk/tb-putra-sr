'use client';

import { Button, Field, Notice } from '@tbpsr/ui';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { PasswordField } from '../components/password-field';
import { ApiError, apiRequest } from '../lib/api';
import { LanguageSwitch, useLocale } from '../lib/i18n';

// PWD-02 (Owner decision 2026-11-18): forgot password with a 6-digit code sent by email.

const text = {
  'id-ID': {
    title: 'Lupa kata sandi',
    intro:
      'Masukkan username atau email akun Anda. Kami akan mengirim kode 6 digit ke email yang terdaftar di akun itu.',
    identifier: 'Username atau email',
    send: 'Kirim kode',
    sending: 'Mengirim…',
    sent: 'Bila akun itu terdaftar dan punya email, kode sudah dikirim. Periksa juga folder Spam. Kode berlaku {minutes} menit.',
    code: 'Kode dari email (6 digit)',
    newPassword: 'Kata sandi baru',
    confirm: 'Ulangi kata sandi baru',
    hint: 'Minimal 12 karakter dan tidak memuat username.',
    save: 'Simpan kata sandi baru',
    saving: 'Menyimpan…',
    resend: 'Kirim ulang kode',
    done: 'Kata sandi baru tersimpan. Semua sesi lama sudah dikeluarkan. Silakan masuk dengan kata sandi baru.',
    toLogin: 'Ke halaman masuk',
    back: 'Kembali ke halaman masuk',
    required: 'Isi username atau email terlebih dahulu.',
    mismatch: 'Kedua kata sandi baru belum sama.',
    tooShort: 'Kata sandi baru minimal 12 karakter.',
    badCode: 'Kode salah, sudah dipakai, atau sudah kedaluwarsa. Minta kode baru bila perlu.',
    rejected: 'Kata sandi baru belum memenuhi syarat. Pilih yang lain.',
    unavailable:
      'Fitur lupa kata sandi lewat email belum diaktifkan. Minta admin mengatur kata sandi sementara untuk Anda.',
    tooMany: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.',
    unknown: 'Hasilnya belum pasti. Tekan tombol yang sama sekali lagi.',
  },
  'en-US': {
    title: 'Forgot password',
    intro:
      "Enter your account's username or email. We will send a 6-digit code to the email on that account.",
    identifier: 'Username or email',
    send: 'Send code',
    sending: 'Sending…',
    sent: 'If that account exists and has an email, a code has been sent. Check the Spam folder too. The code is valid for {minutes} minutes.',
    code: 'Code from the email (6 digits)',
    newPassword: 'New password',
    confirm: 'Repeat new password',
    hint: 'At least 12 characters and without the username.',
    save: 'Save new password',
    saving: 'Saving…',
    resend: 'Send the code again',
    done: 'Your new password is saved and every old session was signed out. Sign in with the new password.',
    toLogin: 'Go to sign in',
    back: 'Back to sign in',
    required: 'Enter a username or email first.',
    mismatch: 'The two new passwords do not match.',
    tooShort: 'The new password needs at least 12 characters.',
    badCode: 'The code is wrong, used or expired. Ask for a new code if needed.',
    rejected: 'The new password does not meet the rules. Choose another one.',
    unavailable:
      'Password reset by email is not enabled yet. Ask an administrator for a temporary password.',
    tooMany: 'Too many attempts. Wait a moment and try again.',
    unknown: 'The result is not certain yet. Press the same button again.',
  },
} as const;
type Key = keyof (typeof text)['id-ID'];

function problemFor(error: unknown): Key {
  if (!(error instanceof ApiError)) return 'unknown';
  if (error.code === 'AUTH_RESET_INVALID') return 'badCode';
  if (error.code === 'DEPENDENCY_UNAVAILABLE' && error.status === 503) return 'unavailable';
  if (error.status === 429) return 'tooMany';
  if (error.code === 'VALIDATION_FAILED') return 'rejected';
  return 'unknown';
}

export default function ForgotPasswordPage() {
  const { locale } = useLocale();
  const t = (key: Key) => (locale === 'en-US' ? text['en-US'] : text['id-ID'])[key];
  const [identifier, setIdentifier] = useState('');
  const [minutes, setMinutes] = useState<number | null>(null);
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Key | null>(null);
  const [done, setDone] = useState(false);
  // One idempotency key per intent; a retry after an uncertain result reuses it.
  const sendIntent = useRef<{ key: string; identifier: string } | null>(null);
  const resetIntent = useRef<{ key: string; fingerprint: string } | null>(null);

  async function send(again = false) {
    setProblem(null);
    const value = identifier.trim();
    if (!value) return setProblem('required');
    if (again || sendIntent.current?.identifier !== value)
      sendIntent.current = { key: crypto.randomUUID(), identifier: value };
    setBusy(true);
    try {
      const response = await apiRequest<{ expires_in_seconds: number }>(
        '/api/v1/auth/password/forgot',
        {
          method: 'POST',
          idempotencyKey: sendIntent.current.key,
          body: { identifier: value },
        },
      );
      setMinutes(Math.round(response.data.expires_in_seconds / 60));
      setCode('');
    } catch (error) {
      setProblem(problemFor(error));
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setProblem(null);
    if (next.length < 12) return setProblem('tooShort');
    if (next !== repeat) return setProblem('mismatch');
    const fingerprint = `${identifier.trim()}\u0000${code.trim()}\u0000${next}`;
    if (resetIntent.current?.fingerprint !== fingerprint)
      resetIntent.current = { key: crypto.randomUUID(), fingerprint };
    setBusy(true);
    try {
      await apiRequest('/api/v1/auth/password/reset', {
        method: 'POST',
        idempotencyKey: resetIntent.current.key,
        body: { identifier: identifier.trim(), code: code.trim(), new_password: next },
      });
      resetIntent.current = null;
      setNext('');
      setRepeat('');
      setDone(true);
    } catch (error) {
      const key = problemFor(error);
      if (key !== 'unknown') resetIntent.current = null;
      setProblem(key);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-layout">
      <section className="auth-brand" aria-labelledby="brand-heading">
        <div>
          {/* Logo resmi Putra SR (tanda segitiga), proporsi asli dipertahankan. */}
          <img
            className="auth-logo"
            src="/brand/mark-putra-sr.png"
            alt=""
            width="128"
            height="113"
          />
          <h1 id="brand-heading">TB Putra Sumber Rejeki</h1>
        </div>
      </section>
      <section className="auth-panel" aria-labelledby="forgot-heading">
        <div className="card form-stack">
          <LanguageSwitch />
          <h2 id="forgot-heading">{t('title')}</h2>
          {problem ? <Notice kind="error">{t(problem)}</Notice> : null}
          {done ? (
            <>
              <Notice kind="success">{t('done')}</Notice>
              <Link className="button-link" href="/login">
                {t('toLogin')}
              </Link>
            </>
          ) : minutes === null ? (
            <form
              className="form-stack"
              aria-label={t('title')}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <p>{t('intro')}</p>
              <Field
                id="reset-identifier"
                label={t('identifier')}
                autoComplete="username"
                value={identifier}
                onChange={(event) => setIdentifier(event.target.value)}
              />
              <Button type="submit" disabled={busy}>
                {busy ? t('sending') : t('send')}
              </Button>
            </form>
          ) : (
            <form
              className="form-stack"
              aria-label={t('save')}
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void reset();
              }}
            >
              <Notice>{t('sent').replace('{minutes}', String(minutes))}</Notice>
              <Field
                id="reset-code"
                label={t('code')}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              />
              <PasswordField
                id="reset-new-password"
                label={t('newPassword')}
                autoComplete="new-password"
                value={next}
                onChange={(event) => setNext(event.target.value)}
              />
              <PasswordField
                id="reset-repeat-password"
                label={t('confirm')}
                autoComplete="new-password"
                value={repeat}
                onChange={(event) => setRepeat(event.target.value)}
              />
              <p className="field-hint">{t('hint')}</p>
              <Button type="submit" disabled={busy || code.length !== 6 || !next || !repeat}>
                {busy ? t('saving') : t('save')}
              </Button>
              <Button
                className="secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  void send(true);
                }}
              >
                {t('resend')}
              </Button>
            </form>
          )}
          {!done ? <Link href="/login">{t('back')}</Link> : null}
        </div>
      </section>
    </main>
  );
}
