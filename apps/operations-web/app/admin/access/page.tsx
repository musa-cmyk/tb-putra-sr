'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell, StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { AppHeader } from '../../components/app-header';
import { PasswordField } from '../../components/password-field';
import { Protected } from '../../components/protected';
import { ApiError, apiRequest } from '../../lib/api';
import { useLocale } from '../../lib/i18n';
import { useSession } from '../../providers';
import { withErrorTrace } from '../../lib/error-feedback';
import { useAccessText } from './access-i18n';
import { Fold, IconButton, ShortId } from '../../components/tidy';

interface UserRow {
  id: string;
  username: string;
  email: string | null;
  account_status: string;
  password_change_required?: boolean;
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

interface RoleDetail extends RoleRow {
  permissions: Array<{ permission_id: string; code: string; effect: 'ALLOW' | 'DENY' }>;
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
  effective_from?: string;
  effective_to?: string | null;
}

interface AuditRow {
  id: string;
  occurred_at: string;
  action: string;
  actor_type: string;
  actor_user_id: string | null;
  request_id: string | null;
}

type PermissionEffect = 'ALLOW' | 'DENY';

function RolePermissionEditor({
  role,
  catalog,
  busy,
  onSave,
}: {
  role: RoleDetail;
  catalog: PermissionRow[];
  busy: boolean;
  onSave: (assignments: Array<{ permission_id: string; effect: PermissionEffect }>) => void;
}) {
  const a = useAccessText();
  const [draft, setDraft] = useState<Record<string, PermissionEffect | undefined>>(() =>
    Object.fromEntries(
      role.permissions.map((assignment) => [assignment.permission_id, assignment.effect]),
    ),
  );
  const modules = catalog.reduce((grouped, permission) => {
    grouped.set(permission.module, [...(grouped.get(permission.module) ?? []), permission]);
    return grouped;
  }, new Map<string, PermissionRow[]>());

  function setEffect(permissionId: string, effect: PermissionEffect, checked: boolean) {
    setDraft((current) => ({ ...current, [permissionId]: checked ? effect : undefined }));
  }

  return (
    <div className="stack">
      <Notice>{a('replaceWarning').replace('{role}', () => role.code)}</Notice>
      <div className="permission-tree">
        {[...modules.entries()].map(([module, modulePermissions]) => (
          <fieldset className="stack" key={module}>
            <legend>
              <strong>{module}</strong>
            </legend>
            {modulePermissions.map((permission) => (
              <div className="permission-row" key={permission.id}>
                <div>
                  <strong className="mono">{permission.code}</strong>
                  <p className="muted">{permission.description}</p>
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={draft[permission.id] === 'ALLOW'}
                    onChange={(event) => setEffect(permission.id, 'ALLOW', event.target.checked)}
                  />
                  ALLOW
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft[permission.id] === 'DENY'}
                    onChange={(event) => setEffect(permission.id, 'DENY', event.target.checked)}
                  />
                  DENY
                </label>
              </div>
            ))}
          </fieldset>
        ))}
      </div>
      <Button
        type="button"
        disabled={busy}
        onClick={() =>
          onSave(
            Object.entries(draft).flatMap(([permission_id, effect]) =>
              effect ? [{ permission_id, effect }] : [],
            ),
          )
        }
      >
        {a('savePermissions')}
      </Button>
    </div>
  );
}

export default function AccessAdministrationPage() {
  const { accessToken, profile } = useSession();
  const scope = JSON.stringify([
    Boolean(accessToken),
    profile?.user?.id,
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
    profile?.roles,
  ]);
  return (
    <Protected permission="admin.user.read">
      <AccessAdministrationWorkspace key={scope} scope={scope} />
    </Protected>
  );
}

