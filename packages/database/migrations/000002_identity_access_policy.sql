CREATE TABLE users (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid,
  username varchar(96) NOT NULL,
  email varchar(160),
  password_hash text,
  account_status varchar(24) NOT NULL,
  last_login_at timestamptz,
  mfa_enabled boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT users_employee_fk FOREIGN KEY (company_id, employee_id)
    REFERENCES employees(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT users_account_status_ck CHECK (account_status IN ('INVITED', 'ACTIVE', 'LOCKED', 'INACTIVE')),
  CONSTRAINT users_company_id_id_uq UNIQUE (company_id, id)
);

CREATE UNIQUE INDEX users_username_uq ON users (company_id, lower(username));
CREATE UNIQUE INDEX users_email_uq ON users (company_id, lower(email)) WHERE email IS NOT NULL;
CREATE INDEX users_company_status_idx ON users (company_id, account_status);

CREATE TABLE roles (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code varchar(48) NOT NULL,
  name varchar(96) NOT NULL,
  system_role boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT roles_code_uq UNIQUE (company_id, code),
  CONSTRAINT roles_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX roles_company_active_idx ON roles (company_id, active);

CREATE TABLE permissions (
  id uuid PRIMARY KEY,
  code varchar(96) NOT NULL UNIQUE,
  module varchar(48) NOT NULL,
  action varchar(48) NOT NULL,
  description text NOT NULL,
  sensitive boolean NOT NULL DEFAULT false,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT permissions_module_action_uq UNIQUE (module, action)
);

CREATE INDEX permissions_module_idx ON permissions (module);

CREATE TABLE user_roles (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  role_id uuid NOT NULL,
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT user_roles_pk PRIMARY KEY (company_id, user_id, role_id, effective_from),
  CONSTRAINT user_roles_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_roles_role_fk FOREIGN KEY (company_id, role_id)
    REFERENCES roles(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_roles_effective_range_ck CHECK (
    effective_to IS NULL OR effective_to > effective_from
  )
);

CREATE INDEX user_roles_user_effective_idx ON user_roles (user_id, effective_to);

CREATE TABLE role_permissions (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  role_id uuid NOT NULL,
  permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE RESTRICT,
  effect varchar(8) NOT NULL DEFAULT 'ALLOW',
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT role_permissions_pk PRIMARY KEY (company_id, role_id, permission_id),
  CONSTRAINT role_permissions_role_fk FOREIGN KEY (company_id, role_id)
    REFERENCES roles(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT role_permissions_effect_ck CHECK (effect IN ('ALLOW', 'DENY'))
);

CREATE INDEX role_permissions_role_idx ON role_permissions (role_id);

CREATE TABLE user_scopes (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid,
  role_id uuid,
  scope_type varchar(16) NOT NULL,
  scope_id uuid NOT NULL,
  effect varchar(8) NOT NULL DEFAULT 'ALLOW',
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  CONSTRAINT user_scopes_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_scopes_role_fk FOREIGN KEY (company_id, role_id)
    REFERENCES roles(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_scopes_owner_ck CHECK ((user_id IS NULL) <> (role_id IS NULL)),
  CONSTRAINT user_scopes_type_ck CHECK (scope_type IN ('COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER')),
  CONSTRAINT user_scopes_effect_ck CHECK (effect IN ('ALLOW', 'DENY'))
);

CREATE UNIQUE INDEX user_scopes_user_uq
  ON user_scopes (company_id, user_id, scope_type, scope_id, effect) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX user_scopes_role_uq
  ON user_scopes (company_id, role_id, scope_type, scope_id, effect) WHERE role_id IS NOT NULL;
CREATE INDEX user_scopes_user_idx ON user_scopes (user_id);
CREATE INDEX user_scopes_role_idx ON user_scopes (role_id);
CREATE INDEX user_scopes_target_idx ON user_scopes (scope_type, scope_id);

CREATE TABLE reason_codes (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  module varchar(48) NOT NULL,
  code varchar(48) NOT NULL,
  name varchar(120) NOT NULL,
  requires_note boolean NOT NULL DEFAULT false,
  requires_attachment boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT reason_codes_code_uq UNIQUE (company_id, module, code),
  CONSTRAINT reason_codes_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX reason_codes_module_active_idx ON reason_codes (module, active);

CREATE TABLE approval_policies (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  module varchar(48) NOT NULL,
  action_code varchar(64) NOT NULL,
  scope_type varchar(16) NOT NULL,
  scope_id uuid,
  condition_json jsonb NOT NULL,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT approval_policies_scope_type_ck CHECK (scope_type IN ('COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER')),
  CONSTRAINT approval_policies_effective_range_ck CHECK (
    effective_to IS NULL OR effective_to > effective_from
  ),
  CONSTRAINT approval_policies_company_id_id_uq UNIQUE (company_id, id)
);

CREATE UNIQUE INDEX approval_policies_version_uq
  ON approval_policies (
    company_id, module, action_code, scope_type,
    COALESCE(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from
  );
CREATE INDEX approval_policies_lookup_idx
  ON approval_policies (company_id, module, action_code, effective_to);

CREATE TABLE approval_policy_steps (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  approval_policy_id uuid NOT NULL,
  step_no integer NOT NULL CHECK (step_no > 0),
  approver_role_id uuid,
  min_approvals integer NOT NULL DEFAULT 1 CHECK (min_approvals > 0),
  allow_self_approval boolean NOT NULL DEFAULT false,
  sla_minutes integer CHECK (sla_minutes IS NULL OR sla_minutes > 0),
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  deleted_at timestamptz,
  CONSTRAINT approval_policy_steps_policy_fk FOREIGN KEY (company_id, approval_policy_id)
    REFERENCES approval_policies(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_policy_steps_role_fk FOREIGN KEY (company_id, approver_role_id)
    REFERENCES roles(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT approval_policy_steps_order_uq UNIQUE (approval_policy_id, step_no),
  CONSTRAINT approval_policy_steps_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX approval_policy_steps_policy_idx ON approval_policy_steps (approval_policy_id, step_no);

ALTER TABLE companies
  ADD CONSTRAINT companies_created_by_fk FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT,
  ADD CONSTRAINT companies_updated_by_fk FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE company_settings
  ADD CONSTRAINT company_settings_created_by_fk FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT company_settings_updated_by_fk FOREIGN KEY (company_id, updated_by) REFERENCES users(company_id, id) ON DELETE RESTRICT;
ALTER TABLE branches
  ADD CONSTRAINT branches_created_by_fk FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT branches_updated_by_fk FOREIGN KEY (company_id, updated_by) REFERENCES users(company_id, id) ON DELETE RESTRICT;
ALTER TABLE warehouses
  ADD CONSTRAINT warehouses_created_by_fk FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT warehouses_updated_by_fk FOREIGN KEY (company_id, updated_by) REFERENCES users(company_id, id) ON DELETE RESTRICT;
ALTER TABLE counters
  ADD CONSTRAINT counters_created_by_fk FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT counters_updated_by_fk FOREIGN KEY (company_id, updated_by) REFERENCES users(company_id, id) ON DELETE RESTRICT;
ALTER TABLE employees
  ADD CONSTRAINT employees_created_by_fk FOREIGN KEY (company_id, created_by) REFERENCES users(company_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT employees_updated_by_fk FOREIGN KEY (company_id, updated_by) REFERENCES users(company_id, id) ON DELETE RESTRICT;

