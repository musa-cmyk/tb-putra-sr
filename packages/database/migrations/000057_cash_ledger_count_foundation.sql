-- Source only: immutable LEDGER and EVENT profiles for a future canonical closing command.
-- No SQL apply, grant, endpoint activation or claim of complete source reconciliation.
CREATE TABLE cash_movements (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  posting_id uuid NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no > 0),
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  movement_type varchar(24) NOT NULL CHECK (length(movement_type)>0 AND movement_type<>'OPENING_FLOAT'),
  amount_delta numeric(19,2) NOT NULL CHECK (amount_delta<>0),
  reference_type varchar(48) NOT NULL CHECK (length(reference_type)>0),
  reference_id uuid NOT NULL,
  reason_code_id uuid,
  attachment_id uuid,
  UNIQUE (posting_id,sequence_no),
  FOREIGN KEY (company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,attachment_id) REFERENCES attachments(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX cash_movements_session_time_idx ON cash_movements(cash_session_id,occurred_at);
CREATE INDEX cash_movements_reference_idx ON cash_movements(reference_type,reference_id);
CREATE INDEX cash_movements_cutoff_idx ON cash_movements(company_id,cash_session_id,posting_id,sequence_no,id);

CREATE FUNCTION guard_cash_ledger_insert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_status text;
BEGIN
  -- Every insert, not just an application reader, shares the session's cutoff barrier.
  SELECT status INTO owner_status FROM cash_sessions
    WHERE company_id=NEW.company_id AND id=NEW.cash_session_id FOR UPDATE NOWAIT;
  IF NOT FOUND OR owner_status<>'OPEN' THEN
    RAISE EXCEPTION 'Cash movement requires an open canonical session' USING ERRCODE='23514';
  END IF;
  NEW.created_at := clock_timestamp();
  UPDATE cash_sessions SET version_no=version_no+1,updated_at=clock_timestamp(),updated_by=NEW.created_by
    WHERE company_id=NEW.company_id AND id=NEW.cash_session_id;
  -- Cache is deliberately not asserted reconciled; source posting remains a future guarded writer.
  RETURN NEW;
END $$;
CREATE TRIGGER cash_movements_insert_guard BEFORE INSERT ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION guard_cash_ledger_insert();

CREATE TABLE cash_counts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  cash_session_id uuid NOT NULL,
  count_type varchar(16) NOT NULL CHECK (count_type IN ('OPENING','CLOSING','RECOUNT')),
  counted_amount numeric(19,2) NOT NULL CHECK (counted_amount>=0),
  denomination_json jsonb,
  counted_by uuid NOT NULL,
  -- Internal supporting snapshot; generated from server-selected rows, never a client attestation.
  basis_json jsonb NOT NULL CHECK (jsonb_typeof(basis_json)='object'),
  basis_hash char(64) NOT NULL CHECK (basis_hash ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY (company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,counted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX cash_counts_session_time_idx ON cash_counts(cash_session_id,occurred_at);

CREATE FUNCTION guard_cash_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Cash ledger/count history is immutable; use a canonical compensating command'
    USING ERRCODE='23514';
END $$;
CREATE TRIGGER cash_movements_immutable BEFORE UPDATE OR DELETE ON cash_movements
  FOR EACH ROW EXECUTE FUNCTION guard_cash_append_only();
CREATE TRIGGER cash_counts_immutable BEFORE UPDATE OR DELETE ON cash_counts
  FOR EACH ROW EXECUTE FUNCTION guard_cash_append_only();
CREATE TRIGGER cash_movements_no_truncate BEFORE TRUNCATE ON cash_movements
  FOR EACH STATEMENT EXECUTE FUNCTION guard_cash_append_only();
CREATE TRIGGER cash_counts_no_truncate BEFORE TRUNCATE ON cash_counts
  FOR EACH STATEMENT EXECUTE FUNCTION guard_cash_append_only();

-- Permission definition only. No role/user assignment or PostgreSQL GRANT.
INSERT INTO permissions(id,code,module,action,description,sensitive,created_by,updated_by)
VALUES ('e1000000-0000-4000-8000-000000005701','cash.count.create','cash.count','create',
  'Record controlled cash physical count snapshots',true,NULL,NULL)
ON CONFLICT(code) DO NOTHING;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM permissions WHERE code='cash.count.create'
    AND (module IS DISTINCT FROM 'cash.count' OR action IS DISTINCT FROM 'create' OR sensitive IS DISTINCT FROM true)) THEN
    RAISE EXCEPTION 'Cash count permission catalog mismatch' USING ERRCODE='23514';
  END IF;
END $$;
