-- CSH-01/03 header foundation, source only. No SQL apply, seed, grant or writer activation.
-- CSH-02 is held pending opening-float/approval and opening-movement contract resolution.
-- LOCK Database: TXN_BRANCH + cash_sessions, canonical five-state catalog.
CREATE TABLE cash_sessions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  status varchar(32) NOT NULL CHECK (status IN ('OPEN','CLOSING','PENDING_APPROVAL','CLOSED','REOPENED')),
  version_no integer NOT NULL DEFAULT 1 CHECK (version_no > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  posted_at timestamptz,
  posted_by uuid,
  cancelled_at timestamptz,
  cancelled_by uuid,
  cancel_reason_code_id uuid,
  counter_id uuid NOT NULL,
  cashier_id uuid NOT NULL,
  opened_at timestamptz NOT NULL,
  opening_amount numeric(19,2) NOT NULL CHECK (opening_amount >= 0),
  expected_amount_cache numeric(19,2) NOT NULL,
  actual_amount_cache numeric(19,2),
  variance_amount_cache numeric(19,2),
  closed_at timestamptz,
  closed_by uuid,
  reopen_count integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  UNIQUE (company_id,id),
  UNIQUE (company_id,branch_id,document_no),
  FOREIGN KEY (company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,branch_id,counter_id) REFERENCES counters(company_id,branch_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,cashier_id) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,cancelled_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,closed_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,cancel_reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT
);
-- BR-11.02: no second unfinished session for the same cashier/counter.
-- Multi-drawer exceptions are NOT implemented/authorized by this foundation.
CREATE UNIQUE INDEX cash_sessions_unfinished_uq
  ON cash_sessions(company_id,cashier_id,counter_id) WHERE status <> 'CLOSED';
CREATE INDEX cash_sessions_counter_status_idx ON cash_sessions(counter_id,status);
CREATE INDEX cash_sessions_cashier_opened_idx ON cash_sessions(cashier_id,opened_at);
CREATE INDEX cash_sessions_cursor_idx ON cash_sessions(company_id,document_no,id);
CREATE FUNCTION guard_cash_session_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Cash session history cannot be deleted' USING ERRCODE='23514';
  END IF;
  IF (NEW.id,NEW.company_id,NEW.branch_id,NEW.counter_id,NEW.cashier_id,NEW.document_no,
      NEW.opened_at,NEW.opening_amount,NEW.created_at,NEW.created_by)
    IS DISTINCT FROM
     (OLD.id,OLD.company_id,OLD.branch_id,OLD.counter_id,OLD.cashier_id,OLD.document_no,
      OLD.opened_at,OLD.opening_amount,OLD.created_at,OLD.created_by) THEN
    RAISE EXCEPTION 'Cash session opening identity is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_sessions_identity_guard BEFORE UPDATE OR DELETE ON cash_sessions
  FOR EACH ROW EXECUTE FUNCTION guard_cash_session_identity();

-- Catalog definition only, never a role/user assignment or a PostgreSQL GRANT.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000005501','cash.session.read','cash.session','read',
  'Read scoped cash session headers; no reconciliation or opening authority',true,NULL,NULL)
ON CONFLICT(code) DO NOTHING;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='cash.session.read'
    AND (module IS DISTINCT FROM 'cash.session' OR action IS DISTINCT FROM 'read' OR sensitive IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'Cash session read catalog definition mismatch' USING ERRCODE='23514';
  END IF;
END $$;
