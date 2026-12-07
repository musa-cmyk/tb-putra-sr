-- DEP-03 (Owner 2026-12-06, deposit recommendation 3; BR-05.08): a customer takes deposit money
-- back. Every withdrawal is approved by the Pemeriksa (F0-B subject customer.deposit.withdrawal,
-- action finance.deposit.withdraw; no self approval). After approval it is paid once: cash from the
-- payer's own open drawer at the counter (DEPOSIT_WITHDRAW movement), or a transfer from a store
-- account with its reference. The balance is checked again at payout and never goes negative.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000956','finance.deposit.withdraw','finance','deposit.withdraw','Ajukan dan bayarkan penarikan deposit pelanggan (disetujui Pemeriksa)',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE customer_deposit_withdrawals (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'REQUESTED' CHECK(status IN ('REQUESTED','APPROVED','PAID','CANCELLED')),
  method_type varchar(24) NOT NULL CHECK(method_type IN ('CASH','BANK_TRANSFER')),
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  reason varchar(500) NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 500),
  approval_request_id uuid,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  bank_id uuid,
  reference_no varchar(160) CHECK(reference_no IS NULL OR length(btrim(reference_no)) BETWEEN 1 AND 160),
  cash_session_id uuid,
  cash_posting_id uuid,
  deposit_posting_id uuid,
  paid_by uuid,
  paid_at timestamptz,
  pay_txid bigint,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  UNIQUE(company_id,id),
  CHECK((status='PAID')=(paid_at IS NOT NULL AND paid_by IS NOT NULL AND deposit_posting_id IS NOT NULL AND pay_txid IS NOT NULL)),
  CHECK(status<>'PAID' OR ((method_type='CASH')=(cash_session_id IS NOT NULL AND cash_posting_id IS NOT NULL))),
  CHECK(status<>'PAID' OR method_type='CASH' OR (bank_id IS NOT NULL AND reference_no IS NOT NULL)),
  CHECK(method_type='BANK_TRANSFER' OR (bank_id IS NULL AND reference_no IS NULL)),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,approval_request_id) REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,requested_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,bank_id) REFERENCES banks(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,paid_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customer_deposit_withdrawals_customer_idx ON customer_deposit_withdrawals(customer_id,requested_at);
CREATE INDEX customer_deposit_withdrawals_session_idx ON customer_deposit_withdrawals(company_id,cash_session_id);
CREATE UNIQUE INDEX customer_deposit_withdrawals_reference_uq ON customer_deposit_withdrawals(company_id,bank_id,reference_no)
  WHERE status='PAID' AND bank_id IS NOT NULL;

CREATE FUNCTION guard_customer_deposit_withdrawal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text; mutable text[] := ARRAY['status','version_no','approval_request_id','bank_id',
  'reference_no','cash_session_id','cash_posting_id','deposit_posting_id','paid_by','paid_at','pay_txid'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Deposit withdrawal history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'REQUESTED' OR NEW.version_no<>1 OR NEW.paid_at IS NOT NULL OR NEW.approval_request_id IS NOT NULL THEN
      RAISE EXCEPTION 'A deposit withdrawal starts as a request' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) THEN
    RAISE EXCEPTION 'Deposit withdrawal facts are immutable' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  -- The approval is bound once, without a version change.
  IF OLD.status='REQUESTED' AND NEW.status='REQUESTED' AND OLD.approval_request_id IS NULL
    AND NEW.approval_request_id IS NOT NULL AND NEW.version_no=OLD.version_no
    AND request_status IN ('PENDING','IN_REVIEW') THEN RETURN NEW; END IF;
  IF NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id OR NEW.version_no<>OLD.version_no+1 THEN
    RAISE EXCEPTION 'Deposit withdrawal facts are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='REQUESTED' AND NEW.status='APPROVED' AND request_status IN ('PENDING','IN_REVIEW','APPROVED')
    THEN RETURN NEW; END IF;
  IF OLD.status='APPROVED' AND NEW.status='PAID' AND request_status='APPROVED' AND NEW.pay_txid=txid_current()
    THEN RETURN NEW; END IF;
  IF NEW.status='CANCELLED' AND NEW.paid_at IS NULL AND (OLD.status='APPROVED' OR (OLD.status='REQUESTED'
      AND request_status IN ('REJECTED','RETURNED','CANCELLED','EXPIRED'))) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Deposit withdrawal transition is not available' USING ERRCODE='23514';
END $$;
CREATE TRIGGER customer_deposit_withdrawals_guard BEFORE INSERT OR UPDATE OR DELETE ON customer_deposit_withdrawals
  FOR EACH ROW EXECUTE FUNCTION guard_customer_deposit_withdrawal();
CREATE TRIGGER customer_deposit_withdrawals_no_truncate BEFORE TRUNCATE ON customer_deposit_withdrawals
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit a paid withdrawal has one WITHDRAW entry of -amount and, for cash, one movement.
CREATE FUNCTION check_customer_deposit_withdrawal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status<>'PAID' THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM customer_deposit_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.deposit_posting_id)<>1
    OR NOT EXISTS(SELECT 1 FROM customer_deposit_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.deposit_posting_id
      AND entry_type='WITHDRAW' AND amount_delta=-NEW.amount AND customer_id=NEW.customer_id
      AND reference_type='customer_deposit_withdrawal' AND reference_id=NEW.id)
    OR (NEW.method_type='CASH' AND (SELECT count(*) FROM cash_movements m WHERE m.company_id=NEW.company_id
      AND m.posting_id=NEW.cash_posting_id AND m.cash_session_id=NEW.cash_session_id
      AND m.movement_type='DEPOSIT_WITHDRAW' AND m.amount_delta=-NEW.amount
      AND m.reference_type='customer_deposit_withdrawal' AND m.reference_id=NEW.id)<>1) THEN
    RAISE EXCEPTION 'Deposit withdrawal does not match its deposit and cash effects' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER customer_deposit_withdrawals_reconcile AFTER UPDATE ON customer_deposit_withdrawals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_customer_deposit_withdrawal();

-- A WITHDRAW entry belongs to exactly one paid withdrawal.
CREATE OR REPLACE FUNCTION check_customer_deposit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_type='TOPUP' AND NOT EXISTS(SELECT 1 FROM customer_deposit_topups t WHERE t.company_id=NEW.company_id
      AND t.id=NEW.reference_id AND t.deposit_posting_id=NEW.posting_id) THEN
    RAISE EXCEPTION 'A deposit top-up entry needs its top-up record' USING ERRCODE='23514';
  END IF;
  IF NEW.entry_type='APPLY' AND NEW.payment_line_id IS NULL AND NOT EXISTS(SELECT 1 FROM customer_deposit_applications a
      WHERE a.company_id=NEW.company_id AND a.id=NEW.reference_id AND a.deposit_posting_id=NEW.posting_id) THEN
    RAISE EXCEPTION 'A deposit application entry needs its application record' USING ERRCODE='23514';
  END IF;
  IF NEW.entry_type='WITHDRAW' AND NOT EXISTS(SELECT 1 FROM customer_deposit_withdrawals w
      WHERE w.company_id=NEW.company_id AND w.id=NEW.reference_id AND w.deposit_posting_id=NEW.posting_id
        AND w.status='PAID') THEN
    RAISE EXCEPTION 'A deposit withdrawal entry needs its paid withdrawal' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
