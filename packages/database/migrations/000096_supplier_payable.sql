-- AP-01 (Owner decision 2026-12-04 nomor 2: hutang supplier dibuat sekarang; PRD-PUR-005,
-- BR-08.06/07, CMD-09, AC-CMD-09): a supplier invoice that passed the 3-way match is posted to the
-- payable sub-ledger; a mismatched invoice is posted only after the Pemeriksa approves the
-- variance (F0-B, policy action payable.invoice.post). Posting creates the payable only and never
-- changes stock. BR-08.12 tolerance is not yet decided by the Owner: until then every mismatch
-- needs approval (tolerance Rp 0).
--
-- Additive: payable_ledger (immutable canonical sub-ledger), supplier invoice posting columns, the
-- invoice history guard replaced by explicit transitions, and a commit check that reconciles a
-- posted invoice with its ledger.

ALTER TABLE supplier_invoices DROP CONSTRAINT supplier_invoices_status_check;
ALTER TABLE supplier_invoices
  ADD COLUMN approval_request_id uuid,
  ADD COLUMN paid_amount_cache numeric(19,2) NOT NULL DEFAULT 0 CHECK(paid_amount_cache>=0),
  ADD COLUMN remaining_amount_cache numeric(19,2) CHECK(remaining_amount_cache>=0),
  ADD COLUMN payable_posting_id uuid,
  ADD COLUMN posted_at timestamptz,
  ADD COLUMN posted_by uuid,
  ADD COLUMN post_txid bigint,
  ADD CONSTRAINT supplier_invoices_status_ck CHECK(status IN ('DRAFT','PENDING_APPROVAL','POSTED')),
  ADD CONSTRAINT supplier_invoices_posted_ck CHECK(
    (status='POSTED')=(posted_at IS NOT NULL AND posted_by IS NOT NULL AND payable_posting_id IS NOT NULL
      AND remaining_amount_cache IS NOT NULL AND post_txid IS NOT NULL)),
  ADD CONSTRAINT supplier_invoices_cache_ck CHECK(
    remaining_amount_cache IS NULL OR paid_amount_cache+remaining_amount_cache=original_amount),
  ADD CONSTRAINT supplier_invoices_pending_ck CHECK(status<>'PENDING_APPROVAL' OR
    (approval_request_id IS NOT NULL AND match_status='MISMATCH')),
  ADD CONSTRAINT supplier_invoices_approval_fk FOREIGN KEY(company_id,approval_request_id)
    REFERENCES approval_requests(company_id,id) ON DELETE RESTRICT,
  ADD CONSTRAINT supplier_invoices_posted_by_fk FOREIGN KEY(company_id,posted_by)
    REFERENCES users(company_id,id) ON DELETE RESTRICT;
CREATE INDEX supplier_invoices_supplier_due_idx ON supplier_invoices(supplier_id,due_date);
CREATE INDEX supplier_invoices_match_idx ON supplier_invoices(match_status);
CREATE INDEX supplier_invoices_open_idx ON supplier_invoices(company_id,status,remaining_amount_cache)
  WHERE status='POSTED';

CREATE TABLE payable_ledger (
  id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  posting_id uuid NOT NULL, sequence_no integer NOT NULL CHECK(sequence_no>0),
  occurred_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  supplier_id uuid NOT NULL, supplier_invoice_id uuid, supplier_payment_allocation_id uuid,
  entry_type varchar(24) NOT NULL CHECK(entry_type IN ('INVOICE','PAYMENT','RETURN_CREDIT')),
  amount_delta numeric(19,2) NOT NULL CHECK(amount_delta<>0), due_date date,
  reference_type varchar(48) NOT NULL CHECK(length(btrim(reference_type))>0), reference_id uuid NOT NULL,
  ledger_txid bigint NOT NULL DEFAULT txid_current(),
  UNIQUE(company_id,id), UNIQUE(posting_id,sequence_no),
  CHECK(entry_type<>'INVOICE' OR (amount_delta>0 AND supplier_invoice_id IS NOT NULL)),
  FOREIGN KEY(company_id,created_by) REFERENCES users(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_id) REFERENCES suppliers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,supplier_invoice_id) REFERENCES supplier_invoices(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX payable_ledger_supplier_time_idx ON payable_ledger(supplier_id,occurred_at);
CREATE INDEX payable_ledger_invoice_idx ON payable_ledger(supplier_invoice_id);
CREATE INDEX payable_ledger_due_idx ON payable_ledger(due_date);
-- One invoice obligation per supplier invoice.
CREATE UNIQUE INDEX payable_ledger_invoice_once_uq ON payable_ledger(company_id,supplier_invoice_id)
  WHERE entry_type='INVOICE';

CREATE FUNCTION guard_payable_ledger_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.ledger_txid<>txid_current() OR (NEW.supplier_invoice_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM supplier_invoices i WHERE i.company_id=NEW.company_id AND i.id=NEW.supplier_invoice_id
        AND i.supplier_id=NEW.supplier_id)) THEN
    RAISE EXCEPTION 'Payable entry must belong to the invoice supplier' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payable_ledger_insert_guard BEFORE INSERT ON payable_ledger
  FOR EACH ROW EXECUTE FUNCTION guard_payable_ledger_insert();
