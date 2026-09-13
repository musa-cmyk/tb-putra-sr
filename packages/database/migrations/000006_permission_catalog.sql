INSERT INTO permissions (id, code, module, action, description, sensitive, created_by, updated_by)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'admin.permission.read', 'admin.permission', 'read', 'Read canonical permission catalog', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000002', 'admin.user.create', 'admin.user', 'create', 'Create or invite a user', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000003', 'admin.user.read', 'admin.user', 'read', 'Read users in effective scope', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000004', 'admin.user.update', 'admin.user', 'update', 'Update a mutable user', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000005', 'admin.user.deactivate', 'admin.user', 'deactivate', 'Deactivate a user and revoke sessions', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000006', 'admin.role.create', 'admin.role', 'create', 'Create a role', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000007', 'admin.role.read', 'admin.role', 'read', 'Read roles', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000008', 'admin.role.update', 'admin.role', 'update', 'Update a role', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000009', 'admin.role.deactivate', 'admin.role', 'deactivate', 'Deactivate a role', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000010', 'admin.user_role.read', 'admin.user_role', 'read', 'Read user role assignments', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000011', 'admin.user_role.assign', 'admin.user_role', 'assign', 'Assign a role to a user', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000012', 'admin.user_role.revoke', 'admin.user_role', 'revoke', 'End a role assignment', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000013', 'admin.user_scope.read', 'admin.user_scope', 'read', 'Read direct and inherited user scopes', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000014', 'admin.user_scope.assign', 'admin.user_scope', 'assign', 'Assign an ALLOW or DENY scope', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000015', 'admin.user_scope.revoke', 'admin.user_scope', 'revoke', 'End a user scope assignment', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000016', 'admin.role_permission.manage', 'admin.role_permission', 'manage', 'Replace a role permission set', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000017', 'admin.user_session.revoke', 'admin.user_session', 'revoke', 'Revoke sessions for a user', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000018', 'admin.approval_policy.create', 'admin.approval_policy', 'create', 'Create an approval policy', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000019', 'admin.approval_policy.read', 'admin.approval_policy', 'read', 'Read approval policies', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000020', 'admin.approval_policy.update', 'admin.approval_policy', 'update', 'Update an approval policy', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000021', 'admin.approval_policy.deactivate', 'admin.approval_policy', 'deactivate', 'Deactivate an approval policy', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000022', 'audit.read', 'audit', 'read', 'Read redacted tamper-evident audit log', true, NULL, NULL),
  ('10000000-0000-4000-8000-000000000023', 'public.hostname.manage', 'public.hostname', 'manage', 'Manage verified public and operations hostnames', true, NULL, NULL)
ON CONFLICT (code) DO UPDATE SET
  module = EXCLUDED.module,
  action = EXCLUDED.action,
  description = EXCLUDED.description,
  sensitive = EXCLUDED.sensitive,
  updated_at = now(),
  version_no = permissions.version_no + 1;