function AccessAdministrationWorkspace({ scope }: { scope: string }) {
  const a = useAccessText();
  const accountStatus = (status: string) =>
    ['ACTIVE', 'INVITED', 'LOCKED', 'INACTIVE'].includes(status)
      ? a(`status${status}` as 'statusACTIVE')
      : status;
  const { accessToken, profile, logout } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const queryClient = useQueryClient();
  const [selectedUser, setSelectedUser] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState('');
  const [userCursors, setUserCursors] = useState<string[]>([]);
  const [roleCursors, setRoleCursors] = useState<string[]>([]);
  const userCursor = userCursors.at(-1);
  const roleCursor = roleCursors.at(-1);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [roleCode, setRoleCode] = useState('');
  const [roleName, setRoleName] = useState('');
  const [roleToAssign, setRoleToAssign] = useState('');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [effectiveTo, setEffectiveTo] = useState('');
  const [scopeType, setScopeType] = useState<'COMPANY' | 'BRANCH' | 'WAREHOUSE' | 'COUNTER'>(
    'COMPANY',
  );
  const [scopeId, setScopeId] = useState('');
  const [scopeEffect, setScopeEffect] = useState<PermissionEffect>('ALLOW');
  const [temporaryPassword, setTemporaryPassword] = useState('');
  const [emailDraft, setEmailDraft] = useState<{ user: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<
    { kind: 'success' } | { kind: 'error'; error: unknown } | null
  >(null);
  const common = { accessToken: accessToken!, companyId: companyId! };
  const hasPermission = (permission: string) => Boolean(profile?.permissions.includes(permission));
  const canReadUsers = hasPermission('admin.user.read');
  const canReadRoles = hasPermission('admin.role.read');
  const canReadPermissions = hasPermission('admin.permission.read');
  const canReadAssignments =
    hasPermission('admin.user_role.read') && hasPermission('admin.user_scope.read');
  const canReadAudit = hasPermission('audit.read');

  const users = useQuery({
    queryKey: ['users', companyId, scope, userCursor],
    enabled: Boolean(accessToken && companyId && canReadUsers),
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '50' });
      if (userCursor) params.set('cursor', userCursor);
      const response = await apiRequest<UserRow[]>(`/api/v1/users?${params}`, common);
      return { items: response.data, nextCursor: response.meta.next_cursor ?? null };
    },
  });
  const roles = useQuery({
    queryKey: ['roles', companyId, scope, roleCursor],
    enabled: Boolean(accessToken && companyId && canReadRoles),
    queryFn: async () => {
      const params = new URLSearchParams({ limit: '50' });
      if (roleCursor) params.set('cursor', roleCursor);
      const response = await apiRequest<RoleRow[]>(`/api/v1/roles?${params}`, common);
      return { items: response.data, nextCursor: response.meta.next_cursor ?? null };
    },
  });
  const permissions = useQuery({
    queryKey: ['permissions', companyId, scope],
    enabled: Boolean(accessToken && canReadPermissions),
    queryFn: async () => (await apiRequest<PermissionRow[]>('/api/v1/permissions', common)).data,
  });
  const assignments = useQuery({
    queryKey: ['access-preview', companyId, scope, selectedUser],
    enabled: Boolean(selectedUser && accessToken && companyId && canReadAssignments),
    queryFn: async () => {
      const [userRoles, userScopes] = await Promise.all([
        apiRequest<Assignment[]>(`/api/v1/users/${selectedUser}/roles`, common),
        apiRequest<Assignment[]>(`/api/v1/users/${selectedUser}/scopes`, common),
      ]);
      return { roles: userRoles.data, scopes: userScopes.data };
    },
  });
  const audit = useQuery({
    queryKey: ['access-audit', companyId, scope, selectedUser],
    enabled: Boolean(selectedUser && accessToken && companyId && canReadAudit),
    queryFn: async () =>
      (
        await apiRequest<AuditRow[]>(
          `/api/v1/audit-logs?limit=20&entity_id=${selectedUser}`,
          common,
        )
      ).data,
  });
  const roleDetail = useQuery({
    queryKey: ['role-detail', companyId, scope, selectedRole],
    enabled: Boolean(selectedRole && accessToken && companyId && canReadRoles),
    queryFn: async () =>
      (await apiRequest<RoleDetail>(`/api/v1/roles/${selectedRole}`, common)).data,
  });
  const userDetail = useQuery({
    queryKey: ['users', companyId, scope, 'detail', selectedUser],
    enabled: Boolean(selectedUser && accessToken && companyId && canReadUsers),
    queryFn: async () => (await apiRequest<UserRow>(`/api/v1/users/${selectedUser}`, common)).data,
  });
  const userRows = !users.isError && canReadUsers ? (users.data?.items ?? []) : [];
  const roleRows = !roles.isError && canReadRoles ? (roles.data?.items ?? []) : [];
  const selectedUserRow = !userDetail.isError && canReadUsers ? userDetail.data : undefined;
  const currentRole = !roleDetail.isError && canReadRoles ? roleDetail.data : undefined;
  const permissionRows = !permissions.isError && canReadPermissions ? permissions.data : undefined;

  async function command(
    path: string,
    options: {
      method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      body?: unknown;
      expectedVersion?: number;
      invalidations: string[];
      reauthenticateCurrentUser?: boolean;
    },
  ): Promise<boolean> {
    setBusy(true);
    setMessage(null);
    try {
      await apiRequest(path, {
        ...common,
        method: options.method ?? 'POST',
        idempotent: true,
        ...(options.body === undefined ? {} : { body: options.body }),
        ...(options.expectedVersion === undefined
          ? {}
          : { expectedVersion: options.expectedVersion }),
      });
      if (options.reauthenticateCurrentUser) {
        await logout();
        return true;
      }
      setMessage({ kind: 'success' });
      await Promise.all(
        options.invalidations.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
      return true;
    } catch (error) {
      setMessage({ kind: 'error', error });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function requiresCurrentUserReauthentication(targetUserId?: string, targetRoleId?: string) {
    return (
      targetUserId === profile?.user.id ||
      Boolean(targetRoleId && profile?.roles.some((role) => role.id === targetRoleId))
    );
  }

  const canCreateUser = hasPermission('admin.user.create');
  const canCreateRole = hasPermission('admin.role.create');
  const canAssignRole = hasPermission('admin.user_role.assign');
  const canRevokeRole = hasPermission('admin.user_role.revoke');
  const canAssignScope = hasPermission('admin.user_scope.assign');
  const canRevokeScope = hasPermission('admin.user_scope.revoke');
  const canManagePermissions = hasPermission('admin.role_permission.manage');
  const canDeactivateUser = hasPermission('admin.user.deactivate');
  const canSetTemporaryPassword = hasPermission('admin.user.update');

  return (
    <>
      <AppHeader />
      <PageShell eyebrow="ADM-01" title={t('accessAdministration')}>
        {message ? (
          <Notice kind={message.kind}>
            {message.kind === 'success'
              ? t('changeSaved')
              : accessError(message.error, a, t('changeFailed'))}
          </Notice>
        ) : null}
        {canCreateUser || canCreateRole ? (
          <section className="stack" aria-label={a('setup')}>
            {canCreateUser ? (
              <Fold title={t('inviteUser')}>
                <div className="form-grid">
                  <Field
                    id="new-username"
                    label={t('username')}
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                  <Field
                    id="new-email"
                    label={t('optionalEmail')}
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                  />
                  <Button
                    type="button"
                    disabled={busy || !username.trim()}
                    onClick={() => {
                      void command('/api/v1/users', {
                        body: { username: username.trim(), email: email.trim() || null },
                        invalidations: ['users'],
                      }).then((saved) => {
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
              </Fold>
            ) : null}
            {canCreateRole ? (
              <Fold title={t('createRole')}>
                <div className="form-grid">
                  <Field
                    id="role-code"
                    label={t('roleCode')}
                    value={roleCode}
                    onChange={(event) => setRoleCode(event.target.value.toUpperCase())}
                  />
                  <Field
                    id="role-name"
                    label={t('roleName')}
                    value={roleName}
                    onChange={(event) => setRoleName(event.target.value)}
                  />
                  <Button
                    type="button"
                    disabled={busy || !roleCode.trim() || !roleName.trim()}
                    onClick={() => {
                      void command('/api/v1/roles', {
                        body: { code: roleCode.trim(), name: roleName.trim() },
                        invalidations: ['roles'],
                      }).then((saved) => {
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
              </Fold>
            ) : null}
          </section>
        ) : null}

        <section className="card stack">
          <h2>{t('users')}</h2>
          {users.isFetching ? (
            <p role="status" className="loading-text">
              {t('loadingUsers')}
            </p>
          ) : null}
          {users.isError ? (
            <Notice kind="error">
              <span>{t('usersUnavailable')}</span>{' '}
              <Button
                className="secondary"
                disabled={users.isFetching}
                onClick={() => void users.refetch()}
              >
                {t('accessRetry')}
              </Button>
            </Notice>
          ) : null}
          {!users.isPending && !users.isError && userRows.length === 0 ? (
            <Notice>{t('accessEmpty')}</Notice>
          ) : null}
          <div className="table-wrap" role="region" aria-label={a('usersTable')} tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>{t('username')}</th>
                  <th>{t('status')}</th>
                  <th>{a('email')}</th>
                  <th>
                    <span className="sr-only">{t('action')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {userRows.map((user) => (
                  <tr key={user.id}>
                    <td>{user.username}</td>
                    <td>
                      <StatusBadge status={user.account_status}>
                        {accountStatus(user.account_status)}
                      </StatusBadge>
                    </td>
                    <td>{user.email ?? '—'}</td>
                    <td>
                      <IconButton
                        icon="open"
                        label={t('viewAccess')}
                        onClick={() => {
                          setSelectedUser(user.id);
                          setScopeId(companyId ?? '');
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AccessPagination
            label={t('users')}
            previous={userCursors.length > 0}
            next={Boolean(users.data?.nextCursor) && !users.isError}
            busy={busy || users.isFetching}
            onPrevious={() => setUserCursors((current) => current.slice(0, -1))}
            onNext={() => {
              const next = users.data?.nextCursor;
              if (next) setUserCursors((current) => [...current, next]);
            }}
          />
        </section>

        {selectedUser && userDetail.isFetching ? (
          <p role="status">{t('calculatingAccess')}</p>
        ) : null}
        {selectedUser && userDetail.isError ? (
          <Notice kind="error">
            {t('accessUserUnavailable')}{' '}
            <Button
              className="secondary"
              disabled={userDetail.isFetching}
              onClick={() => void userDetail.refetch()}
            >
              {t('accessRetry')}
            </Button>
          </Notice>
        ) : null}
        {selectedUser && selectedUserRow ? (
          <section className="card stack">
            <h2>{t('effectiveAccessPreview')}</h2>
            <dl className="identity-summary">
              <div>
                <dt>{t('username')}</dt>
                <dd>{selectedUserRow.username}</dd>
              </div>
              <div>
                <dt>{t('status')}</dt>
                <dd>{accountStatus(selectedUserRow.account_status)}</dd>
              </div>
              <div>
                <dt>{a('email')}</dt>
                <dd>{selectedUserRow.email ?? '—'}</dd>
              </div>
            </dl>
            {assignments.isLoading ? <p role="status">{t('calculatingAccess')}</p> : null}
            {canReadAssignments ? (
              <div className="grid">
                <div>
                  <h3>{t('scheduledActiveRoles')}</h3>
                  <ul className="stack-list">
                    {assignments.data?.roles.map((role, index) => (
                      <li key={`${role.role_id ?? index}`}>
                        <span>
                          {role.name ?? role.code} —{' '}
                          {role.active_now ? t('active') : t('scheduledInactive')}
                          {role.effective_from ? (
                            <small className="muted">
                              {' '}
                              {formatDateTime(role.effective_from, 'short')}
                              {role.effective_to
                                ? ` – ${formatDateTime(role.effective_to, 'short')}`
                                : ''}
                            </small>
                          ) : null}
                        </span>
                        {canRevokeRole && role.active_now && role.role_id ? (
                          <Button
                            className="danger"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void command(`/api/v1/users/${selectedUser}/roles/${role.role_id}`, {
                                method: 'DELETE',
                                invalidations: ['access-preview', 'access-audit'],
                                reauthenticateCurrentUser:
                                  requiresCurrentUserReauthentication(selectedUser),
                              })
                            }
                          >
                            {a('revokeRole')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3>{t('directInheritedScopes')}</h3>
                  <ul className="stack-list">
                    {assignments.data?.scopes.map((scope, index) => (
                      <li key={scope.scope_key ?? `${scope.source}-${index}`}>
                        <span>
                          <strong>{scope.effect}</strong> {scope.scope_type}{' '}
                          <ShortId value={scope.scope_id ?? ''} /> ({scope.source})
                        </span>
                        {canRevokeScope && scope.source === 'USER' && scope.scope_key ? (
                          <Button
                            className="danger"
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void command(
                                `/api/v1/users/${selectedUser}/scopes/${scope.scope_key}`,
                                {
                                  method: 'DELETE',
                                  invalidations: ['access-preview', 'access-audit'],
                                  reauthenticateCurrentUser:
                                    requiresCurrentUserReauthentication(selectedUser),
                                },
                              )
                            }
                          >
                            {a('revokeScope')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}

            {canAssignRole && canReadRoles && (roleRows.length > 0 || roleToAssign) ? (
              <fieldset className="stack">
                <legend>
                  <strong>{a('scheduleRole')}</strong>
                </legend>
                <div className="grid">
                  <div className="field">
                    <label htmlFor="assignment-role">{a('role')}</label>
                    <select
                      id="assignment-role"
                      value={roleToAssign}
                      onChange={(event) => setRoleToAssign(event.target.value)}
                    >
                      <option value="">{a('chooseRole')}</option>
                      {roleToAssign && !roleRows.some((role) => role.id === roleToAssign) ? (
                        <option value={roleToAssign}>{roleToAssign}</option>
                      ) : null}
                      {roleRows
                        .filter((role) => role.active)
                        .map((role) => (
                          <option value={role.id} key={role.id}>
                            {role.code} — {role.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <Field
                    id="effective-from"
                    label={a('effectiveFrom')}
                    type="datetime-local"
                    value={effectiveFrom}
                    onChange={(event) => setEffectiveFrom(event.target.value)}
                  />
                  <Field
                    id="effective-to"
                    label={a('effectiveTo')}
                    type="datetime-local"
                    value={effectiveTo}
                    onChange={(event) => setEffectiveTo(event.target.value)}
                  />
                </div>
                <Notice>{a('accessWarning')}</Notice>
                <Button
                  type="button"
                  disabled={
                    busy || roles.isFetching || roles.isError || !roleToAssign || !effectiveFrom
                  }
                  onClick={() =>
                    void command(`/api/v1/users/${selectedUser}/roles`, {
                      body: {
                        role_id: roleToAssign,
                        effective_from: new Date(effectiveFrom).toISOString(),
                        effective_to: effectiveTo ? new Date(effectiveTo).toISOString() : null,
                      },
                      invalidations: ['access-preview', 'access-audit'],
                      reauthenticateCurrentUser: requiresCurrentUserReauthentication(selectedUser),
                    })
                  }
                >
                  {a('assignRole')}
                </Button>
              </fieldset>
            ) : null}

            {canAssignScope ? (
              <fieldset className="stack">
                <legend>
                  <strong>{a('assignExplicitScope')}</strong>
                </legend>
                <div className="three-grid">
                  <div className="field">
                    <label htmlFor="scope-type">{a('scopeType')}</label>
                    <select
                      id="scope-type"
                      value={scopeType}
                      onChange={(event) => setScopeType(event.target.value as typeof scopeType)}
                    >
                      <option value="COMPANY">COMPANY</option>
                      <option value="BRANCH">BRANCH</option>
                      <option value="WAREHOUSE">WAREHOUSE</option>
                      <option value="COUNTER">COUNTER</option>
                    </select>
                  </div>
                  <Field
                    id="scope-id"
                    label={a('scopeId')}
                    value={scopeId}
                    onChange={(event) => setScopeId(event.target.value)}
                  />
                  <div className="field">
                    <label htmlFor="scope-effect">{a('effect')}</label>
                    <select
                      id="scope-effect"
                      value={scopeEffect}
                      onChange={(event) => setScopeEffect(event.target.value as PermissionEffect)}
                    >
                      <option value="ALLOW">ALLOW</option>
                      <option value="DENY">DENY</option>
                    </select>
                  </div>
                </div>
                <Button
                  type="button"
                  disabled={busy || !scopeId}
                  onClick={() =>
                    void command(`/api/v1/users/${selectedUser}/scopes`, {
                      body: { scope_type: scopeType, scope_id: scopeId, effect: scopeEffect },
                      invalidations: ['access-preview', 'access-audit'],
                      reauthenticateCurrentUser: requiresCurrentUserReauthentication(selectedUser),
                    })
                  }
                >
                  {a('assignScope')}
                </Button>
              </fieldset>
            ) : null}

            {canSetTemporaryPassword && selectedUserRow.active ? (
              <fieldset className="stack" aria-label={a('recoveryEmail')}>
                <legend>{a('recoveryEmail')}</legend>
                <p className="tip-text">{a('recoveryEmailHelp')}</p>
                <Field
                  id="recovery-email"
                  label={a('email')}
                  type="email"
                  autoComplete="off"
                  value={
                    emailDraft?.user === selectedUser
                      ? emailDraft.value
                      : (selectedUserRow.email ?? '')
                  }
                  onChange={(event) =>
                    setEmailDraft({ user: selectedUser, value: event.target.value })
                  }
                />
                <Button
                  type="button"
                  className="secondary"
                  disabled={
                    busy ||
                    userDetail.isFetching ||
                    emailDraft?.user !== selectedUser ||
                    emailDraft.value.trim() === (selectedUserRow.email ?? '')
                  }
                  onClick={() =>
                    void command(`/api/v1/users/${selectedUser}`, {
                      method: 'PATCH',
                      body: {
                        email: emailDraft?.value.trim() || null,
                        expected_version: selectedUserRow.version_no,
                      },
                      expectedVersion: selectedUserRow.version_no,
                      invalidations: ['users', 'access-audit'],
                      reauthenticateCurrentUser: requiresCurrentUserReauthentication(selectedUser),
                    }).then((saved) => {
                      if (saved) setEmailDraft(null);
                    })
                  }
                >
                  {a('recoveryEmailSave')}
                </Button>
              </fieldset>
            ) : null}

            {canSetTemporaryPassword && selectedUserRow.active ? (
              <fieldset className="stack" aria-label={a('temporaryPassword')}>
                <legend>{a('temporaryPassword')}</legend>
                {selectedUserRow.password_change_required ? (
                  <Notice>{a('temporaryPasswordPending')}</Notice>
                ) : null}
                {selectedUser === profile?.user.id ? (
                  <p className="muted">{a('temporaryPasswordSelf')}</p>
                ) : (
                  <>
                    <p className="tip-text">{a('temporaryPasswordHelp')}</p>
                    <PasswordField
                      id="temporary-password"
                      label={a('temporaryPassword')}
                      autoComplete="new-password"
                      value={temporaryPassword}
                      onChange={(event) => setTemporaryPassword(event.target.value)}
                    />
                    <Button
                      type="button"
                      disabled={busy || userDetail.isFetching || temporaryPassword.length < 12}
                      onClick={() =>
                        void command(`/api/v1/users/${selectedUser}/temporary-password`, {
                          body: {
                            temporary_password: temporaryPassword,
                            expected_version: selectedUserRow.version_no,
                          },
                          expectedVersion: selectedUserRow.version_no,
                          invalidations: ['users', 'access-audit'],
                        }).then((saved) => {
                          if (saved) setTemporaryPassword('');
                        })
                      }
                    >
                      {a('temporaryPasswordSet')}
                    </Button>
                  </>
                )}
              </fieldset>
            ) : null}

            {canDeactivateUser && selectedUserRow.active ? (
              <div className="danger-zone stack">
                <h3>{a('deactivate')}</h3>
                <Notice kind="error">{a('deactivateWarning')}</Notice>
                <Button
                  className="danger"
                  type="button"
                  disabled={busy || userDetail.isFetching || selectedUser === profile?.user.id}
                  onClick={() =>
                    void command(`/api/v1/users/${selectedUser}/deactivate`, {
                      body: { expected_version: selectedUserRow.version_no },
                      expectedVersion: selectedUserRow.version_no,
                      invalidations: ['users', 'access-preview', 'access-audit'],
                    })
                  }
                >
                  {a('deactivateSelected')}
                </Button>
              </div>
            ) : null}

            {canReadAudit ? (
              <div className="stack">
                <h3>{a('auditHistory')}</h3>
                {audit.isLoading ? (
                  <p role="status" className="loading-text">
                    {t('loadingAudit')}
                  </p>
                ) : null}
                {audit.isError ? <Notice kind="error">{t('auditUnavailable')}</Notice> : null}
                {audit.data?.length === 0 ? <Notice>{t('auditEmpty')}</Notice> : null}
                {audit.data?.length ? (
                  <div
                    className="table-wrap"
                    role="region"
                    aria-label={a('auditTable')}
                    tabIndex={0}
                  >
                    <table>
                      <thead>
                        <tr>
                          <th>{t('time')}</th>
                          <th>{t('action')}</th>
                          <th>{t('actor')}</th>
                          <th>{a('requestId')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {audit.data.map((entry) => (
                          <tr key={entry.id}>
                            <td>{formatDateTime(entry.occurred_at, 'short')}</td>
                            <td className="mono">{entry.action}</td>
                            <td>
                              {entry.actor_user_id
                                ? (userRows.find((user) => user.id === entry.actor_user_id)
                                    ?.username ?? <ShortId value={entry.actor_user_id} />)
                                : entry.actor_type}
                            </td>
                            <td>{entry.request_id ? <ShortId value={entry.request_id} /> : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}

        {canReadPermissions ? (
          <Fold title={`${t('permissionCatalog')} (${permissionRows?.length ?? 0})`}>
            <div
              className="table-wrap"
              role="region"
              aria-label={a('permissionTable')}
              tabIndex={0}
            >
              <table>
                <thead>
                  <tr>
                    <th>{t('module')}</th>
                    <th>{t('code')}</th>
                    <th>{t('classification')}</th>
                  </tr>
                </thead>
                <tbody>
                  {permissionRows?.map((permission) => (
                    <tr key={permission.id}>
                      <td>{permission.module}</td>
                      <td className="mono">{permission.code}</td>
                      <td>{permission.sensitive ? t('sensitive') : t('standard')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Fold>
        ) : null}

        {canReadRoles ? (
          <section className="card stack">
            <h2>{t('roles')}</h2>
            {roles.isFetching ? (
              <p role="status" className="loading-text">
                {t('accessLoadingRoles')}
              </p>
            ) : null}
            {roles.isError ? (
              <Notice kind="error">
                {t('accessRolesUnavailable')}{' '}
                <Button
                  className="secondary"
                  disabled={roles.isFetching}
                  aria-label={`${t('accessRetry')} ${t('roles')}`}
                  onClick={() => void roles.refetch()}
                >
                  {t('accessRetry')}
                </Button>
              </Notice>
            ) : null}
            {!roles.isPending && !roles.isError && roleRows.length === 0 ? (
              <Notice>{t('accessEmpty')}</Notice>
            ) : null}
            <div className="field">
              <label htmlFor="permission-role">{a('permissionTree')}</label>
              <select
                id="permission-role"
                value={selectedRole}
                onChange={(event) => setSelectedRole(event.target.value)}
              >
                <option value="">{a('chooseRole')}</option>
                {selectedRole && !roleRows.some((role) => role.id === selectedRole) ? (
                  <option value={selectedRole}>
                    {currentRole ? `${currentRole.code} - ${currentRole.name}` : selectedRole}
                  </option>
                ) : null}
                {roleRows.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.code} — {role.name}
                  </option>
                ))}
              </select>
            </div>
            <AccessPagination
              label={t('roles')}
              previous={roleCursors.length > 0}
              next={Boolean(roles.data?.nextCursor) && !roles.isError}
              busy={busy || roles.isFetching}
              onPrevious={() => setRoleCursors((current) => current.slice(0, -1))}
              onNext={() => {
                const next = roles.data?.nextCursor;
                if (next) setRoleCursors((current) => [...current, next]);
              }}
            />
            {selectedRole && roleDetail.isFetching ? (
              <p role="status" className="loading-text">
                {t('accessLoadingRoles')}
              </p>
            ) : null}
            {selectedRole && roleDetail.isError ? (
              <Notice kind="error">
                {t('accessRoleUnavailable')}{' '}
                <Button
                  className="secondary"
                  disabled={roleDetail.isFetching}
                  onClick={() => void roleDetail.refetch()}
                >
                  {t('accessRetry')}
                </Button>
              </Notice>
            ) : null}
            {currentRole?.system_role && currentRole.code === 'SYSTEM_ADMIN' ? (
              <Notice>{a('systemAdminWarning')}</Notice>
            ) : null}
            {currentRole &&
            permissionRows &&
            canManagePermissions &&
            !(currentRole.system_role && currentRole.code === 'SYSTEM_ADMIN') ? (
              <RolePermissionEditor
                key={`${currentRole.id}:${currentRole.version_no}`}
                role={currentRole}
                catalog={permissionRows}
                busy={busy || roleDetail.isFetching}
                onSave={(permissionAssignments) =>
                  void command(`/api/v1/roles/${currentRole.id}/permissions`, {
                    method: 'PUT',
                    body: {
                      permissions: permissionAssignments,
                      expected_version: currentRole.version_no,
                    },
                    expectedVersion: currentRole.version_no,
                    invalidations: ['roles', 'role-detail', 'access-preview', 'access-audit'],
                    reauthenticateCurrentUser: requiresCurrentUserReauthentication(
                      undefined,
                      currentRole.id,
                    ),
                  })
                }
              />
            ) : null}
          </section>
        ) : null}
      </PageShell>
    </>
  );
}

function accessError(error: unknown, a: ReturnType<typeof useAccessText>, fallback: string) {
  if (!(error instanceof ApiError)) return fallback;
  let message = fallback;
  if (error.status === 403) message = a('forbidden');
  else if (
    error.status === 401 ||
    ['AUTH_SESSION_CHANGED', 'AUTH_CSRF_FAILED'].includes(error.code)
  )
    message = a('sessionExpired');
  else if (error.status === 409) message = a('conflict');
  else if (error.status === 422) message = a('validation');
  else if (error.status === 404) message = a('unavailable');
  return withErrorTrace(message, error);
}

function AccessPagination({
  label,
  previous,
  next,
  busy,
  onPrevious,
  onNext,
}: {
  label: string;
  previous: boolean;
  next: boolean;
  busy: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const { t } = useLocale();
  return (
    <div className="page-actions">
      <IconButton
        icon="back"
        label={`${t('accessPrevious')} ${label}`}
        disabled={busy || !previous}
        onClick={onPrevious}
      />
      <IconButton
        icon="next"
        label={`${t('accessNext')} ${label}`}
        disabled={busy || !next}
        onClick={onNext}
      />
    </div>
  );
}
