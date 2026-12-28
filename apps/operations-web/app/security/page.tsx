'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { AppHeader } from '../components/app-header';
import { Protected } from '../components/protected';
import { ApiError, apiRequest } from '../lib/api';
import { useLocale } from '../lib/i18n';
import { useSession } from '../providers';
import { IconButton } from '../components/tidy';

interface SessionRow {
  id: string;
  status: string;
  client_type: string;
  client_name: string | null;
  auth_time: string;
  idle_expires_at: string;
  mfa_level: string;
  version_no: number;
  current: boolean;
}
interface Enrollment {
  factor_id: string;
  challenge_id: string;
  challenge_token: string;
  secret: string;
  provisioning_uri: string;
  version_no: number;
}
interface Confirmation {
  recovery_codes: string[];
}

export default function SecurityPage() {
  const { accessToken, profile, logout } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const queryClient = useQueryClient();
  const [failure, setFailure] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [reauthenticationRequired, setReauthenticationRequired] = useState(false);
  const sessions = useQuery({
    queryKey: ['sessions'],
    enabled: Boolean(accessToken),
    queryFn: async () =>
      (await apiRequest<SessionRow[]>('/api/v1/me/sessions', { accessToken: accessToken! })).data,
  });

  async function command<T>(
    path: string,
    body: unknown,
    expectedVersion?: number,
  ): Promise<T | null> {
    if (!accessToken) return null;
    setFailure(null);
    try {
      return (
        await apiRequest<T>(path, {
          method: 'POST',
          accessToken,
          ...(companyId ? { companyId } : {}),
          body,
          idempotent: true,
          ...(expectedVersion ? { expectedVersion } : {}),
        })
      ).data;
    } catch (error) {
      const apiError =
        error instanceof ApiError
          ? error
          : new ApiError('INTERNAL_ERROR', t('securityCommandFailed'));
      setFailure(
        `${apiError.message}${apiError.requestId ? ` Request ID: ${apiError.requestId}` : ''}`,
      );
      return null;
    }
  }

  async function enroll() {
    const result = await command<Enrollment>('/api/v1/me/mfa/totp/enroll', {
      label: 'TB Putra SR Operations',
    });
    if (result) setEnrollment(result);
  }
  async function confirm() {
    if (!enrollment) return;
    const result = await command<Confirmation>(
      '/api/v1/me/mfa/totp/confirm',
      {
        factor_id: enrollment.factor_id,
        challenge_id: enrollment.challenge_id,
        challenge_token: enrollment.challenge_token,
        code,
        expected_version: enrollment.version_no,
      },
      enrollment.version_no,
    );
    if (result) {
      setRecoveryCodes(result.recovery_codes);
      setEnrollment(null);
      setCode('');
      setReauthenticationRequired(true);
    }
  }
  async function revoke(session: SessionRow) {
    const result = await command(
      `/api/v1/me/sessions/${session.id}/revoke`,
      { expected_version: session.version_no },
      session.version_no,
    );
    if (result) {
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      if (session.current) await logout();
    }
  }

  return (
    <Protected>
      <AppHeader />
      <PageShell eyebrow="AUTH-08..13" title={t('accountSecurity')}>
        {failure ? <Notice kind="error">{failure}</Notice> : null}
        {recoveryCodes.length ? (
          <Notice kind="success">
            <strong>{t('saveRecoveryCodes')}</strong>
            <ul>
              {recoveryCodes.map((item) => (
                <li className="mono" key={item}>
                  {item}
                </li>
              ))}
            </ul>
          </Notice>
        ) : null}
        {reauthenticationRequired ? (
          <Notice>
            <strong>{t('securityReauthenticationRequired')}</strong>
            <p>{t('securityReauthenticationExplanation')}</p>
            <Button
              type="button"
              onClick={() => {
                void logout();
              }}
            >
              {t('signInAgain')}
            </Button>
          </Notice>
        ) : null}
        {!reauthenticationRequired ? (
          <>
            <section className="card stack">
              <h2>{t('multiFactorAuthentication')}</h2>
              <p>
                {t('status')}:{' '}
                <StatusBadge status={Boolean(profile?.user.mfa_enabled)}>
                  {profile?.user.mfa_enabled ? t('sessionActive') : t('notEnabled')}
                </StatusBadge>
              </p>
              {!profile?.user.mfa_enabled && !enrollment ? (
                <Button
                  type="button"
                  onClick={() => {
                    void enroll();
                  }}
                >
                  {t('startTotp')}
                </Button>
              ) : null}
              {enrollment ? (
                <div className="form-stack">
                  <p>{t('totpInstruction')}</p>
                  <code className="mono">{enrollment.secret}</code>
                  <Field
                    id="totp-confirm"
                    label={t('sixDigitCode')}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                  <Button
                    type="button"
                    disabled={!code.trim()}
                    onClick={() => {
                      void confirm();
                    }}
                  >
                    {t('confirmMfa')}
                  </Button>
                </div>
              ) : null}
            </section>
            <section className="card stack">
              <h2>{t('activeSessions')}</h2>
              {sessions.isLoading ? (
                <p role="status" className="loading-text">
                  {t('loadingSessions')}
                </p>
              ) : null}
              {sessions.isError ? <Notice kind="error">{t('sessionsUnavailable')}</Notice> : null}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('device')}</th>
                      <th>{t('status')}</th>
                      <th>{t('signedInAt')}</th>
                      <th>{t('idleExpiry')}</th>
                      <th>
                        <span className="sr-only">{t('action')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.data?.map((session) => (
                      <tr key={session.id}>
                        <td>
                          {session.client_name ?? session.client_type}
                          {session.current ? (
                            <>
                              <br />
                              <strong>{t('thisSession')}</strong>
                            </>
                          ) : null}
                        </td>
                        <td>
                          <StatusBadge
                            tone={
                              session.status === 'ACTIVE'
                                ? 'good'
                                : session.status === 'REVOKED'
                                  ? 'bad'
                                  : 'off'
                            }
                          >
                            {session.status === 'ACTIVE'
                              ? t('sessionActive')
                              : session.status === 'REVOKED'
                                ? t('sessionRevoked')
                                : t('sessionExpired')}
                          </StatusBadge>
                        </td>
                        <td>{formatDateTime(session.auth_time)}</td>
                        <td>{formatDateTime(session.idle_expires_at)}</td>
                        <td>
                          {session.status === 'ACTIVE' ? (
                            <IconButton
                              icon="stop"
                              tone="danger"
                              label={t('revokeSession')}
                              onClick={() => {
                                void revoke(session);
                              }}
                            />
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        ) : null}
      </PageShell>
    </Protected>
  );
}
