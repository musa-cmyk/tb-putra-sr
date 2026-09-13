'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';

interface UserRow {
  id: string;
  username: string;
  email: string | null;
  account_status: string;
  active: boolean;
  version_no: number;
}
interface RoleRow {
  id: string;
  code: string;
  name: string;
  active: boolean;
  system_role: boolean;
  version_no: number;
}
interface PermissionRow {
  id: string;
  code: string;
  module: string;
  description: string;
  sensitive: boolean;
}
interface Assignment {
  role_id?: string;
  code?: string;
  name?: string;
  scope_key?: string;
  scope_type?: string;
  scope_id?: string;
  effect?: string;
  source?: string;
  active_now?: boolean;
}

export default function AccessAdministrationPage() {
  const { accessToken, profile } = useSession();
  const { t } = useLocale();
  const companyId = profile?.session.context.company_id;
  const queryClient = useQueryClient();
  const [selectedUser, setSelectedUser] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [roleCode, setRoleCode] = useState('');
  const [roleName, setRoleName] = useState('');
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const common = { accessToken: accessToken!, companyId: companyId! };
  const users = useQuery({
    queryKey: ['users', companyId],
    enabled: Boolean(accessToken && companyId),
    queryFn: async () => (await apiRequest<UserRow[]>('/api/v1/users', common)).data,
  });
  const roles = useQuery({
    queryKey: ['roles', companyId],
    enabled: Boolean(accessToken && companyId),
    queryFn: async () => (await apiRequest<RoleRow[]>('/api/v1/roles', common)).data,
  });
  const permissions = useQuery({
    queryKey: ['permissions'],
    enabled: Boolean(accessToken),
    queryFn: async () => (await apiRequest<PermissionRow[]>('/api/v1/permissions', common)).data,
  });
  const assignments = useQuery({
    queryKey: ['access-preview', selectedUser],
    enabled: Boolean(selectedUser && accessToken && companyId),
    queryFn: async () => {
      const [userRoles, userScopes] = await Promise.all([
        apiRequest<Assignment[]>(`/api/v1/users/${selectedUser}/roles`, common),
        apiRequest<Assignment[]>(`/api/v1/users/${selectedUser}/scopes`, common),
      ]);
      return { roles: userRoles.data, scopes: userScopes.data };
    },
  });

  async function mutate(path: string, body: unknown, invalidate: string): Promise<boolean> {
    setMessage(null);
    try {
      await apiRequest(path, { ...common, method: 'POST', idempotent: true, body });
      setMessage({ kind: 'success', text: t('changeSaved') });
      await queryClient.invalidateQueries({ queryKey: [invalidate] });
      return true;
    } catch (error) {
      const apiError =
        error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', t('changeFailed'));
      setMessage({
        kind: 'error',
        text: `${apiError.message}${apiError.requestId ? ` Request ID: ${apiError.requestId}` : ''}`,
      });
      return false;
    }
  }

  const canCreateUser = profile?.permissions.includes('admin.user.create');
  const canCreateRole = profile?.permissions.includes('admin.role.create');
  return (
    <Protected permission="admin.user.read">
      <AppHeader />
      <PageShell eyebrow="ADM-01" title={t('accessAdministration')}>
        {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
        <section className="grid" style={{ marginTop: '1rem' }}>
          <div className="card stack">
            <h2>{t('inviteUser')}</h2>
            <p className="muted">{t('invitedNoDemoPassword')}</p>
            <Field
              id="new-username"
              label={t('username')}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              disabled={!canCreateUser}
            />
            <Field
              id="new-email"
              label={t('optionalEmail')}
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              disabled={!canCreateUser}
            />
            <Button
              type="button"
              disabled={!canCreateUser || !username.trim()}
              onClick={() => {
                void mutate(
                  '/api/v1/users',
                  { username: username.trim(), email: email.trim() || null },
                  'users',
                ).then((saved) => {
                  if (saved) {
                    setUsername('');
                    setEmail('');
                  }
                });
              }}
            >
              {t('createInvitation')}
            </Button>
          </div>
          <div className="card stack">
            <h2>{t('createRole')}</h2>
            <Field
              id="role-code"
              label={t('roleCode')}
              value={roleCode}
              onChange={(event) => setRoleCode(event.target.value.toUpperCase())}
              disabled={!canCreateRole}
            />
            <Field
              id="role-name"
              label={t('roleName')}
              value={roleName}
              onChange={(event) => setRoleName(event.target.value)}
              disabled={!canCreateRole}
            />
            <Button
              type="button"
              disabled={!canCreateRole || !roleCode.trim() || !roleName.trim()}
              onClick={() => {
                void mutate(
                  '/api/v1/roles',
                  { code: roleCode.trim(), name: roleName.trim() },
                  'roles',
                ).then((saved) => {
                  if (saved) {
                    setRoleCode('');
                    setRoleName('');
                  }
                });
              }}
            >
              {t('createRole')}
            </Button>
          </div>
        </section>
        <section className="card stack" style={{ marginTop: '1rem' }}>
          <h2>{t('users')}</h2>
          {users.isLoading ? <p role="status">{t('loadingUsers')}</p> : null}
          {users.isError ? <Notice kind="error">{t('usersUnavailable')}</Notice> : null}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('username')}</th>
                  <th>{t('status')}</th>
                  <th>Email</th>
                  <th>
                    <span className="sr-only">{t('action')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.data?.map((user) => (
                  <tr key={user.id}>
                    <td>{user.username}</td>
                    <td>
                      <StatusBadge>{user.account_status}</StatusBadge>
                    </td>
                    <td>{user.email ?? '—'}</td>
                    <td>
                      <Button
                        className="secondary"
                        type="button"
                        onClick={() => setSelectedUser(user.id)}
                      >
                        {t('viewAccess')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        {selectedUser ? (
          <section className="card stack" style={{ marginTop: '1rem' }}>
            <h2>{t('effectiveAccessPreview')}</h2>
            {assignments.isLoading ? <p role="status">{t('calculatingAccess')}</p> : null}
            <div className="grid">
              <div>
                <h3>{t('scheduledActiveRoles')}</h3>
                <ul>
                  {assignments.data?.roles.map((role, index) => (
                    <li key={`${role.role_id ?? index}`}>
                      {role.name ?? role.code} —{' '}
                      {role.active_now ? t('active') : t('scheduledInactive')}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3>{t('directInheritedScopes')}</h3>
                <ul>
                  {assignments.data?.scopes.map((scope, index) => (
                    <li key={scope.scope_key ?? `${scope.source}-${index}`}>
                      <strong>{scope.effect}</strong> {scope.scope_type}{' '}
                      <span className="mono">{scope.scope_id}</span> ({scope.source})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        ) : null}
        <section className="card stack" style={{ marginTop: '1rem' }}>
          <h2>{t('permissionCatalog')}</h2>
          <p className="muted">
            {permissions.data?.length ?? 0} {t('canonicalPermissions')}
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('module')}</th>
                  <th>{t('code')}</th>
                  <th>{t('classification')}</th>
                </tr>
              </thead>
              <tbody>
                {permissions.data?.map((permission) => (
                  <tr key={permission.id}>
                    <td>{permission.module}</td>
                    <td className="mono">{permission.code}</td>
                    <td>{permission.sensitive ? t('sensitive') : t('standard')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="card stack" style={{ marginTop: '1rem' }}>
          <h2>{t('roles')}</h2>
          <ul>
            {roles.data?.map((role) => (
              <li key={role.id}>
                <strong>{role.code}</strong> — {role.name} · {role.active ? 'ACTIVE' : 'INACTIVE'}
                {role.system_role ? ' · SYSTEM' : ''}
              </li>
            ))}
          </ul>
        </section>
      </PageShell>
    </Protected>
  );
}
