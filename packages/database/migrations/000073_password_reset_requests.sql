-- PWD-02 (Owner decision 2026-11-18): "forgot password" with an email verification code.
-- Only a keyed HMAC of the code is stored; codes are single-use, short-lived and attempt-limited.
-- Rows are kept as security history (no DELETE path in the application).
CREATE TABLE password_reset_requests (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL,
  code_hash char(64) NOT NULL,
  code_hash_key_id varchar(64) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING',
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  expires_at timestamptz NOT NULL,
  delivered_at timestamptz,
  used_at timestamptz,
  request_id varchar(128) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT password_reset_requests_user_fk FOREIGN KEY (company_id, user_id)
    REFERENCES users(company_id, id) ON DELETE RESTRICT,
  CONSTRAINT password_reset_requests_status_ck
    CHECK (status IN ('PENDING', 'USED', 'EXPIRED', 'SUPERSEDED', 'LOCKED')),
  CONSTRAINT password_reset_requests_attempts_ck
    CHECK (attempt_count >= 0 AND max_attempts > 0 AND attempt_count <= max_attempts),
  CONSTRAINT password_reset_requests_used_ck
    CHECK ((status = 'USED') = (used_at IS NOT NULL)),
  CONSTRAINT password_reset_requests_hash_ck CHECK (code_hash ~ '^[0-9a-f]{64}$')
);

-- At most one live code per user; issuing a new one supersedes the previous one.
CREATE UNIQUE INDEX password_reset_requests_one_pending_uq
  ON password_reset_requests (company_id, user_id) WHERE status = 'PENDING';
CREATE INDEX password_reset_requests_user_idx
  ON password_reset_requests (company_id, user_id, created_at DESC);
