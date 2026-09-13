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
      <Notice>{`Saving replaces the complete ${role.code} permission set and revokes affected sessions. Affected users must sign in again.`}</Notice>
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
        Save complete permission set
      </Button>
    </div>
  );
}

export default function AccessAdministrationPage() {
  const { accessToken, profile, logout } = useSession();
  const { t, formatDateTime } = useLocale();
  const companyId = profile?.session.context.company_id;
  const queryClient = useQueryClient();
  const [selectedUser, setSelectedUser] = useState<string | null>(null);
  const [selectedRole, setSelectedRole] = useState('');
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
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const common = { accessToken: accessToken!, companyId: companyId! };
  const hasPermission = (permission: string) => Boolean(profile?.permissions.includes(permission));
  const canReadRoles = hasPermission('admin.role.read');
  const canReadPermissions = hasPermission('admin.permission.read');
  const canReadAssignments =
    hasPermission('admin.user_role.read') && hasPermission('admin.user_scope.read');
  const canReadAudit = hasPermission('audit.read');

  const users = useQuery({
    queryKey: ['users', companyId],
    enabled: Boolean(accessToken && companyId),
    queryFn: async () => (await apiRequest<UserRow[]>('/api/v1/users', common)).data,
  });
  const roles = useQuery({
    queryKey: ['roles', companyId],
    enabled: Boolean(accessToken && companyId && canReadRoles),
    queryFn: async () => (await apiRequest<RoleRow[]>('/api/v1/roles', common)).data,
  });
  const permissions = useQuery({
    queryKey: ['permissions'],
    enabled: Boolean(accessToken && canReadPermissions),
    queryFn: async () => (await apiRequest<PermissionRow[]>('/api/v1/permissions', common)).data,
  });
  const assignments = useQuery({
    queryKey: ['access-preview', selectedUser],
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
    queryKey: ['access-audit', selectedUser],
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
    queryKey: ['role-detail', selectedRole],
    enabled: Boolean(selectedRole && accessToken && companyId && canReadRoles),
    queryFn: async () =>
      (await apiRequest<RoleDetail>(`/api/v1/roles/${selectedRole}`, common)).data,
  });
  const selectedUserRow = users.data?.find((user) => user.id === selectedUser);

  async function command(
    path: string,
    options: {
      method?: 'POST' | 'PUT' | 'DELETE';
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
      setMessage({ kind: 'success', text: t('changeSaved') });
      await Promise.all(
        options.invalidations.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
      return true;
    } catch (error) {
      const apiError =
        error instanceof ApiError ? error : new ApiError('INTERNAL_ERROR', t('changeFailed'));
      setMessage({
        kind: 'error',
        text: `${apiError.message}${apiError.requestId ? ` Request ID: ${apiError.requestId}` : ''}`,
      });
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

  return (
    <Protected permission="admin.user.read">
      <AppHeader />
      <PageShell eyebrow="ADM-01" title={t('accessAdministration')}>
        {message ? <Notice kind={message.kind}>{message.text}</Notice> : null}
        {canCreateUser || canCreateRole ? (
          <section className="grid" style={{ marginTop: '1rem' }} aria-label="Administrative setup">
            {canCreateUser ? (
              <div className="card stack">
                <h2>{t('inviteUser')}</h2>
                <p className="muted">{t('invitedNoDemoPassword')}</p>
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
            ) : null}
            {canCreateRole ? (
              <div className="card stack">
                <h2>{t('createRole')}</h2>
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
            ) : null}
          </section>
        ) : null}

        <section className="card stack" style={{ marginTop: '1rem' }}>
          <h2>{t('users')}</h2>
          {users.isLoading ? <p role="status">{t('loadingUsers')}</p> : null}
          {users.isError ? <Notice kind="error">{t('usersUnavailable')}</Notice> : null}
          <div className="table-wrap" role="region" aria-label="Users table" tabIndex={0}>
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
                        onClick={() => {
                          setSelectedUser(user.id);
                          setScopeId(companyId ?? '');
                        }}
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

        {selectedUser && selectedUserRow ? (
          <section className="card stack" style={{ marginTop: '1rem' }}>
            <h2>{t('effectiveAccessPreview')}</h2>
            <dl className="identity-summary">
              <div>
                <dt>{t('username')}</dt>
                <dd>{selectedUserRow.username}</dd>
              </div>
              <div>
                <dt>{t('status')}</dt>
                <dd>{selectedUserRow.account_status}</dd>
              </div>
              <div>
                <dt>Email</dt>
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
                            Revoke role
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
                          <span className="mono">{scope.scope_id}</span> ({scope.source})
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
                            Revoke scope
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}

            {canAssignRole && roles.data?.length ? (
              <fieldset className="stack">
                <legend>
                  <strong>Schedule role assignment</strong>
                </legend>
                <div className="grid">
                  <div className="field">
                    <label htmlFor="assignment-role">Role</label>
                    <select
                      id="assignment-role"
                      value={roleToAssign}
                      onChange={(event) => setRoleToAssign(event.target.value)}
                    >
                      <option value="">Choose a role</option>
                      {roles.data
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
                    label="Effective from"
                    type="datetime-local"
                    value={effectiveFrom}
                    onChange={(event) => setEffectiveFrom(event.target.value)}
                  />
                  <Field
                    id="effective-to"
                    label="Effective to (optional)"
                    type="datetime-local"
                    value={effectiveTo}
                    onChange={(event) => setEffectiveTo(event.target.value)}
                  />
                </div>
                <Notice>
                  Assigning or revoking access immediately revokes the affected user’s sessions. The
                  user must sign in again.
                </Notice>
                <Button
                  type="button"
                  disabled={busy || !roleToAssign || !effectiveFrom}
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
                  Assign scheduled role
                </Button>
              </fieldset>
            ) : null}

            {canAssignScope ? (
              <fieldset className="stack">
                <legend>
                  <strong>Assign explicit scope</strong>
                </legend>
                <div className="three-grid">
                  <div className="field">
                    <label htmlFor="scope-type">Scope type</label>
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
                    label="Scope ID"
                    value={scopeId}
                    onChange={(event) => setScopeId(event.target.value)}
                  />
                  <div className="field">
                    <label htmlFor="scope-effect">Effect</label>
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
                  Assign scope and revoke affected sessions
                </Button>
              </fieldset>
            ) : null}

            {canDeactivateUser && selectedUserRow.active ? (
              <div className="danger-zone stack">
                <h3>Deactivate user</h3>
                <Notice kind="error">
                  This makes the account unusable and revokes every affected session, refresh token,
                  and CSRF-bound browser state. The last usable SYSTEM_ADMIN is protected by the
                  server.
                </Notice>
                <Button
                  className="danger"
                  type="button"
                  disabled={busy || selectedUser === profile?.user.id}
                  onClick={() =>
                    void command(`/api/v1/users/${selectedUser}/deactivate`, {
                      body: { expected_version: selectedUserRow.version_no },
                      expectedVersion: selectedUserRow.version_no,
                      invalidations: ['users', 'access-preview', 'access-audit'],
                    })
                  }
                >
                  Deactivate selected user
                </Button>
              </div>
            ) : null}

            {canReadAudit ? (
              <div className="stack">
                <h3>Audit history</h3>
                {audit.isLoading ? <p role="status">{t('loadingAudit')}</p> : null}
                {audit.isError ? <Notice kind="error">{t('auditUnavailable')}</Notice> : null}
                {audit.data?.length === 0 ? <Notice>{t('auditEmpty')}</Notice> : null}
                {audit.data?.length ? (
                  <div
                    className="table-wrap"
                    role="region"
                    aria-label="Audit history table"
                    tabIndex={0}
                  >
                    <table>
                      <thead>
                        <tr>
                          <th>{t('time')}</th>
                          <th>{t('action')}</th>
                          <th>{t('actor')}</th>
                          <th>Request ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        {audit.data.map((entry) => (
                          <tr key={entry.id}>
                            <td>{formatDateTime(entry.occurred_at, 'short')}</td>
                            <td className="mono">{entry.action}</td>
                            <td>{entry.actor_user_id ?? entry.actor_type}</td>
                            <td className="mono">{entry.request_id ?? '—'}</td>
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
          <section className="card stack" style={{ marginTop: '1rem' }}>
            <h2>{t('permissionCatalog')}</h2>
            <p className="muted">
              {permissions.data?.length ?? 0} {t('canonicalPermissions')}
            </p>
            <div
              className="table-wrap"
              role="region"
              aria-label="Permission catalog table"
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
        ) : null}

        {canReadRoles ? (
          <section className="card stack" style={{ marginTop: '1rem' }}>
            <h2>{t('roles')}</h2>
            <div className="field">
              <label htmlFor="permission-role">Role permission tree</label>
              <select
                id="permission-role"
                value={selectedRole}
                onChange={(event) => setSelectedRole(event.target.value)}
              >
                <option value="">Choose a role</option>
                {roles.data?.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.code} — {role.name}
                  </option>
                ))}
              </select>
            </div>
            {roleDetail.data?.system_role && roleDetail.data.code === 'SYSTEM_ADMIN' ? (
              <Notice>
                SYSTEM_ADMIN is the protected owner-equivalent role. Its authority cannot be
                replaced through this generic editor.
              </Notice>
            ) : null}
            {roleDetail.data &&
            permissions.data &&
            canManagePermissions &&
            !(roleDetail.data.system_role && roleDetail.data.code === 'SYSTEM_ADMIN') ? (
              <RolePermissionEditor
                key={`${roleDetail.data.id}:${roleDetail.data.version_no}`}
                role={roleDetail.data}
                catalog={permissions.data}
                busy={busy}
                onSave={(permissionAssignments) =>
                  void command(`/api/v1/roles/${roleDetail.data.id}/permissions`, {
                    method: 'PUT',
                    body: {
                      permissions: permissionAssignments,
                      expected_version: roleDetail.data.version_no,
                    },
                    expectedVersion: roleDetail.data.version_no,
                    invalidations: ['roles', 'role-detail', 'access-preview', 'access-audit'],
                    reauthenticateCurrentUser: requiresCurrentUserReauthentication(
                      undefined,
                      roleDetail.data.id,
                    ),
                  })
                }
              />
            ) : null}
          </section>
        ) : null}
      </PageShell>
    </Protected>
  );
}
