CREATE TABLE user_sessions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'ACTIVE',
  client_type varchar(24) NOT NULL,
  client_name varchar(96),
  auth_time timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  mfa_level varchar(16) NOT NULL DEFAULT 'NONE',
  mfa_verified_at timestamptz,
  security_epoch integer NOT NULL DEFAULT 1 CHECK (security_epoch > 0),
  selected_branch_id uuid,
  selected_warehouse_id uuid,
  selected_counter_id uuid,
  csrf_token_hash char(64) NOT NULL,
  user_agent_hash varchar(128),
  ip_hash varchar(128),
  revoked_at timestamptz,
  revoked_by uuid,
  revocation_reason varchar(64),
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT user_sessions_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_branch_fk FOREIGN KEY (company_id, selected_branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_warehouse_fk FOREIGN KEY (company_id, selected_branch_id, selected_warehouse_id)
    REFERENCES warehouses(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_counter_fk FOREIGN KEY (company_id, selected_branch_id, selected_counter_id)
    REFERENCES counters(company_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_revoked_by_fk FOREIGN KEY (company_id, revoked_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT user_sessions_status_ck CHECK (status IN ('ACTIVE', 'REVOKED', 'COMPROMISED')),
  CONSTRAINT user_sessions_client_type_ck CHECK (client_type IN ('OPERATIONS_WEB', 'POS_WEB', 'DRIVER_WEB')),
  CONSTRAINT user_sessions_mfa_level_ck CHECK (mfa_level IN ('NONE', 'TOTP', 'RECOVERY')),
  CONSTRAINT user_sessions_expiry_ck CHECK (idle_expires_at <= absolute_expires_at),
  CONSTRAINT user_sessions_status_fields_ck CHECK (
    (status = 'ACTIVE' AND revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL)
    OR (status IN ('REVOKED', 'COMPROMISED') AND revoked_at IS NOT NULL AND revocation_reason IS NOT NULL)
  ),
  CONSTRAINT user_sessions_mfa_verified_ck CHECK (mfa_level = 'NONE' OR mfa_verified_at IS NOT NULL),
  CONSTRAINT user_sessions_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX user_sessions_user_status_expiry_idx
  ON user_sessions (company_id, user_id, status, absolute_expires_at);
CREATE INDEX user_sessions_idle_expiry_idx ON user_sessions (idle_expires_at) WHERE status = 'ACTIVE';
CREATE INDEX user_sessions_absolute_expiry_idx ON user_sessions (absolute_expires_at) WHERE status = 'ACTIVE';
CREATE INDEX user_sessions_branch_idx ON user_sessions (selected_branch_id, status) WHERE selected_branch_id IS NOT NULL;

CREATE TABLE refresh_token_families (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_session_id uuid NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'ACTIVE',
  latest_sequence_no bigint NOT NULL DEFAULT 0 CHECK (latest_sequence_no >= 0),
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_by uuid,
  revocation_reason varchar(64),
  compromised_at timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT refresh_families_session_fk FOREIGN KEY (company_id, user_session_id)
    REFERENCES user_sessions(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_families_revoked_by_fk FOREIGN KEY (company_id, revoked_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_families_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_families_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_families_session_uq UNIQUE (user_session_id),
  CONSTRAINT refresh_families_status_ck CHECK (status IN ('ACTIVE', 'REVOKED', 'COMPROMISED')),
  CONSTRAINT refresh_families_status_fields_ck CHECK (
    (status = 'ACTIVE' AND revoked_at IS NULL AND revoked_by IS NULL AND revocation_reason IS NULL AND compromised_at IS NULL)
    OR (status = 'REVOKED' AND revoked_at IS NOT NULL AND revocation_reason IS NOT NULL AND compromised_at IS NULL)
    OR (status = 'COMPROMISED' AND revoked_at IS NOT NULL AND compromised_at IS NOT NULL AND revocation_reason = 'REFRESH_TOKEN_REUSE')
  ),
  CONSTRAINT refresh_families_company_id_id_uq UNIQUE (company_id, id)
);

CREATE INDEX refresh_families_status_expiry_idx
  ON refresh_token_families (company_id, status, absolute_expires_at);
CREATE INDEX refresh_families_expiry_idx
  ON refresh_token_families (absolute_expires_at) WHERE status = 'ACTIVE';

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  refresh_token_family_id uuid NOT NULL,
  sequence_no bigint NOT NULL CHECK (sequence_no >= 1),
  parent_refresh_token_id uuid,
  replaced_by_refresh_token_id uuid,
  token_hash char(64) NOT NULL,
  token_hash_key_id varchar(96) NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  revocation_reason varchar(64),
  rotation_idempotency_key varchar(128),
  rotation_request_hash char(64),
  retry_token_ciphertext bytea,
  retry_encryption_key_id varchar(96),
  retry_recoverable_until timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refresh_tokens_family_fk FOREIGN KEY (company_id, refresh_token_family_id)
    REFERENCES refresh_token_families(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_tokens_family_sequence_uq UNIQUE (refresh_token_family_id, sequence_no),
  CONSTRAINT refresh_tokens_hash_uq UNIQUE (token_hash_key_id, token_hash),
  CONSTRAINT refresh_tokens_company_family_id_uq UNIQUE (company_id, refresh_token_family_id, id),
  CONSTRAINT refresh_tokens_parent_fk FOREIGN KEY (company_id, refresh_token_family_id, parent_refresh_token_id)
    REFERENCES refresh_tokens(company_id, refresh_token_family_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_tokens_replacement_fk FOREIGN KEY (company_id, refresh_token_family_id, replaced_by_refresh_token_id)
    REFERENCES refresh_tokens(company_id, refresh_token_family_id, id) ON DELETE RESTRICT,
  CONSTRAINT refresh_tokens_root_ck CHECK (
    (sequence_no = 1 AND parent_refresh_token_id IS NULL)
    OR (sequence_no > 1 AND parent_refresh_token_id IS NOT NULL)
  ),
  CONSTRAINT refresh_tokens_retry_fields_ck CHECK (
    (retry_token_ciphertext IS NULL AND retry_encryption_key_id IS NULL AND retry_recoverable_until IS NULL)
    OR (retry_token_ciphertext IS NOT NULL AND retry_encryption_key_id IS NOT NULL AND retry_recoverable_until IS NOT NULL)
  )
);

CREATE UNIQUE INDEX refresh_tokens_parent_uq
  ON refresh_tokens (parent_refresh_token_id) WHERE parent_refresh_token_id IS NOT NULL;
CREATE UNIQUE INDEX refresh_tokens_replacement_uq
  ON refresh_tokens (replaced_by_refresh_token_id) WHERE replaced_by_refresh_token_id IS NOT NULL;
CREATE INDEX refresh_tokens_lineage_idx ON refresh_tokens (refresh_token_family_id, sequence_no DESC);
CREATE INDEX refresh_tokens_state_idx ON refresh_tokens (refresh_token_family_id, consumed_at, revoked_at);
CREATE INDEX refresh_tokens_expiry_idx ON refresh_tokens (expires_at);
CREATE INDEX refresh_tokens_retry_idx
  ON refresh_tokens (retry_recoverable_until) WHERE retry_token_ciphertext IS NOT NULL;

CREATE TABLE user_mfa_factors (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  factor_type varchar(16) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  label varchar(96),
  secret_ciphertext bytea NOT NULL,
  secret_key_id varchar(96) NOT NULL,
  enrolled_at timestamptz NOT NULL,
  verified_at timestamptz,
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid,
  revocation_reason varchar(64),
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT mfa_factors_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT mfa_factors_revoked_by_fk FOREIGN KEY (company_id, revoked_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT mfa_factors_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT mfa_factors_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT mfa_factors_type_ck CHECK (factor_type = 'TOTP'),
  CONSTRAINT mfa_factors_status_ck CHECK (status IN ('PENDING', 'ACTIVE', 'REVOKED')),
  CONSTRAINT mfa_factors_state_fields_ck CHECK (
    (status = 'PENDING' AND verified_at IS NULL AND revoked_at IS NULL)
    OR (status = 'ACTIVE' AND verified_at IS NOT NULL AND revoked_at IS NULL)
    OR (status = 'REVOKED' AND revoked_at IS NOT NULL AND revocation_reason IS NOT NULL)
  ),
  CONSTRAINT mfa_factors_company_id_id_uq UNIQUE (company_id, id)
);

CREATE UNIQUE INDEX mfa_factors_one_current_uq
  ON user_mfa_factors (company_id, user_id, factor_type) WHERE status IN ('PENDING', 'ACTIVE');
CREATE INDEX mfa_factors_user_status_idx ON user_mfa_factors (company_id, user_id, status);

CREATE TABLE auth_challenges (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  user_session_id uuid,
  user_mfa_factor_id uuid,
  purpose varchar(24) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  challenge_token_hash char(64) NOT NULL,
  challenge_hash_key_id varchar(96) NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  consumed_at timestamptz,
  request_id varchar(96),
  ip_hash varchar(128),
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_challenges_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT auth_challenges_session_fk FOREIGN KEY (company_id, user_session_id)
    REFERENCES user_sessions(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT auth_challenges_factor_fk FOREIGN KEY (company_id, user_mfa_factor_id)
    REFERENCES user_mfa_factors(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT auth_challenges_purpose_ck CHECK (purpose IN ('LOGIN_MFA', 'STEP_UP', 'MFA_ENROLLMENT')),
  CONSTRAINT auth_challenges_status_ck CHECK (status IN ('PENDING', 'VERIFIED', 'CONSUMED', 'EXPIRED', 'CANCELLED')),
  CONSTRAINT auth_challenges_attempts_ck CHECK (attempt_count BETWEEN 0 AND max_attempts AND max_attempts > 0),
  CONSTRAINT auth_challenges_expiry_ck CHECK (expires_at > created_at),
  CONSTRAINT auth_challenges_state_fields_ck CHECK (
    (status = 'PENDING' AND verified_at IS NULL AND consumed_at IS NULL)
    OR (status = 'VERIFIED' AND verified_at IS NOT NULL AND consumed_at IS NULL)
    OR (status = 'CONSUMED' AND verified_at IS NOT NULL AND consumed_at IS NOT NULL)
    OR status IN ('EXPIRED', 'CANCELLED')
  )
);

CREATE UNIQUE INDEX auth_challenges_hash_uq
  ON auth_challenges (challenge_hash_key_id, challenge_token_hash);
CREATE INDEX auth_challenges_user_status_idx
  ON auth_challenges (company_id, user_id, status, expires_at);
CREATE INDEX auth_challenges_expiry_status_idx ON auth_challenges (expires_at, status);

CREATE TABLE user_mfa_recovery_codes (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  user_mfa_factor_id uuid NOT NULL,
  code_hash char(64) NOT NULL,
  code_hash_key_id varchar(96) NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT recovery_codes_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT recovery_codes_factor_fk FOREIGN KEY (company_id, user_mfa_factor_id)
    REFERENCES user_mfa_factors(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT recovery_codes_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT recovery_codes_hash_uq UNIQUE (user_mfa_factor_id, code_hash_key_id, code_hash)
);

CREATE INDEX recovery_codes_user_state_idx
  ON user_mfa_recovery_codes (company_id, user_id, consumed_at, revoked_at);

