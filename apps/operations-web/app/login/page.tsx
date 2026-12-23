'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { Button, Field, Notice } from '@tbpsr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { MakerCredit } from '../components/maker-credit';
import { PasswordField } from '../components/password-field';
import { ApiError, apiRequest } from '../lib/api';
import { LanguageSwitch, useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { RequiredPasswordChange, requiredPasswordChangeTitle } from './required-password-change';

interface LoginInput {
  username: string;
  password: string;
}

// LOGIN-02 (Owner request 2026-11-18): "Ingat saya" keeps the sign-in after the browser closes
// and remembers only the username on this device. The password itself is never stored by the
// app; the browser's own password manager may offer to save it.
const REMEMBER_KEY = 'tbpsr.login.remember';
function readRemembered(): string | null {
  try {
    return localStorage.getItem(REMEMBER_KEY);
  } catch {
    return null;
  }
}
function writeRemembered(username: string | null) {
  try {
    if (username) localStorage.setItem(REMEMBER_KEY, username);
    else localStorage.removeItem(REMEMBER_KEY);
  } catch {
    // Storage may be blocked; remembering is only a convenience.
  }
}
interface LoginResult {
  access_token?: string;
  challenge_id?: string;
  challenge_token?: string;
  allowed_methods?: string[];
  expires_at: string;
}

export default function LoginPage() {
  const router = useRouter();
  const { setAccessToken } = useSession();
  const { t, locale } = useLocale();
  const loginSchema = useMemo(
    () =>
      z.object({
        username: z.string().trim().min(1, t('usernameRequired')),
        password: z.string().min(1, t('passwordRequired')),
      }),
    [t],
  );
  const [failure, setFailure] = useState<{ message: string; requestId?: string } | null>(null);
  const [challenge, setChallenge] = useState<LoginResult | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [method, setMethod] = useState<'TOTP' | 'RECOVERY'>('TOTP');
  const [mfaBusy, setMfaBusy] = useState(false);
  // DEMO-B1: credentials kept in memory only while the person replaces a temporary password.
  const [pendingChange, setPendingChange] = useState<LoginInput | null>(null);
  const [remember, setRemember] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    setValue,
  } = useForm<LoginInput>({ resolver: zodResolver(loginSchema) });
  useEffect(() => {
    const remembered = readRemembered();
    if (remembered) {
      setValue('username', remembered);
      setRemember(true);
    }
  }, [setValue]);

  async function finish(accessToken: string) {
    await setAccessToken(accessToken);
    router.replace('/select-context');
  }

  async function login(input: LoginInput) {
    setFailure(null);
    try {
      const response = await apiRequest<LoginResult>('/api/v1/auth/login', {
        method: 'POST',
        idempotent: true,
        body: {
          ...input,
          client_type: 'OPERATIONS_WEB',
          client_name: 'TB Putra SR Operations',
          remember_device: remember,
        },
      });
      writeRemembered(remember ? input.username.trim() : null);
      if (response.data.access_token) await finish(response.data.access_token);
      else setChallenge(response.data);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'PASSWORD_CHANGE_REQUIRED') {
        setPendingChange(input);
        return;
      }
      const apiError =
        error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', t('loginFailed'));
      setFailure({
        message: loginFailureText(apiError),
        ...(apiError.requestId ? { requestId: apiError.requestId } : {}),
      });
    }
  }

  // Plain-language messages; the server's technical text is never shown on this page.
  function loginFailureText(error: ApiError): string {
    if (error.code === 'AUTH_INVALID_CREDENTIALS') return t('wrongCredentials');
    if (error.code === 'AUTH_RATE_LIMITED')
      return /session/i.test(error.message) ? t('tooManySessions') : t('tooManyAttempts');
    if (error.code === 'AUTH_CSRF_FAILED') return t('reloadPage');
    return t('loginFailed');
  }

  async function verifyMfa() {
    if (!challenge?.challenge_id || !challenge.challenge_token || !mfaCode.trim()) return;
    setMfaBusy(true);
    setFailure(null);
    try {
      const response = await apiRequest<LoginResult>('/api/v1/auth/mfa/verify', {
        method: 'POST',
        idempotent: true,
        body: {
          challenge_id: challenge.challenge_id,
          challenge_token: challenge.challenge_token,
          method,
          code: mfaCode.trim(),
          remember_device: remember,
        },
      });
      if (!response.data.access_token) throw new ApiError('AUTH_MFA_INVALID', t('mfaNoSession'));
      await finish(response.data.access_token);
    } catch (error) {
      const apiError =
        error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', t('mfaFailed'));
      setFailure({
        message:
          apiError.code === 'AUTH_MFA_INVALID' || apiError.code === 'VALIDATION_FAILED'
            ? t('mfaFailed')
            : loginFailureText(apiError),
        ...(apiError.requestId ? { requestId: apiError.requestId } : {}),
      });
    } finally {
      setMfaBusy(false);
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
          <p className="eyebrow">{t('systemEyebrow')}</p>
          <h1 id="brand-heading">TB Putra Sumber Rejeki</h1>
          <p>{t('systemBoundary')}</p>
        </div>
      </section>
      <section className="auth-panel" aria-labelledby="login-heading">
        <div className="card form-stack">
          <LanguageSwitch />
          <div>
            <h2 id="login-heading">
              {pendingChange
                ? requiredPasswordChangeTitle(locale)
                : challenge
                  ? t('verifyMfa')
                  : t('signIn')}
            </h2>
          </div>
          {failure ? (
            <Notice kind="error">
              {failure.message}
              {failure.requestId ? (
                <small className="muted">
                  {' '}
                  {t('supportCode')}: {failure.requestId}
                </small>
              ) : null}
            </Notice>
          ) : null}
          {pendingChange ? (
            <RequiredPasswordChange
              username={pendingChange.username}
              temporaryPassword={pendingChange.password}
              onCancel={() => setPendingChange(null)}
              onChanged={async (newPassword) => {
                const credentials = { username: pendingChange.username, password: newPassword };
                setPendingChange(null);
                await login(credentials);
              }}
            />
          ) : !challenge ? (
            <form
              className="form-stack"
              onSubmit={(event) => {
                void handleSubmit(login)(event);
              }}
              noValidate
            >
              <Field
                id="username"
                label={t('username')}
                autoComplete="username"
                {...register('username')}
                error={errors.username?.message}
              />
              <PasswordField
                id="password"
                label={t('password')}
                autoComplete="current-password"
                {...register('password')}
                error={errors.password?.message}
              />
              <div className="remember-device">
                <input
                  id="remember-device"
                  type="checkbox"
                  checked={remember}
                  aria-describedby="remember-device-hint"
                  onChange={(event) => setRemember(event.target.checked)}
                />
                <div>
                  <label htmlFor="remember-device">{t('rememberDevice')}</label>
                  <p id="remember-device-hint" className="field-hint">
                    {t('rememberDeviceHint')}
                  </p>
                </div>
              </div>
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? t('checking') : t('signIn')}
              </Button>
              <Link href="/forgot-password">{t('forgotPassword')}</Link>
            </form>
          ) : (
            <div className="form-stack">
              <div className="field">
                <label htmlFor="mfa-method">{t('method')}</label>
                <select
                  id="mfa-method"
                  value={method}
                  onChange={(event) => setMethod(event.target.value as 'TOTP' | 'RECOVERY')}
                >
                  <option value="TOTP">{t('authenticatorApp')}</option>
                  <option value="RECOVERY">{t('recoveryCode')}</option>
                </select>
              </div>
              <Field
                id="mfa-code"
                label={method === 'TOTP' ? t('sixDigitCode') : t('recoveryCode')}
                inputMode={method === 'TOTP' ? 'numeric' : 'text'}
                autoComplete="one-time-code"
                value={mfaCode}
                onChange={(event) => setMfaCode(event.target.value)}
              />
              <Button
                type="button"
                disabled={mfaBusy || !mfaCode.trim()}
                onClick={() => {
                  void verifyMfa();
                }}
              >
                {mfaBusy ? t('verifying') : t('verify')}
              </Button>
              <Button
                className="secondary"
                type="button"
                onClick={() => {
                  setChallenge(null);
                  setMfaCode('');
                }}
              >
                {t('back')}
              </Button>
            </div>
          )}
        </div>
        <MakerCredit en={locale === 'en-US'} />
      </section>
    </main>
  );
}
