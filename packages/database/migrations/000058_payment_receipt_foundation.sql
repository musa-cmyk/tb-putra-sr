-- PAY-01..05 supporting schema only. No apply, seed, permission assignment or posting activation.
-- Locked MASTER / TXN_BRANCH / LINE profiles; supporting masters are needed for tenant FKs.
CREATE TABLE payment_methods (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code varchar(32) NOT NULL,
  name varchar(96) NOT NULL,
  method_type varchar(24) NOT NULL CHECK(method_type IN ('CASH','BANK_TRANSFER','QRIS','CARD','GIRO','DEPOSIT','RECEIVABLE','POINTS','OTHER')),
  requires_reference boolean NOT NULL DEFAULT false,
  creates_receivable boolean NOT NULL DEFAULT false,
  creates_deposit boolean NOT NULL DEFAULT false,
  settlement_account_code varchar(64),
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  deleted_at timestamptz,
  UNIQUE(company_id,id), UNIQUE(company_id,code),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX payment_methods_type_active_idx ON payment_methods(method_type,active);
CREATE TABLE banks (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code varchar(32) NOT NULL, name varchar(120) NOT NULL,
  account_no_masked varchar(64) NOT NULL, account_name varchar(160) NOT NULL,
  branch_id uuid,
  active boolean NOT NULL DEFAULT true,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  deleted_at timestamptz,
  UNIQUE(company_id,id), UNIQUE(company_id,code),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX banks_branch_active_idx ON banks(branch_id,active);

CREATE TABLE payment_receipts (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  document_no varchar(64) NOT NULL,
  status varchar(32) NOT NULL CHECK(status IN ('DRAFT','PENDING_VERIFICATION','VERIFIED','POSTED','FAILED','REVERSED')),
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  posted_at timestamptz, posted_by uuid,
  cancelled_at timestamptz, cancelled_by uuid, cancel_reason_code_id uuid,
  customer_id uuid,
  received_at timestamptz NOT NULL,
  total_amount numeric(19,2) NOT NULL CHECK(total_amount>0),
  unallocated_amount_cache numeric(19,2) NOT NULL CHECK(unallocated_amount_cache>=0 AND unallocated_amount_cache<=total_amount),
  cash_session_id uuid,
  verified_at timestamptz, verified_by uuid,
  external_reference varchar(160), idempotency_key varchar(96),
  UNIQUE(company_id,id), UNIQUE(company_id,branch_id,document_no),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,updated_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cancelled_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cancel_reason_code_id) REFERENCES reason_codes(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,verified_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX payment_receipts_idempotency_uq ON payment_receipts(company_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX payment_receipts_customer_time_idx ON payment_receipts(customer_id,received_at);
CREATE INDEX payment_receipts_status_idx ON payment_receipts(status);
CREATE INDEX payment_receipts_external_idx ON payment_receipts(external_reference);
CREATE INDEX payment_receipts_cash_session_idx ON payment_receipts(company_id,cash_session_id,id);
CREATE TABLE payment_lines (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  line_no integer NOT NULL CHECK(line_no>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  payment_receipt_id uuid NOT NULL, payment_method_id uuid NOT NULL, bank_id uuid,
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  reference_no varchar(160), attachment_id uuid,
  -- The locked dictionary supplies varchar(16), not a final settlement-status enum/default.
  -- No application writer interprets this value or invents a state here.
  settlement_status varchar(16) NOT NULL CHECK(length(btrim(settlement_status))>0),
  UNIQUE(company_id,id), UNIQUE(payment_receipt_id,line_no),
  FOREIGN KEY(company_id,payment_receipt_id) REFERENCES payment_receipts(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,bank_id) REFERENCES banks(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,attachment_id) REFERENCES attachments(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX payment_lines_receipt_idx ON payment_lines(payment_receipt_id);
CREATE INDEX payment_lines_method_settlement_idx ON payment_lines(payment_method_id,settlement_status);

CREATE FUNCTION lock_payment_cash_session(target_company uuid,target_session uuid,target_branch uuid,must_be_open boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$
DECLARE cash record;
BEGIN
  IF target_session IS NULL THEN RETURN; END IF;
  SELECT branch_id,status INTO cash FROM cash_sessions
    WHERE company_id=target_company AND id=target_session FOR UPDATE NOWAIT;
  IF NOT FOUND OR cash.branch_id<>target_branch OR (must_be_open AND cash.status<>'OPEN') THEN
    RAISE EXCEPTION 'Payment changes require the owning open cash session' USING ERRCODE='23514';
  END IF;
END $$;
CREATE FUNCTION guard_payment_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Receipt history cannot be deleted' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF (NEW.id,NEW.company_id,NEW.branch_id,NEW.document_no,NEW.created_at,NEW.created_by)
      IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.branch_id,OLD.document_no,OLD.created_at,OLD.created_by) THEN
      RAISE EXCEPTION 'Receipt identity is immutable' USING ERRCODE='23514';
    END IF;
    IF OLD.cash_session_id IS NOT NULL AND NEW.cash_session_id IS DISTINCT FROM OLD.cash_session_id THEN
      RAISE EXCEPTION 'Receipt cannot be detached or moved to another drawer' USING ERRCODE='23514';
    END IF;
    IF OLD.status IN ('POSTED','REVERSED') AND
      ((NEW.customer_id,NEW.received_at,NEW.total_amount,NEW.cash_session_id,
        NEW.verified_at,NEW.verified_by,NEW.external_reference,NEW.idempotency_key,NEW.posted_at,NEW.posted_by)
       IS DISTINCT FROM
       (OLD.customer_id,OLD.received_at,OLD.total_amount,OLD.cash_session_id,
        OLD.verified_at,OLD.verified_by,OLD.external_reference,OLD.idempotency_key,OLD.posted_at,OLD.posted_by)
       OR NEW.status NOT IN ('POSTED','REVERSED') OR (OLD.status='REVERSED' AND NEW.status<>'REVERSED')) THEN
      RAISE EXCEPTION 'Posted payment values are immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='UPDATE' AND OLD.status IN ('POSTED','REVERSED') THEN
    -- PAY-10 may legitimately derive the unallocated cache after the drawer has closed.
    -- Keep the session barrier without treating allocation as a new physical cash receipt.
    -- This is not permission to reverse/post: the future command must enforce atomic source effects.
    PERFORM lock_payment_cash_session(NEW.company_id,NEW.cash_session_id,NEW.branch_id,false);
  ELSE
    PERFORM lock_payment_cash_session(NEW.company_id,NEW.cash_session_id,NEW.branch_id,true);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_receipts_guard BEFORE INSERT OR UPDATE OR DELETE ON payment_receipts
  FOR EACH ROW EXECUTE FUNCTION guard_payment_receipt();

CREATE FUNCTION guard_payment_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target record; parent record; method record;
BEGIN
  IF TG_OP='DELETE' THEN target:=OLD; ELSE target:=NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.id,NEW.company_id,NEW.payment_receipt_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.payment_receipt_id,OLD.created_at) THEN
    RAISE EXCEPTION 'Payment line identity is immutable' USING ERRCODE='23514';
  END IF;
  SELECT company_id,branch_id,cash_session_id,status INTO parent FROM payment_receipts
    WHERE company_id=target.company_id AND id=target.payment_receipt_id FOR UPDATE NOWAIT;
  IF NOT FOUND OR parent.status NOT IN ('DRAFT','PENDING_VERIFICATION') THEN
    RAISE EXCEPTION 'Verified or posted payment lines cannot be edited directly' USING ERRCODE='23514';
  END IF;
  PERFORM lock_payment_cash_session(parent.company_id,parent.cash_session_id,parent.branch_id);
  IF TG_OP<>'DELETE' THEN
    SELECT method_type,requires_reference,active,deleted_at INTO method FROM payment_methods
      WHERE company_id=NEW.company_id AND id=NEW.payment_method_id FOR SHARE NOWAIT;
    IF NOT FOUND OR NOT method.active OR method.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'Active canonical payment method is required' USING ERRCODE='23514';
    END IF;
    IF method.requires_reference AND nullif(btrim(NEW.reference_no),'') IS NULL THEN
      RAISE EXCEPTION 'Payment reference is required by the method' USING ERRCODE='23514';
    END IF;
    IF method.method_type='CASH' AND parent.cash_session_id IS NULL THEN
      RAISE EXCEPTION 'Cash payment requires an owning session' USING ERRCODE='23514';
    END IF;
  END IF;
  -- Line changes invalidate header OCC; no monetary cache is derived from an incomplete line set.
  UPDATE payment_receipts SET version_no=version_no+1,updated_at=clock_timestamp()
    WHERE company_id=target.company_id AND id=target.payment_receipt_id;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON payment_lines
  FOR EACH ROW EXECUTE FUNCTION guard_payment_line();

CREATE FUNCTION check_payment_line_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE company uuid; receipt uuid; header_total numeric; line_total numeric; line_count bigint;
BEGIN
  IF TG_TABLE_NAME='payment_receipts' THEN company:=NEW.company_id;receipt:=NEW.id;
  ELSIF TG_OP='DELETE' THEN company:=OLD.company_id;receipt:=OLD.payment_receipt_id;
  ELSE company:=NEW.company_id;receipt:=NEW.payment_receipt_id; END IF;
  SELECT total_amount INTO header_total FROM payment_receipts WHERE company_id=company AND id=receipt;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT sum(amount),count(*) INTO line_total,line_count FROM payment_lines
    WHERE company_id=company AND payment_receipt_id=receipt;
  IF line_count=0 OR line_total IS DISTINCT FROM header_total THEN
    RAISE EXCEPTION 'Receipt lines must sum exactly to the positive receipt total' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_receipts_total_check AFTER INSERT OR UPDATE ON payment_receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_line_total();
CREATE CONSTRAINT TRIGGER payment_lines_total_check AFTER INSERT OR UPDATE OR DELETE ON payment_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payment_line_total();

CREATE FUNCTION deny_payment_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Payment history cannot be truncated' USING ERRCODE='23514';
END $$;
CREATE TRIGGER payment_receipts_no_truncate BEFORE TRUNCATE ON payment_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payment_truncate();
CREATE TRIGGER payment_lines_no_truncate BEFORE TRUNCATE ON payment_lines
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payment_truncate();
