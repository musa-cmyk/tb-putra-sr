-- DEP-01 (Owner decision 2026-12-06: deposit recommendation approved; BR-05.03/05.08, PAY-09,
-- Lock Database customer_deposit_ledger): a registered customer leaves money with the store.
-- The cashier records a top-up at the counter with a payment method enabled there: cash goes into
-- the cashier's own open drawer (one DEPOSIT_TOPUP cash movement), transfer/QRIS records the
-- reference. The deposit is the existing immutable ledger (000059); its balance never goes below
-- zero. Using the
-- deposit to pay, withdrawing it (Pemeriksa) and returns into deposit are later slices.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000953','finance.deposit.read','finance','deposit.read','Lihat saldo dan riwayat deposit pelanggan',false),
('5a1e0000-0000-4000-8000-000000000954','finance.deposit.topup','finance','deposit.topup','Terima setoran deposit pelanggan di kasir',true)
ON CONFLICT(code) DO NOTHING;

-- customer_deposit_ledger already exists (000059): immutable, per-customer writer lock, and the
-- balance never goes negative (BR-05.08). This slice only adds the top-up source and its checks.

-- One posted top-up (the receipt of the money), written once.
CREATE TABLE customer_deposit_topups (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  counter_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  payment_method_id uuid NOT NULL,
  method_type varchar(24) NOT NULL CHECK(method_type IN ('CASH','BANK_TRANSFER','QRIS')),
  bank_id uuid,
  reference_no varchar(160) CHECK(reference_no IS NULL OR length(btrim(reference_no)) BETWEEN 1 AND 160),
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  notes varchar(500),
  cash_session_id uuid,
  cash_posting_id uuid,
  deposit_posting_id uuid NOT NULL,
  received_at timestamptz NOT NULL,
  received_by uuid NOT NULL,
  topup_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id),
  CHECK((method_type='CASH')=(cash_session_id IS NOT NULL AND cash_posting_id IS NOT NULL)),
  CHECK(method_type='CASH' OR reference_no IS NOT NULL),
  CHECK(method_type<>'CASH' OR (bank_id IS NULL AND reference_no IS NULL)),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,counter_id) REFERENCES counters(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,bank_id) REFERENCES banks(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,received_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX customer_deposit_topups_customer_idx ON customer_deposit_topups(customer_id,received_at);
CREATE UNIQUE INDEX customer_deposit_topups_reference_uq ON customer_deposit_topups(company_id,payment_method_id,reference_no)
  WHERE reference_no IS NOT NULL;
CREATE TRIGGER customer_deposit_topups_immutable BEFORE UPDATE OR DELETE ON customer_deposit_topups
  FOR EACH ROW EXECUTE FUNCTION deny_settlement_history_change();
CREATE TRIGGER customer_deposit_topups_no_truncate BEFORE TRUNCATE ON customer_deposit_topups
  FOR EACH STATEMENT EXECUTE FUNCTION deny_settlement_history_change();

-- At commit a top-up reconciles with one TOPUP entry and, for cash, one DEPOSIT_TOPUP movement.
CREATE FUNCTION check_customer_deposit_topup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.topup_txid<>txid_current()
    OR (SELECT count(*) FROM customer_deposit_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.deposit_posting_id)<>1
    OR NOT EXISTS(SELECT 1 FROM customer_deposit_ledger WHERE company_id=NEW.company_id
      AND posting_id=NEW.deposit_posting_id AND entry_type='TOPUP' AND amount_delta=NEW.amount
      AND customer_id=NEW.customer_id AND reference_type='customer_deposit_topup' AND reference_id=NEW.id)
    OR (NEW.method_type='CASH' AND (SELECT count(*) FROM cash_movements m WHERE m.company_id=NEW.company_id
      AND m.posting_id=NEW.cash_posting_id AND m.cash_session_id=NEW.cash_session_id
      AND m.movement_type='DEPOSIT_TOPUP' AND m.amount_delta=NEW.amount
      AND m.reference_type='customer_deposit_topup' AND m.reference_id=NEW.id)<>1) THEN
    RAISE EXCEPTION 'Deposit top-up does not match its deposit and cash effects' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER customer_deposit_topups_reconcile AFTER INSERT ON customer_deposit_topups
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_customer_deposit_topup();
-- A TOPUP entry belongs to exactly one top-up.
CREATE FUNCTION check_customer_deposit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entry_type='TOPUP' AND NOT EXISTS(SELECT 1 FROM customer_deposit_topups t WHERE t.company_id=NEW.company_id
      AND t.id=NEW.reference_id AND t.deposit_posting_id=NEW.posting_id) THEN
    RAISE EXCEPTION 'A deposit top-up entry needs its top-up record' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER customer_deposit_ledger_topup_check AFTER INSERT ON customer_deposit_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_customer_deposit_entry();
