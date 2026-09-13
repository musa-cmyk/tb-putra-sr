import type { ColumnType, Generated } from 'kysely';

export type Timestamp = ColumnType<Date, Date | string, Date | string>;
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface CompaniesTable {
  id: string;
  code: string;
  name: string;
  tax_number: string | null;
  timezone: string;
  currency_code: string;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface UsersTable {
  id: string;
  company_id: string;
  employee_id: string | null;
  username: string;
  email: string | null;
  password_hash: string | null;
  account_status: string;
  last_login_at: Timestamp | null;
  mfa_enabled: Generated<boolean>;
  active: Generated<boolean>;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
  deleted_at: Timestamp | null;
}

export interface UserSessionsTable {
  id: string;
  company_id: string;
  user_id: string;
  status: string;
  client_type: string;
  client_name: string | null;
  auth_time: Timestamp;
  last_seen_at: Timestamp;
  idle_expires_at: Timestamp;
  absolute_expires_at: Timestamp;
  mfa_level: string;
  mfa_verified_at: Timestamp | null;
  security_epoch: Generated<number>;
  selected_branch_id: string | null;
  selected_warehouse_id: string | null;
  selected_counter_id: string | null;
  csrf_token_hash: string;
  user_agent_hash: string | null;
  ip_hash: string | null;
  revoked_at: Timestamp | null;
  revoked_by: string | null;
  revocation_reason: string | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface RefreshTokenFamiliesTable {
  id: string;
  company_id: string;
  user_session_id: string;
  status: string;
  latest_sequence_no: Generated<string>;
  absolute_expires_at: Timestamp;
  revoked_at: Timestamp | null;
  revoked_by: string | null;
  revocation_reason: string | null;
  compromised_at: Timestamp | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface RefreshTokensTable {
  id: string;
  company_id: string;
  refresh_token_family_id: string;
  sequence_no: string;
  parent_refresh_token_id: string | null;
  replaced_by_refresh_token_id: string | null;
  token_hash: string;
  token_hash_key_id: string;
  issued_at: Timestamp;
  expires_at: Timestamp;
  consumed_at: Timestamp | null;
  revoked_at: Timestamp | null;
  revocation_reason: string | null;
  rotation_idempotency_key: string | null;
  rotation_request_hash: string | null;
  retry_token_ciphertext: Buffer | null;
  retry_encryption_key_id: string | null;
  retry_recoverable_until: Timestamp | null;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}

export interface IdempotencyKeysTable {
  id: string;
  company_id: string;
  scope: string;
  key_value: string;
  request_hash: string;
  resource_type: string | null;
  resource_id: string | null;
  response_code: number | null;
  response_json: JsonValue | null;
  expires_at: Timestamp;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}

export interface DatabaseSchema {
  companies: CompaniesTable;
  users: UsersTable;
  user_sessions: UserSessionsTable;
  refresh_token_families: RefreshTokenFamiliesTable;
  refresh_tokens: RefreshTokensTable;
  idempotency_keys: IdempotencyKeysTable;
}
