CREATE TABLE audit_logs (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid,
  actor_type varchar(16) NOT NULL,
  action varchar(64) NOT NULL,
  entity_type varchar(64) NOT NULL,
  entity_id uuid NOT NULL,
  branch_id uuid,
  reason_code_id uuid,
  before_json jsonb,
  after_json jsonb,
  request_id varchar(96),
  ip_hash varchar(128),
  prev_hash char(64),
  entry_hash char(64) NOT NULL,
  CONSTRAINT audit_logs_actor_fk FOREIGN KEY (company_id, actor_user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT audit_logs_branch_fk FOREIGN KEY (company_id, branch_id)
    REFERENCES branches(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT audit_logs_reason_fk FOREIGN KEY (company_id, reason_code_id)
    REFERENCES reason_codes(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, occurred_at);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_user_id, occurred_at);
CREATE INDEX audit_logs_branch_idx ON audit_logs (branch_id, occurred_at);
CREATE INDEX audit_logs_company_time_idx ON audit_logs (company_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION block_audit_log_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs are append-only';
END;
$$;

CREATE TRIGGER audit_logs_no_update_delete
BEFORE UPDATE OR DELETE ON audit_logs
FOR EACH ROW EXECUTE FUNCTION block_audit_log_mutation();

CREATE TABLE idempotency_keys (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  scope varchar(64) NOT NULL,
  key_value varchar(128) NOT NULL,
  request_hash char(64) NOT NULL,
  resource_type varchar(64),
  resource_id uuid,
  response_code integer,
  response_json jsonb,
  expires_at timestamptz NOT NULL,
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CONSTRAINT idempotency_keys_created_by_fk FOREIGN KEY (company_id, created_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT idempotency_keys_updated_by_fk FOREIGN KEY (company_id, updated_by)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT idempotency_keys_scope_key_uq UNIQUE (company_id, scope, key_value)
);

CREATE INDEX idempotency_keys_expiry_idx ON idempotency_keys (expires_at);
CREATE INDEX idempotency_keys_resource_idx ON idempotency_keys (resource_type, resource_id);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  aggregate_type varchar(64) NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type varchar(96) NOT NULL,
  payload_json jsonb NOT NULL,
  event_version integer NOT NULL DEFAULT 1 CHECK (event_version > 0),
  published_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz,
  last_error text
);

CREATE INDEX outbox_events_pending_idx ON outbox_events (published_at, next_attempt_at);
CREATE INDEX outbox_events_aggregate_idx ON outbox_events (aggregate_type, aggregate_id);