CREATE FUNCTION deny_payable_ledger_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Payable ledger is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER payable_ledger_immutable BEFORE UPDATE OR DELETE ON payable_ledger
  FOR EACH ROW EXECUTE FUNCTION deny_payable_ledger_change();
CREATE TRIGGER payable_ledger_no_truncate BEFORE TRUNCATE ON payable_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payable_ledger_change();

-- Commercial facts stay immutable; only the explicit posting transitions move.
CREATE OR REPLACE FUNCTION f4_guard_invoice_history() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_status text;
  mutable text[] := ARRAY['status','version_no','approval_request_id','paid_amount_cache',
    'remaining_amount_cache','payable_posting_id','posted_at','posted_by','post_txid'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Supplier invoice commercial evidence is immutable' USING ERRCODE='23514'; END IF;
  IF (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable) THEN
    RAISE EXCEPTION 'Supplier invoice commercial evidence is immutable' USING ERRCODE='23514';
  END IF;
  SELECT status INTO request_status FROM approval_requests WHERE company_id=NEW.company_id AND id=NEW.approval_request_id;
  -- A mismatch waits for the Pemeriksa: the new approval is bound without a version change.
  IF OLD.status='DRAFT' AND NEW.status='PENDING_APPROVAL' AND NEW.version_no=OLD.version_no
    AND NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id AND request_status IN ('PENDING','IN_REVIEW')
    AND NEW.posted_at IS NULL AND NEW.remaining_amount_cache IS NULL THEN RETURN NEW; END IF;
  -- The Pemeriksa did not approve: the invoice is a draft again and may be requested again.
  IF OLD.status='PENDING_APPROVAL' AND NEW.status='DRAFT' AND NEW.version_no=OLD.version_no+1
    AND NEW.approval_request_id=OLD.approval_request_id
    AND request_status IN ('REJECTED','RETURNED','CANCELLED','EXPIRED') THEN RETURN NEW; END IF;
  -- Posting: matched drafts directly, mismatches only through their approval.
  IF NEW.status='POSTED' AND NEW.version_no=OLD.version_no+1 AND NEW.post_txid=txid_current()
    AND NEW.paid_amount_cache=0 AND NEW.remaining_amount_cache=NEW.original_amount
    AND ((OLD.status='DRAFT' AND OLD.match_status='MATCHED' AND NEW.approval_request_id IS NOT DISTINCT FROM OLD.approval_request_id)
      OR (OLD.status='PENDING_APPROVAL' AND NEW.approval_request_id=OLD.approval_request_id
        AND request_status IN ('PENDING','IN_REVIEW','APPROVED'))) THEN RETURN NEW; END IF;
  -- Later payments/returns move only the caches of a posted invoice (reconciled at commit).
  IF OLD.status='POSTED' AND NEW.status='POSTED' AND NEW.version_no=OLD.version_no+1
    AND (NEW.payable_posting_id,NEW.posted_at,NEW.posted_by,NEW.post_txid,NEW.approval_request_id)
      IS NOT DISTINCT FROM (OLD.payable_posting_id,OLD.posted_at,OLD.posted_by,OLD.post_txid,OLD.approval_request_id)
    THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Supplier invoice transition is not available' USING ERRCODE='23514';
END $$;
DROP TRIGGER supplier_invoice_history ON supplier_invoices;
CREATE TRIGGER supplier_invoice_history BEFORE UPDATE OR DELETE ON supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION f4_guard_invoice_history();
CREATE TRIGGER supplier_invoices_no_truncate BEFORE TRUNCATE ON supplier_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION deny_payable_ledger_change();

-- At commit: a posted invoice has exactly one INVOICE entry for its full amount in its posting,
-- and its remaining cache equals the sum of its payable ledger.
CREATE FUNCTION check_supplier_invoice_payable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE inv supplier_invoices%ROWTYPE; balance numeric; target uuid;
BEGIN
  IF TG_TABLE_NAME='payable_ledger' THEN target:=(to_jsonb(NEW)->>'supplier_invoice_id')::uuid;
  ELSE target:=NEW.id; END IF;
  SELECT * INTO inv FROM supplier_invoices WHERE company_id=NEW.company_id AND id=target;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount_delta),0) INTO balance FROM payable_ledger
    WHERE company_id=inv.company_id AND supplier_invoice_id=inv.id;
  IF inv.status<>'POSTED' THEN
    IF balance<>0 OR EXISTS(SELECT 1 FROM payable_ledger WHERE company_id=inv.company_id AND supplier_invoice_id=inv.id) THEN
      RAISE EXCEPTION 'An unposted supplier invoice has no payable' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM payable_ledger l WHERE l.company_id=inv.company_id AND l.supplier_invoice_id=inv.id
      AND l.entry_type='INVOICE' AND l.posting_id=inv.payable_posting_id AND l.amount_delta=inv.original_amount
      AND l.supplier_id=inv.supplier_id AND l.due_date=inv.due_date)
    OR balance<>inv.remaining_amount_cache THEN
    RAISE EXCEPTION 'Supplier invoice does not match its payable ledger' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER supplier_invoices_payable_check AFTER INSERT OR UPDATE ON supplier_invoices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_supplier_invoice_payable();
CREATE CONSTRAINT TRIGGER payable_ledger_invoice_check AFTER INSERT ON payable_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.supplier_invoice_id IS NOT NULL)
  EXECUTE FUNCTION check_supplier_invoice_payable();
