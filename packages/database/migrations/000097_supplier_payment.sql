-- AP-02 (Owner decision 2026-12-04 nomor 2; PUR-14/15, AC-PAYB-01-03/05, Lock Database
-- supplier_payments / supplier_payment_allocations): the Owner/Finance pays suppliers against posted
-- supplier invoices. A payment is drafted with its allocations, then posted once: each allocation
-- reduces the payable (payable_ledger PAYMENT) and the invoice caches; cash leaves the payer's own
-- open drawer (one SUPPLIER_PAYMENT cash movement), a bank transfer records the store account and
-- the transfer reference. No approval step (not required by the contract; Owner may add one).
--
-- Additive: three catalog permissions without production grant, two tables, a commit check.

INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000947','payable.payment.read','payable','payment.read','Lihat pembayaran ke supplier dan sisa hutang',false),
('5a1e0000-0000-4000-8000-000000000948','payable.payment.create','payable','payment.create','Buat pembayaran ke supplier',true),
('5a1e0000-0000-4000-8000-000000000949','payable.payment.post','payable','payment.post','Bukukan pembayaran ke supplier (kas/bank keluar)',true)
ON CONFLICT(code) DO NOTHING;

CREATE TABLE supplier_payments (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','POSTED','CANCELLED')),
  payment_method_id uuid NOT NULL,
  method_type varchar(24) NOT NULL CHECK(method_type IN ('CASH','BANK_TRANSFER')),
  bank_id uuid,
  reference_no varchar(160) CHECK(reference_no IS NULL OR length(btrim(reference_no)) BETWEEN 1 AND 160),
  total_amount numeric(19,2) NOT NULL CHECK(total_amount>0),
  notes varchar(500),
  paid_at timestamptz,
  cash_session_id uuid,
  cash_posting_id uuid,
  payable_posting_id uuid,
  posted_by uuid,
  post_txid bigint,
  version_no integer NOT NULL DEFAULT 1 CHECK(version_no>0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  UNIQUE(company_id,id),
  CHECK(method_type<>'BANK_TRANSFER' OR (bank_id IS NOT NULL AND reference_no IS NOT NULL)),
  CHECK(method_type<>'CASH' OR (bank_id IS NULL)),
  CHECK((status='POSTED')=(paid_at IS NOT NULL AND posted_by IS NOT NULL AND payable_posting_id IS NOT NULL AND post_txid IS NOT NULL)),
  CHECK(status<>'POSTED' OR ((method_type='CASH')=(cash_session_id IS NOT NULL AND cash_posting_id IS NOT NULL))),
  CHECK(method_type='CASH' OR (cash_session_id IS NULL AND cash_posting_id IS NULL)),
  FOREIGN KEY(company_id,branch_id) REFERENCES branches(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,payment_method_id) REFERENCES payment_methods(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,bank_id) REFERENCES banks(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,cash_session_id) REFERENCES cash_sessions(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,posted_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX supplier_payments_supplier_paid_idx ON supplier_payments(supplier_id,paid_at);
CREATE INDEX supplier_payments_status_idx ON supplier_payments(company_id,status);
-- A bank transfer reference is used once per store account.
CREATE UNIQUE INDEX supplier_payments_reference_uq ON supplier_payments(company_id,bank_id,reference_no)
  WHERE status='POSTED' AND bank_id IS NOT NULL;

CREATE TABLE supplier_payment_allocations (
  id uuid NOT NULL UNIQUE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  supplier_payment_id uuid NOT NULL,
  supplier_invoice_id uuid NOT NULL,
  amount numeric(19,2) NOT NULL CHECK(amount>0),
  allocated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(company_id,supplier_payment_id,supplier_invoice_id),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,supplier_payment_id) REFERENCES supplier_payments(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_invoice_id) REFERENCES supplier_invoices(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX supplier_payment_allocations_invoice_idx ON supplier_payment_allocations(supplier_invoice_id);
CREATE INDEX supplier_payment_allocations_payment_idx ON supplier_payment_allocations(supplier_payment_id);

ALTER TABLE payable_ledger ADD CONSTRAINT payable_ledger_allocation_fk
  FOREIGN KEY(company_id,supplier_payment_allocation_id)
  REFERENCES supplier_payment_allocations(company_id,id) ON DELETE RESTRICT;
ALTER TABLE payable_ledger ADD CONSTRAINT payable_ledger_payment_shape_ck CHECK(entry_type<>'PAYMENT' OR
  (amount_delta<0 AND supplier_invoice_id IS NOT NULL AND supplier_payment_allocation_id IS NOT NULL));

-- Allocations are written with their draft payment only; payments move DRAFT -> POSTED/CANCELLED.
CREATE FUNCTION guard_supplier_payment_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Supplier payment allocations are immutable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM supplier_payments p JOIN supplier_invoices i ON i.company_id=p.company_id
      AND i.id=NEW.supplier_invoice_id AND i.supplier_id=p.supplier_id AND i.status='POSTED'
      WHERE p.company_id=NEW.company_id AND p.id=NEW.supplier_payment_id AND p.status='DRAFT') THEN
    RAISE EXCEPTION 'Allocate a draft payment to a posted invoice of the same supplier' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_payment_allocations_guard BEFORE INSERT OR UPDATE OR DELETE ON supplier_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION guard_supplier_payment_allocation();
CREATE TRIGGER supplier_payment_allocations_no_truncate BEFORE TRUNCATE ON supplier_payment_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payable_ledger_change();

CREATE FUNCTION guard_supplier_payment_write() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE mutable text[] := ARRAY['status','version_no','paid_at','cash_session_id','cash_posting_id',
  'payable_posting_id','posted_by','post_txid'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Supplier payment history is preserved' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'DRAFT' OR NEW.version_no<>1 OR NEW.paid_at IS NOT NULL THEN
      RAISE EXCEPTION 'A supplier payment starts as a draft' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) OR NEW.version_no<>OLD.version_no+1 THEN
    RAISE EXCEPTION 'Supplier payment facts are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status='DRAFT' AND NEW.status='POSTED' AND NEW.post_txid=txid_current() THEN RETURN NEW; END IF;
  IF OLD.status='DRAFT' AND NEW.status='CANCELLED' AND NEW.paid_at IS NULL AND NEW.payable_posting_id IS NULL THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Supplier payment transition is not available' USING ERRCODE='23514';
END $$;
CREATE TRIGGER supplier_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON supplier_payments
  FOR EACH ROW EXECUTE FUNCTION guard_supplier_payment_write();
CREATE TRIGGER supplier_payments_no_truncate BEFORE TRUNCATE ON supplier_payments
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payable_ledger_change();

-- At commit a posted payment reconciles: allocations sum to the total; each allocation has one
-- PAYMENT entry in the payment's posting; cash is one SUPPLIER_PAYMENT movement of -total.
CREATE FUNCTION check_supplier_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocated numeric; entries integer; ok integer;
BEGIN
  IF NEW.status<>'POSTED' THEN
    IF EXISTS(SELECT 1 FROM payable_ledger l JOIN supplier_payment_allocations a ON a.company_id=l.company_id
        AND a.id=l.supplier_payment_allocation_id WHERE a.company_id=NEW.company_id AND a.supplier_payment_id=NEW.id) THEN
      RAISE EXCEPTION 'An unposted supplier payment has no payable effect' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(amount),0),count(*) INTO allocated,entries FROM supplier_payment_allocations
    WHERE company_id=NEW.company_id AND supplier_payment_id=NEW.id;
  SELECT count(*) INTO ok FROM supplier_payment_allocations a JOIN payable_ledger l
      ON l.company_id=a.company_id AND l.supplier_payment_allocation_id=a.id
    WHERE a.company_id=NEW.company_id AND a.supplier_payment_id=NEW.id AND l.entry_type='PAYMENT'
      AND l.posting_id=NEW.payable_posting_id AND l.amount_delta=-a.amount
      AND l.supplier_invoice_id=a.supplier_invoice_id AND l.supplier_id=NEW.supplier_id;
  IF allocated<>NEW.total_amount OR entries=0 OR ok<>entries
    OR (SELECT count(*) FROM payable_ledger WHERE company_id=NEW.company_id AND posting_id=NEW.payable_posting_id)<>entries THEN
    RAISE EXCEPTION 'Supplier payment does not match its payable ledger' USING ERRCODE='23514';
  END IF;
  IF NEW.method_type='CASH' AND (SELECT count(*) FROM cash_movements m WHERE m.company_id=NEW.company_id
      AND m.posting_id=NEW.cash_posting_id AND m.cash_session_id=NEW.cash_session_id
      AND m.movement_type='SUPPLIER_PAYMENT' AND m.amount_delta=-NEW.total_amount
      AND m.reference_type='supplier_payment' AND m.reference_id=NEW.id)<>1 THEN
    RAISE EXCEPTION 'Supplier cash payment does not match its cash movement' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER supplier_payments_reconcile AFTER INSERT OR UPDATE ON supplier_payments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_supplier_payment();
